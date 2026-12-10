/*
 * Unit tests — app/data/alert-storage.js
 *
 * Module under test: everything that reads or writes alerts in localStorage: whitelist sanitising of
 * untrusted data (stored or imported), validation, legacy upgrades, quarantine of rejected alerts, the
 * schema 1 -> 2 migration with backup/rollback, and quota-aware writing.
 * Expected behaviour: stored data is never trusted (unknown fields dropped, markup in symbols rejected,
 * sizes capped); an alert that fails validation is quarantined, never silently deleted; a failed migration
 * leaves the original list untouched; a full storage trims history before it ever touches active alerts.
 * Dependencies: app/core/bootstrap.js (`store`, `log`) and app/data/alert-conditions.js (rules), both real.
 * Mocks: an in-memory localStorage (tests/helpers/browser-stubs.mjs) that can reject selected writes, and the
 * chart timeframe global `tf`. Each test loads a fresh copy of the fragments because the module keeps
 * "last written" state in a top-level object.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../tests/helpers/load-fragments.mjs';
import { createAppGlobals, createFakeLocalStorage } from '../../tests/helpers/browser-stubs.mjs';

const EXPOSED_NAMES = [
  'ALERT_KEY', 'ALERT_LOG_KEY', 'ALERT_SCHEMA_KEY', 'ALERT_BACKUP_KEY', 'ALERT_REJECTED_KEY', 'ALERT_SCHEMA_VERSION',
  'MAX_ACTIVE_ALERTS', 'MAX_ALERT_TITLE_LENGTH', 'MAX_ALERT_MESSAGE_LENGTH', 'MAX_ALERT_LOG_ENTRIES',
  'ALERT_STORAGE_FULL_MESSAGE', 'alertStorageListeners', 'isValidAlert', 'sanitizeLogList',
];

function loadAlertStorage({ storage = createFakeLocalStorage(), chartTimeframe = '1h' } = {}) {
  const { globals } = createAppGlobals({ storage });
  const { context, exposed } = loadFragments({
    bundle: 'app',
    files: ['core/bootstrap.js', 'alerts/alert-conditions.js', 'alerts/alert-storage.js'],
    globals: { ...globals, tf: chartTimeframe },
    expose: EXPOSED_NAMES,
  });
  const seed = (key, value) => storage.setItem(key, JSON.stringify(value));
  const read = (key) => JSON.parse(storage.getItem(key));
  return { api: { ...context, ...exposed }, storage, seed, read };
}

const priceAlert = (overrides = {}) => ({ id: 'abcd1234', s: 'BTCUSDT', created: 1_700_000_000_000, fired: 0, price: 100, dir: 'up', ...overrides });
const indicatorAlert = (overrides = {}) => ({ id: 'ind00001', kind: 'indicator', s: 'BTCUSDT', created: 1, fired: 0, indicator: 'rsi', signal: 'crossAbove', interval: '1h', ...overrides });
const drawingAlert = (overrides = {}) => ({ id: 'drw00001', kind: 'drawing', s: 'BTCUSDT', created: 1, fired: 0, drawingId: 'dAbc123', drawingType: 'hline', condition: 'crossing', ...overrides });

/* ---------- Validation of untrusted data ---------- */

test('sanitizeAlert accepts a valid price alert and rebuilds it from a field whitelist', () => {
  const { api } = loadAlertStorage();
  const result = api.sanitizeAlert(priceAlert({ evil: '<script>', __proto__: { admin: true }, constructor: 'x' }));
  assert.equal(result.error, undefined);
  assert.equal(result.alert.s, 'BTCUSDT');
  assert.equal('evil' in result.alert, false);
  assert.equal(Object.keys(result.alert).includes('constructor'), false);
});

test('sanitizeAlert rejects invalid ids, symbols (including markup) and prices', () => {
  const { api } = loadAlertStorage();
  const errorFor = (overrides) => api.sanitizeAlert(priceAlert(overrides)).error;
  assert.equal(errorFor({ id: 'ab' }), 'invalid id');
  assert.equal(errorFor({ id: 'ABCD1234' }), 'invalid id');
  // Storage accepts provider identifiers verbatim; catalog availability is a separate check.
  for (const s of ['btcusdt', 'BRK.B', 'BTC/USDT', 'A'.repeat(50)]) {
    assert.equal(api.sanitizeAlert(priceAlert({ s })).alert.s, s);
  }
  assert.equal(errorFor({ s: '<img src=x onerror=alert(1)>' }), 'invalid symbol');
  assert.equal(errorFor({ s: 'A'.repeat(51) }), 'invalid symbol');
  for (const price of [0, -5, NaN, '100', null]) assert.equal(errorFor({ price }), 'invalid price', String(price));
  assert.equal(errorFor({ dir: undefined }), 'invalid direction');
  assert.equal(errorFor({ created: 'now' }), 'invalid timestamps');
  assert.equal(errorFor({ trigger: 'whenever' }), 'unsupported trigger');
  assert.equal(errorFor({ sound: 'laser' }), 'unknown sound');
});

test('sanitizeAlert rejects anything that is not a plain object', () => {
  const { api } = loadAlertStorage();
  for (const bad of [null, undefined, 'alert', 42, [priceAlert()]]) assert.equal(api.sanitizeAlert(bad).error, 'not an object');
});

test('sanitizeAlert trims and caps text, drops empty titles and unknown notification channels', () => {
  const { api } = loadAlertStorage();
  const { alert } = api.sanitizeAlert(priceAlert({
    title: `   ${'t'.repeat(500)}   `, message: 'm'.repeat(1000), notifications: ['toast', 'laser', 'sound'],
  }));
  assert.equal(alert.title.length, api.MAX_ALERT_TITLE_LENGTH);
  assert.equal(alert.message.length, api.MAX_ALERT_MESSAGE_LENGTH);
  assert.deepEqual(toHostValue(alert.notifications), ['toast', 'sound']);
  assert.equal('title' in api.sanitizeAlert(priceAlert({ title: '   ' })).alert, false);
});

test('indicator alerts: shape rules, option count limit and settings size limit', () => {
  const { api } = loadAlertStorage();
  assert.ok(api.sanitizeAlert(indicatorAlert({ params: { pct: 2 }, settings: { len: 14 } })).alert);
  assert.equal(api.sanitizeAlert(indicatorAlert({ indicator: 'rsi; drop' })).error, 'invalid indicator name');
  assert.equal(api.sanitizeAlert(indicatorAlert({ interval: '7m' })).error, 'unsupported timeframe');
  const tooManyParams = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`p${i}`, i]));
  assert.equal(api.sanitizeAlert(indicatorAlert({ params: tooManyParams })).error, 'invalid indicator alert options');
  assert.equal(api.sanitizeAlert(indicatorAlert({ params: { pct: 'two' } })).error, 'invalid indicator alert options');
  assert.equal(api.sanitizeAlert(indicatorAlert({ settings: { blob: 'x'.repeat(5000) } })).error, 'invalid indicator settings');
});

test('drawing alerts: the condition must exist for that drawing type', () => {
  const { api } = loadAlertStorage();
  assert.ok(api.sanitizeAlert(drawingAlert()).alert);
  assert.equal(api.sanitizeAlert(drawingAlert({ condition: 'entering' })).error, 'unsupported drawing condition');
  assert.equal(api.sanitizeAlert(drawingAlert({ drawingType: 'fib' })).error, 'unsupported drawing type');
  assert.equal(api.sanitizeAlert(drawingAlert({ drawingId: '../../x' })).error, 'invalid drawing id');
});

test('price alerts: removed conditions are rejected; moving and candle-window rules', () => {
  const { api } = loadAlertStorage();
  for (const condition of ['crossing_up', 'crossing_down', 'greater', 'less', 'entering', 'exiting', 'inside', 'outside', 'moving_up', 'moving_down']) {
    assert.equal(api.sanitizeAlert(priceAlert({ condition, price2: 120, amount: 5, base: 100 })).error, 'unsupported condition', condition);
  }
  assert.ok(api.sanitizeAlert(priceAlert({ condition: 'crossing' })).alert);
  assert.equal(api.sanitizeAlert(priceAlert({ condition: 'moving_up_pct', amount: 5 })).error, 'invalid moving alert amount or reference price');
  assert.equal(api.sanitizeAlert(priceAlert({ condition: 'crossing', candles: 3 })).error, 'candles need a moving condition');
  assert.equal(
    api.sanitizeAlert(priceAlert({ condition: 'moving_down_pct', base: 100, amount: 5, candles: 3, candleInterval: '1h', windowStartBar: 7 })).error,
    'only Moving up % has a candle window',
  );
  assert.ok(api.sanitizeAlert(priceAlert({ condition: 'moving_up_pct', base: 100, amount: 5, candles: 3, candleInterval: '1h', windowStartBar: 7 })).alert);
});

/* ---------- Legacy upgrade and lifecycle normalisation ---------- */

test('legacy alerts are translated, not rejected: removed trigger modes and the old deadline-based window', () => {
  const { api } = loadAlertStorage({ chartTimeframe: '4h' });
  const legacyTrigger = api.sanitizeAlert(priceAlert({ trigger: 'bar', expiresAt: 5 })).alert;
  assert.equal(legacyTrigger.trigger, 'every');
  assert.equal('expiresAt' in legacyTrigger, false);

  const legacyWindow = api.sanitizeAlert(priceAlert({ condition: 'moving_up_pct', base: 100, amount: 5, candles: 3, candleDeadline: 12345 })).alert;
  assert.equal(legacyWindow.candleInterval, '4h', 'rebuilt in candles of the chart timeframe');
  assert.ok(Number.isInteger(legacyWindow.windowStartBar));
  assert.equal('candleDeadline' in legacyWindow, false);
});

test('a fired alert is never "paused" and always has an end reason; an active one never has a reason', () => {
  const { api } = loadAlertStorage();
  const fired = api.sanitizeAlert(priceAlert({ fired: 1_700_000_100_000, paused: true })).alert;
  assert.equal('paused' in fired, false);
  assert.equal(fired.endReason, 'triggered');

  const active = api.sanitizeAlert(priceAlert({ endReason: 'expired', paused: false })).alert;
  assert.equal('endReason' in active, false);
  assert.equal('paused' in active, false);

  assert.equal(api.sanitizeAlert(priceAlert({ lastTriggered: 5 })).alert.triggerCount, 1);
});

/* ---------- Lists ---------- */

test('sanitizeAlertList separates valid alerts from rejects and rejects duplicate ids', () => {
  const { api } = loadAlertStorage();
  const { alerts, rejected } = api.sanitizeAlertList([priceAlert(), priceAlert(), priceAlert({ id: 'zzzz0002', price: -1 }), 'junk']);
  assert.equal(alerts.length, 1);
  assert.deepEqual(toHostValue(rejected.map(r => r.error)), ['duplicate id', 'invalid price', 'not an object']);
  assert.deepEqual(toHostValue(api.sanitizeAlertList('not a list')), { alerts: [], rejected: [] });
});

test('active alerts above the former cap survive validation alongside fired history', () => {
  const { api } = loadAlertStorage();
  const idFor = (n) => `a${n.toString(36).padStart(6, '0')}`;
  const active = Array.from({ length: 2500 }, (_, n) => priceAlert({ id: idFor(n) }));
  const fired = Array.from({ length: 5 }, (_, n) => priceAlert({ id: `f${n}000000`, fired: 10 + n }));
  const { alerts, rejected } = api.sanitizeAlertList([...fired, ...active]);
  assert.equal(alerts.length, active.length + fired.length);
  assert.equal(rejected.length, 0);
});

test('sanitizeLogList keeps only well-formed entries and caps the length', () => {
  const { api } = loadAlertStorage();
  const entry = (n) => ({ id: `l${n}`, s: 'BTCUSDT', text: 'hit', time: n });
  const list = [...Array.from({ length: api.MAX_ALERT_LOG_ENTRIES + 20 }, (_, n) => entry(n)), { id: 1 }, null];
  assert.equal(api.sanitizeLogList(list).length, api.MAX_ALERT_LOG_ENTRIES);
  assert.deepEqual(toHostValue(api.sanitizeLogList([{ id: 1 }, null, 'x'])), []);
  assert.deepEqual(toHostValue(api.sanitizeLogList('nope')), []);
});

test('readStoredAlerts flags a stored value that is not a list at all', () => {
  const { api, seed } = loadAlertStorage();
  seed(api.ALERT_KEY, { oops: true });
  const result = api.readStoredAlerts();
  assert.equal(result.unreadable, true);
  assert.deepEqual(toHostValue(result.alerts), []);
});

/* ---------- Migration with backup and rollback ---------- */

test('alerts saved with a removed condition are quarantined intact, never deleted or loaded', () => {
  const { api, seed, read } = loadAlertStorage();
  const removed = priceAlert({ id: 'gone0001', condition: 'crossing_up' });
  const channel = priceAlert({ id: 'gone0002', condition: 'inside', price2: 120 });
  const kept = priceAlert({ id: 'keep0001', condition: 'crossing' });
  seed(api.ALERT_KEY, [removed, channel, kept]);

  assert.deepEqual(toHostValue(api.migrateAlertStorage()), { migrated: true, kept: 1, rejected: 2 });
  assert.deepEqual(read(api.ALERT_KEY).map(a => a.id), ['keep0001'], 'only the still-supported alert is loaded');
  const quarantined = read(api.ALERT_REJECTED_KEY);
  assert.deepEqual(quarantined.map(entry => entry.error), ['unsupported condition', 'unsupported condition']);
  assert.deepEqual(quarantined.map(entry => entry.item), [removed, channel], 'the original records are preserved byte for byte');
});

test('migration upgrades schema 1, keeps a backup of the original and quarantines invalid alerts', () => {
  const { api, seed, read } = loadAlertStorage();
  const original = [priceAlert(), priceAlert({ id: 'bad00001', price: -1 })];
  seed(api.ALERT_KEY, original);

  const result = api.migrateAlertStorage();
  assert.deepEqual(toHostValue(result), { migrated: true, kept: 1, rejected: 1 });
  assert.equal(read(api.ALERT_KEY).length, 1);
  assert.deepEqual(read(api.ALERT_BACKUP_KEY).alerts, original, 'the backup is the untouched original list');
  assert.equal(read(api.ALERT_REJECTED_KEY)[0].error, 'invalid price');
  assert.equal(read(api.ALERT_SCHEMA_KEY), api.ALERT_SCHEMA_VERSION);
  assert.deepEqual(toHostValue(api.migrateAlertStorage()), { migrated: false }, 'idempotent once upgraded');
});

test('migration with nothing to upgrade only records the schema version', () => {
  const { api, read } = loadAlertStorage();
  assert.deepEqual(toHostValue(api.migrateAlertStorage()), { migrated: false });
  assert.equal(read(api.ALERT_SCHEMA_KEY), api.ALERT_SCHEMA_VERSION);
});

test('migration is abandoned (and retried later) when there is no room for the backup', () => {
  const storage = createFakeLocalStorage({ failWrites: (key) => key === 'alertsBackup' });
  const { api, seed, read } = loadAlertStorage({ storage });
  const original = [priceAlert()];
  seed(api.ALERT_KEY, original);
  const messages = [];
  api.alertStorageListeners.push((message) => messages.push(message));

  assert.deepEqual(toHostValue(api.migrateAlertStorage()), { migrated: false, failed: true });
  assert.deepEqual(read(api.ALERT_KEY), original, 'original list untouched');
  assert.equal(storage.getItem(api.ALERT_SCHEMA_KEY), null, 'marker unset so the next start retries');
  assert.equal(messages.length, 1);
});

test('migration rolls back when the upgraded list cannot be written', () => {
  const original = [priceAlert()];
  // Seeded through `initial` because the write failure under test would also block a normal setItem.
  const storage = createFakeLocalStorage({ initial: { alerts: JSON.stringify(original) }, failWrites: (key) => key === 'alerts' });
  const { api, read } = loadAlertStorage({ storage });
  assert.equal(api.migrateAlertStorage().failed, true);
  assert.deepEqual(read(api.ALERT_KEY), original);
  assert.equal(storage.getItem(api.ALERT_SCHEMA_KEY), null);
});

/* ---------- Writing ---------- */

const firedAlert = (n) => priceAlert({ id: `f${String(n).padStart(7, '0')}`, fired: 1000 + n });

test('an unchanged list is not written again (no needless storage events in other tabs)', () => {
  const storage = createFakeLocalStorage();
  let writes = 0;
  const countingStorage = { ...storage, setItem: (key, value) => { writes += 1; storage.setItem(key, value); } };
  const { api } = loadAlertStorage({ storage: countingStorage });
  const list = [priceAlert()];
  assert.equal(api.writeAlertState(list, []).ok, true);
  const afterFirst = writes;
  api.writeAlertState(list, []);
  assert.equal(writes, afterFirst);
});

test('a full storage trims old fired history first and never drops active alerts', () => {
  const storage = createFakeLocalStorage({ failWrites: (key, text) => key === 'alerts' && text.length > 20_000 });
  const { api } = loadAlertStorage({ storage });
  const messages = [];
  api.alertStorageListeners.push((message) => messages.push(message));
  const active = priceAlert();
  const list = [active, ...Array.from({ length: 400 }, (_, n) => firedAlert(n))];

  const result = api.writeAlertState(list, []);
  assert.equal(result.ok, true);
  assert.equal(result.trimmed, true);
  assert.ok(result.alerts.some(a => a.id === active.id), 'the active alert survives');
  const keptFired = result.alerts.filter(a => a.fired);
  assert.ok(keptFired.length < 400);
  assert.ok(keptFired.every(a => a.fired >= 1000 + 400 - 300), 'the newest history is what remains');
  assert.match(messages.at(-1), /Storage low.*history removed/i);
});

test('when even the trimmed list cannot be stored the caller is told, and the person is warned', () => {
  const { api } = loadAlertStorage({ storage: createFakeLocalStorage({ failWrites: true }) });
  const messages = [];
  api.alertStorageListeners.push((message) => messages.push(message));
  const result = api.writeAlertState([priceAlert()], []);
  assert.equal(result.ok, false);
  assert.ok(messages.includes(api.ALERT_STORAGE_FULL_MESSAGE));
});

test('failure of the log write restores the previous alerts list', () => {
  const storage = createFakeLocalStorage({ failWrites: key => key === 'alertLog' });
  const { api, seed, read } = loadAlertStorage({ storage });
  const original = [priceAlert()];
  seed(api.ALERT_KEY, original);
  assert.equal(api.writeAlertState([], [{ id: 'event' }]).ok, false);
  assert.deepEqual(read(api.ALERT_KEY), original);
});

test('empty or unknown channels fall back to toast', () => {
  const { api } = loadAlertStorage();
  for (const notifications of [[], ['unknown']]) assert.deepEqual(toHostValue(api.sanitizeAlert(priceAlert({ notifications })).alert.notifications), ['toast']);
});

test('a throwing storage listener cannot break the writer', () => {
  const { api } = loadAlertStorage({ storage: createFakeLocalStorage({ failWrites: true }) });
  api.alertStorageListeners.push(() => { throw new Error('listener bug'); });
  assert.doesNotThrow(() => api.writeAlertState([priceAlert()], []));
});

test('alertListChangedElsewhere notices a write by another tab, and not before the first read or write', () => {
  const { api, seed } = loadAlertStorage();
  assert.equal(api.alertListChangedElsewhere(), false);
  api.writeAlertState([priceAlert()], []);
  assert.equal(api.alertListChangedElsewhere(), false);
  seed(api.ALERT_KEY, [priceAlert({ id: 'other001' })]);
  assert.equal(api.alertListChangedElsewhere(), true);
});

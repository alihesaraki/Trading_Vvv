/*
 * Unit tests — app/core/time-format.js (timezone and date handling)
 *
 * Expected behaviour: unknown or invalid zone choices fall back to Asia/Tehran; axis ticks and crosshair labels are
 * rendered in the selected zone; setTimeZone rejects invalid names, saves valid ones, and notifies listeners once.
 * Dependencies: core/bootstrap.js (`store`, `KEYS`, `log`). Mocks: in-memory localStorage, globals `tf`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';
import { createAppGlobals, createFakeLocalStorage } from '../../tests/helpers/browser-stubs.mjs';

function load({ saved, timeframe = '1h' } = {}) {
  const storage = createFakeLocalStorage();
  if (saved !== undefined) storage.setItem('tz', JSON.stringify(saved));
  const { globals } = createAppGlobals({ storage });
  const { exposed, context } = loadFragments({
    bundle: 'app',
    files: ['core/bootstrap.js', 'core/time-format.js'],
    globals: { ...globals, tf: timeframe, addEventListener() {}, dispatchEvent() {}, Event: class {} , window: { dispatchEvent() {}, addEventListener() {} } },
    expose: ['resolveTz', 'setTimeZone', 'tickFmt', 'crossFmt', 'tzListeners', 'isValidTz'],
  });
  return { api: exposed, storage, context };
}
// 2024-01-15 12:00:00 UTC
const T = 1705320000;

test('resolveTz falls back to Tehran for unknown or invalid values', () => {
  const { api } = load();
  assert.equal(api.resolveTz('Mars/Olympus'), 'Asia/Tehran');
  assert.equal(api.resolveTz(undefined), 'Asia/Tehran');
  assert.equal(api.resolveTz('UTC'), 'UTC');
});

test('a saved zone is used for the time axis labels', () => {
  assert.equal(load({ saved: 'UTC' }).api.tickFmt(T, 3), '12:00');
  assert.equal(load({ saved: 'Asia/Tehran' }).api.tickFmt(T, 3), '15:30');
});

test('crosshair label shows date only on daily timeframes', () => {
  const hour = load({ saved: 'UTC', timeframe: '1h' }).api.crossFmt(T);
  const day = load({ saved: 'UTC', timeframe: '1d' }).api.crossFmt(T);
  assert.match(hour, /15/);
  assert.match(hour, /12:00$/);
  assert.doesNotMatch(day, /12:00/);
  assert.equal(load().api.crossFmt('x'), '');
});

test('setTimeZone rejects invalid names and notifies listeners once on change', () => {
  const { api, storage } = load({ saved: 'UTC' });
  let calls = 0;
  api.tzListeners.push(() => calls++);
  assert.equal(api.setTimeZone('Nope/Zone'), false);
  assert.equal(api.setTimeZone('UTC'), false);
  assert.equal(api.setTimeZone('Asia/Tokyo'), true);
  assert.equal(calls, 1);
  assert.equal(JSON.parse(storage.getItem('tz')), 'Asia/Tokyo');
  assert.equal(api.tickFmt(T, 3), '21:00');
});

import { KEYS, log, store } from '../core/bootstrap.js';
import { state } from '../core/state.js';
import { isAlertTimeframe, isMovingCondition, isValidCandleCount, alertCandleWindowStart, isUsablePrice, ALERT_TRIGGERS, ALERT_SOUND_IDS, MAX_ALERT_PARAMS, DRAWING_ALERT_TYPES, isValidDrawingCondition, isValidPriceCondition, normalizedAlertChannels } from './alert-conditions.js';
/* ---------- Alert storage: keys, limits, validation, migration, persistence (no DOM) ----------
   Everything that touches localStorage for alerts lives here or is called from here, so the rules are in one place:
   - Stored and imported data is untrusted. `sanitizeAlert` rebuilds every alert from a whitelist of fields and validates it with
     the same rules the creation code uses; unknown fields and invalid alerts never reach the engine.
   - Nothing is lost silently: an alert that fails validation on load is moved to the 'alertsRejected' quarantine key (newest
     MAX_REJECTED_ALERTS kept) and the person is told, instead of being dropped.
   - Schema 1 = every Version 6 / Version 7 save (no marker). Schema 2 = this file's format. The first load of schema 1 data copies the
     raw list to 'alertsBackup', writes the upgraded list, reads it back and compares; any mismatch restores the backup and leaves the
     marker unset, so the migration is retried on the next load and the original data is never overwritten by a half-done upgrade.
   - A write that fails (quota, blocked storage) is never ignored: stale history is trimmed step by step to make room, and when even
     that fails the caller gets { ok: false, error } and the storage listeners (the UI toast) are told. */
export const ALERT_KEY = KEYS.alerts, ALERT_LOG_KEY = KEYS.alertLog, DRAWINGS_KEY_PREFIX = KEYS.drawingsPrefix;
export const ALERT_SCHEMA_KEY = KEYS.alertSchema, ALERT_BACKUP_KEY = KEYS.alertsBackup, ALERT_REJECTED_KEY = KEYS.alertsRejected;
export const ALERT_ROLLING_KEY = KEYS.alertRolling, MAX_ROLLING_STORE_CHARS = 600_000;
export const ALERT_SCHEMA_VERSION = 2;
export const MAX_ACTIVE_ALERTS = Infinity, MAX_FIRED_ALERTS = 1000, MAX_ALERT_LOG_ENTRIES = 300, MAX_REJECTED_ALERTS = 100;
export const MAX_ALERT_MESSAGE_LENGTH = 240, MAX_ALERT_TITLE_LENGTH = 80, MAX_ALERT_SETTINGS_CHARS = 4000;
export const MAX_ALERT_IMPORT_CHARS = 1_000_000, ALERT_EXPORT_VERSION = 1;
export const ALERT_SYMBOL_RE = /^[\p{L}\p{M}\p{N}_./#-]{1,50}$/u;
const ALERT_ID_RE = /^[a-z0-9]{4,24}$/;
export const DRAWING_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const INDICATOR_NAME_RE = /^[A-Za-z0-9_]{1,40}$/;
export const ALERT_EVERY_COOLDOWN_MS = 5000;
const ALERT_END_REASONS = ['triggered', 'expired', 'missed', 'drawing_removed'];
export const ALERT_STORAGE_FULL_MESSAGE = 'Alert not saved: storage full or blocked.';
/* fields an alert may carry, by kind: sanitizeAlert copies these and nothing else */
const ALERT_COMMON_FIELDS = ['watchlistId', 'id', 'kind', 's', 'created', 'fired', 'endReason', 'hit', 'paused', 'trigger', 'title', 'message', 'notifications', 'sound', 'lastPrice', 'lastTime', 'lastTriggered', 'triggerCount', 'cooldownMs'];
const PRICE_ALERT_FIELDS = ['crossingSince', 'condition', 'price', 'base', 'amount', 'moveInterval', 'dir', 'candles', 'candleInterval', 'windowStartBar'];
const DRAWING_ALERT_FIELDS = ['drawingId', 'drawingType', 'condition'];
const INDICATOR_ALERT_FIELDS = ['closeOnly', 'indicator', 'signal', 'interval', 'name', 'settings', 'params', 'lastBar'];

export const isPriceAlert = a => a.kind === undefined || a.kind === 'price';
export const isIndicatorAlert = a => a.kind === 'indicator';
export const isDrawingAlert = a => a.kind === 'drawing';
const isOptionalFinite = value => value === undefined || Number.isFinite(value);
export const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
export const chartIntervalOrDefault = () => (typeof state.tf === 'string' && isAlertTimeframe(state.tf) ? state.tf : '1m');
export const cloneJson = value => JSON.parse(JSON.stringify(value));

/* ---------- Storage problems are reported, never swallowed ---------- */
export const alertStorageListeners = [];
function reportAlertStorageProblem(message) {
    log.warn('alert-storage', message);
    for (const fn of alertStorageListeners) { try { fn(message); } catch (err) { log.warn('alert-storage-listener', err); } }
}

/* ---------- Validation ---------- */
/* Alerts saved by Version 6 / early Version 7 may use modes and fields that no longer exist: translate them, never reject them */
function upgradeLegacyAlert(raw) {
    if (!isPlainObject(raw)) return raw;
    const a = { ...raw };
    if (a.trigger === 'bar' || a.trigger === 'minute') a.trigger = 'every'; /* "once per bar / minute" are gone; repeating is the closest mode */
    delete a.expiresAt;
    if (!isIndicatorAlert(a)) delete a.interval;
    if (isPriceAlert(a) && a.dir === undefined && isMovingCondition(a.condition)) a.dir = a.condition && a.condition.startsWith('moving_down') ? 'down' : 'up';
    if (isPriceAlert(a) && isMovingCondition(a.condition)) {
        /* Version 7 stored a wall-clock deadline guessed from a 30-day default: rebuild the window in real candles of the chart's timeframe,
           starting now (the reference price is kept) */
        if (a.candleDeadline !== undefined || (a.candles !== undefined && a.windowStartBar === undefined)) {
            if (isValidCandleCount(a.candles)) { a.candleInterval = isAlertTimeframe(a.candleInterval) ? a.candleInterval : chartIntervalOrDefault(); a.windowStartBar = alertCandleWindowStart(a.candleInterval, Date.now()); }
            delete a.candleDeadline;
        }
        if (isUsablePrice(a.base)) a.price = a.base; /* a moving alert's price mirrors its reference price */
    }
    return a;
}
/* -> error text, or null when `a` is an acceptable (already sanitised) alert */
function validateAlert(a) {
    if (!isPlainObject(a)) return 'not an object';
    if (typeof a.id !== 'string' || !ALERT_ID_RE.test(a.id)) return 'invalid id';
    if (a.watchlistId !== undefined && (typeof a.watchlistId !== 'string' || !ALERT_ID_RE.test(a.watchlistId))) return 'invalid watchlist id';
    if (typeof a.s !== 'string' || !ALERT_SYMBOL_RE.test(a.s)) return 'invalid symbol';
    if (a.closeOnly !== undefined && typeof a.closeOnly !== 'boolean') return 'invalid close option';
    if (!isOptionalFinite(a.crossingSince)) return 'invalid crossing baseline';
    if (!Number.isFinite(a.created) || !Number.isFinite(a.fired) || a.fired < 0) return 'invalid timestamps';
    if (!isOptionalFinite(a.hit) || !isOptionalFinite(a.lastPrice) || !isOptionalFinite(a.lastTime) || !isOptionalFinite(a.lastTriggered) || !isOptionalFinite(a.lastBar)) return 'invalid runtime value';
    if (a.triggerCount !== undefined && !(Number.isInteger(a.triggerCount) && a.triggerCount >= 0)) return 'invalid trigger count';
    if (a.paused !== undefined && typeof a.paused !== 'boolean') return 'invalid paused flag';
    if (a.cooldownMs !== undefined && !(Number.isSafeInteger(a.cooldownMs) && a.cooldownMs >= 0)) return 'invalid cooldown';
    if (a.endReason !== undefined && !ALERT_END_REASONS.includes(a.endReason)) return 'invalid end reason';
    if (a.trigger !== undefined && !ALERT_TRIGGERS.includes(a.trigger)) return 'unsupported trigger';
    if (a.title !== undefined && typeof a.title !== 'string') return 'invalid title';
    if (a.message !== undefined && typeof a.message !== 'string') return 'invalid message';
    if (a.sound !== undefined && !ALERT_SOUND_IDS.includes(a.sound)) return 'unknown sound';
    if (a.notifications !== undefined && !(Array.isArray(a.notifications) && a.notifications.every(x => typeof x === 'string'))) return 'invalid notifications';
    if (a.kind !== undefined && !['price', 'drawing', 'indicator'].includes(a.kind)) return 'unknown alert kind';
    if (isIndicatorAlert(a)) return indicatorShapeError(a);
    if (isDrawingAlert(a)) return drawingShapeError(a);
    return priceShapeError(a);
}
function indicatorShapeError(a) {
    if (typeof a.indicator !== 'string' || !INDICATOR_NAME_RE.test(a.indicator)) return 'invalid indicator name';
    if (typeof a.signal !== 'string' || !INDICATOR_NAME_RE.test(a.signal)) return 'invalid indicator signal';
    if (!isAlertTimeframe(a.interval)) return 'unsupported timeframe';
    if (a.settings !== undefined && !isPlainObject(a.settings)) return 'invalid indicator settings';
    if (a.params !== undefined && !(isPlainObject(a.params) && Object.keys(a.params).length <= MAX_ALERT_PARAMS && Object.values(a.params).every(Number.isFinite))) return 'invalid indicator alert options';
    return null;
}
function drawingShapeError(a) {
    if (typeof a.drawingId !== 'string' || !DRAWING_ID_RE.test(a.drawingId)) return 'invalid drawing id';
    if (!DRAWING_ALERT_TYPES.includes(a.drawingType)) return 'unsupported drawing type';
    return isValidDrawingCondition(a.drawingType, a.condition) ? null : 'unsupported drawing condition';
}
function priceShapeError(a) {
    if (a.moveInterval !== undefined && (!['moving_up_pct', 'moving_down_pct'].includes(a.condition) || !isAlertTimeframe(a.moveInterval) || a.candles !== undefined)) return 'invalid rolling interval';
    const waitingForPrice = a.moveInterval && a.price === undefined && a.base === undefined;
    if (!waitingForPrice && !isUsablePrice(a.price)) return 'invalid price';
    if (a.dir !== 'up' && a.dir !== 'down') return 'invalid direction';
    if (a.condition === undefined) return a.candles === undefined ? null : 'candles need a moving condition';
    if (!isValidPriceCondition(a.condition)) return 'unsupported condition';
    if (isMovingCondition(a.condition)) {
        if ((!waitingForPrice && !isUsablePrice(a.base)) || !isUsablePrice(a.amount)) return 'invalid moving alert amount or reference price'; /* creation also limits the amount (movingAmountError); a stored alert's reference moves, so only positivity is a storage rule */
        if (a.candles === undefined) return a.candleInterval === undefined && a.windowStartBar === undefined ? null : 'window fields without candles';
        if (a.condition !== 'moving_up_pct') return 'only Moving up % has a candle window';
        if (!isValidCandleCount(a.candles) || !isAlertTimeframe(a.candleInterval) || !Number.isInteger(a.windowStartBar)) return 'invalid candle window';
        return null;
    }
    return a.candles === undefined ? null : 'candles need a moving condition';
}
/* Brings the run-time fields of one alert into a state the lifecycle allows (never both stopped and paused, a reason only when stopped) */
function normalizeAlertState(a) {
    if (a.fired > 0) { delete a.paused; if (!ALERT_END_REASONS.includes(a.endReason)) a.endReason = 'triggered'; }
    else { delete a.endReason; if (a.paused === false) delete a.paused; }
    if (a.triggerCount === undefined && a.lastTriggered !== undefined) a.triggerCount = 1;
    return a;
}
/* -> { alert } with a clean copy, or { error } */
export function sanitizeAlert(raw) {
    if (!isPlainObject(raw)) return { error: 'not an object' };
    const source = upgradeLegacyAlert(raw);
    const kindFields = isIndicatorAlert(source) ? INDICATOR_ALERT_FIELDS : isDrawingAlert(source) ? DRAWING_ALERT_FIELDS : PRICE_ALERT_FIELDS;
    const clean = {};
    for (const field of [...ALERT_COMMON_FIELDS, ...kindFields]) if (source[field] !== undefined) clean[field] = source[field];
    if (typeof clean.title === 'string') clean.title = clean.title.trim().slice(0, MAX_ALERT_TITLE_LENGTH);
    if (typeof clean.message === 'string') clean.message = clean.message.slice(0, MAX_ALERT_MESSAGE_LENGTH);
    if (!clean.title) delete clean.title;
    if (Array.isArray(clean.notifications)) clean.notifications = normalizedAlertChannels(clean.notifications);
    if (clean.params !== undefined) clean.params = cloneJson(clean.params);
    if (clean.settings !== undefined) {
        if (!isPlainObject(clean.settings) || JSON.stringify(clean.settings).length > MAX_ALERT_SETTINGS_CHARS) return { error: 'invalid indicator settings' };
        clean.settings = cloneJson(clean.settings);
    }
    const error = validateAlert(clean);
    return error ? { error } : { alert: normalizeAlertState(clean) };
}
export const isValidAlert = a => !!sanitizeAlert(a).alert;

/* Log entries: one per notification, newest first, at most MAX_ALERT_LOG_ENTRIES */
const isValidLogEntry = e => isPlainObject(e) && typeof e.id === 'string' && typeof e.s === 'string' && typeof e.text === 'string' && Number.isFinite(e.time);
export const sanitizeLogList = list => (Array.isArray(list) ? list.filter(isValidLogEntry).slice(0, MAX_ALERT_LOG_ENTRIES) : []);

/* ---------- Reading ---------- */
/* Splits a stored list into valid alerts and rejects; later duplicates of an id and alerts beyond the active limit are rejects too */
export function sanitizeAlertList(list) {
    const alertsOut = [], rejected = [], seen = new Set(), settings = new Map();
    for (const item of Array.isArray(list) ? list : []) {
        const result = sanitizeAlert(item);
        if (!result.alert) { rejected.push({ item, error: result.error }); continue; }
        if (seen.has(result.alert.id)) { rejected.push({ item, error: 'duplicate id' }); continue; }
        seen.add(result.alert.id);
        if (result.alert.settings) {
            const key = JSON.stringify(result.alert.settings);
            if (!settings.has(key)) settings.set(key, result.alert.settings);
            result.alert.settings = settings.get(key);
        }
        alertsOut.push(result.alert);
    }
    return { alerts: alertsOut, rejected };
}
/* What is stored right now, validated. `unreadable` is true when the key holds something that is not a list at all. */
export function readStoredAlerts() {
    const raw = store.get(ALERT_KEY, []);
    const result = sanitizeAlertList(raw);
    return { ...result, unreadable: !Array.isArray(raw) };
}
export const readStoredAlertLog = () => sanitizeLogList(store.get(ALERT_LOG_KEY, []));

/* Rejected alerts are kept (newest first, capped) so a validation rule can never destroy someone's data unnoticed */
export function quarantineAlerts(rejected) {
    if (!rejected.length) return;
    const kept = store.get(ALERT_REJECTED_KEY, []);
    const entries = rejected.map(r => ({ at: Date.now(), error: r.error, item: r.item }));
    const merged = [...entries, ...(Array.isArray(kept) ? kept : [])].slice(0, MAX_REJECTED_ALERTS);
    if (store.set(ALERT_REJECTED_KEY, merged) === false) reportAlertStorageProblem(`${rejected.length} invalid alert(s) could not be isolated.`);
    else reportAlertStorageProblem(`${rejected.length} invalid alert(s) moved to "${ALERT_REJECTED_KEY}".`);
}

/* ---------- Rolling Move histories (best effort: alerts never depend on them) ----------
   { [alertId]: snapshot } as made by exportRollingMove. Entries are validated when they are imported, not here. */
export function readStoredRollingMoves() {
    const raw = store.get(ALERT_ROLLING_KEY, {});
    return isPlainObject(raw) ? raw : {};
}
/* Entries beyond the size budget are left out (those alerts start a fresh history), so this key can never use up the room alerts need. -> stored? */
export function writeStoredRollingMoves(moves) {
    const kept = {};
    let size = 2;
    for (const [id, snapshot] of Object.entries(moves)) {
        const cost = id.length + JSON.stringify(snapshot).length + 4;
        if (size + cost > MAX_ROLLING_STORE_CHARS) continue;
        kept[id] = snapshot; size += cost;
    }
    return store.set(ALERT_ROLLING_KEY, kept) !== false;
}
/* Frees the space of the histories when an alert write does not fit. -> true when something was removed */
function dropStoredRollingMoves() {
    return Object.keys(readStoredRollingMoves()).length > 0 && store.set(ALERT_ROLLING_KEY, {}) !== false;
}

/* ---------- Migration (schema 1 -> 2) with backup and rollback ---------- */
export function migrateAlertStorage() {
    const version = store.get(ALERT_SCHEMA_KEY, 1);
    if (Number.isInteger(version) && version >= ALERT_SCHEMA_VERSION) return { migrated: false };
    const raw = store.get(ALERT_KEY, null);
    if (!Array.isArray(raw) || !raw.length) { store.set(ALERT_SCHEMA_KEY, ALERT_SCHEMA_VERSION); return { migrated: false }; }
    if (store.set(ALERT_BACKUP_KEY, { version, savedAt: Date.now(), alerts: raw }) === false) {
        reportAlertStorageProblem('No backup space. Alerts still work; upgrade retries on restart.');
        return { migrated: false, failed: true };
    }
    const upgraded = sanitizeAlertList(raw);
    const wrote = store.set(ALERT_KEY, upgraded.alerts) !== false;
    const check = wrote ? store.get(ALERT_KEY, null) : null;
    const verified = Array.isArray(check) && check.length === upgraded.alerts.length && upgraded.alerts.length + upgraded.rejected.length === raw.length;
    if (!verified) {
        store.set(ALERT_KEY, raw); /* rollback: put the original list back byte for byte (as parsed) */
        reportAlertStorageProblem('Upgrade reverted. Alerts unchanged.');
        return { migrated: false, failed: true };
    }
    quarantineAlerts(upgraded.rejected);
    store.set(ALERT_SCHEMA_KEY, ALERT_SCHEMA_VERSION);
    return { migrated: true, kept: upgraded.alerts.length, rejected: upgraded.rejected.length };
}

/* ---------- Writing ---------- */
/* serialised text of what this context last wrote or loaded, per key: an unchanged list is not written again (no needless storage
   events in other tabs) and a different stored text tells us another context wrote in the meantime */
const alertStorageSeen = { alerts: null, log: null };
const serializeForStorage = value => JSON.stringify(value);
function writeAlertKey(key, slot, value) {
    const text = serializeForStorage(value);
    if (alertStorageSeen[slot] === text) return true;
    if (store.set(key, value) === false) return false;
    alertStorageSeen[slot] = text;
    return true;
}
export const rememberStoredAlerts = list => { alertStorageSeen.alerts = serializeForStorage(list); };
export const rememberStoredLog = list => { alertStorageSeen.log = serializeForStorage(list); };
/* has another context changed the alert list since this one last read or wrote it? */
export function alertListChangedElsewhere() {
    if (alertStorageSeen.alerts === null) return false;
    return serializeForStorage(store.get(ALERT_KEY, [])) !== alertStorageSeen.alerts;
}
/* Quota recovery: drop stale history in steps until the write fits. History (fired alerts, log lines) goes first, active alerts never. */
const ALERT_QUOTA_STEPS = [{ fired: 300, log: 150 }, { fired: 50, log: 50 }, { fired: 0, log: 0 }];
const withoutOldFired = (list, keep) => {
    const keepIds = new Set(list.filter(a => a.fired).sort((x, y) => y.fired - x.fired).slice(0, keep).map(a => a.id));
    return list.filter(a => !a.fired || keepIds.has(a.id));
};
/* -> { ok, alerts, log, trimmed } where alerts / log are what is really stored now (shorter than the input when trimmed) */
export function writeAlertState(alertList, logList) {
    const previous = store.get(ALERT_KEY, []);
    let nextAlerts = alertList, nextLog = logList, trimmed = false;
    let wroteAlerts = writeAlertKey(ALERT_KEY, 'alerts', nextAlerts);
    if (!wroteAlerts && dropStoredRollingMoves()) wroteAlerts = writeAlertKey(ALERT_KEY, 'alerts', nextAlerts); /* the histories are the cheapest thing to lose */
    for (const step of ALERT_QUOTA_STEPS) {
        if (wroteAlerts) break;
        nextAlerts = withoutOldFired(nextAlerts, step.fired); trimmed = true;
        wroteAlerts = writeAlertKey(ALERT_KEY, 'alerts', nextAlerts);
    }
    let wroteLog = wroteAlerts && writeAlertKey(ALERT_LOG_KEY, 'log', nextLog);
    for (const step of ALERT_QUOTA_STEPS) {
        if (!wroteAlerts || wroteLog) break;
        // Trimming history must not turn a failed append into a successful empty log.
        if (step.log === 0 && logList.length) break;
        nextLog = nextLog.slice(0, step.log); trimmed = true;
        wroteLog = writeAlertKey(ALERT_LOG_KEY, 'log', nextLog);
    }
    if (wroteAlerts && !wroteLog) {
        writeAlertKey(ALERT_KEY, 'alerts', previous);
        rememberStoredAlerts(previous); /* a refused rollback must be detected as an external change */
    }
    const ok = wroteAlerts && wroteLog;
    if (!ok) reportAlertStorageProblem(ALERT_STORAGE_FULL_MESSAGE);
    else if (trimmed) reportAlertStorageProblem('Storage low. Oldest alert history removed.');
    return { ok, alerts: nextAlerts, log: nextLog, trimmed };
}

import { runAlertTransaction, activeAlerts, alertNow, pendingAlerts } from './alert-state.js';
import { state } from '../core/state.js';
import { sanitizeAlert, isIndicatorAlert, isPriceAlert, isDrawingAlert, cloneJson, ALERT_EXPORT_VERSION, MAX_ALERT_IMPORT_CHARS, isPlainObject } from './alert-storage.js';
import { livePrice, triggerError, commonAlertFields, buildPriceAlertFields, indicatorConditionDef, sameIndicatorConfig, indicatorRegistry, indicatorConfigError } from './alert-normalize.js';
import { sweepElapsedAlertWindows } from './alert-eval.js';
import { primeIndicatorAlert, storedDrawingIds } from './alert-indicator.js';
import { resetRollingMove, isUsablePrice, evaluateRollingMove, MS_PER_SECOND, alertCandleWindowElapsed, isMovingCondition, alertCandleWindowStart, INDICATOR_ALERT_TRIGGERS, ALERT_TRIGGERS, LEGACY_LEVEL_CONDITION, isValidDrawingCondition, resolveIndicatorAlertParams } from './alert-conditions.js';
import { appendAlertLogEntries, stopAlert, newAlertId } from './alert-log.js';
/* ---------- List editing ---------- */
export function removeAlerts(ids) {
    const doomed = new Set(ids);
    return runAlertTransaction(() => {
        const before = state.alerts.length;
        state.alerts = state.alerts.filter(a => !doomed.has(a.id));
        return { ok: true, removed: before - state.alerts.length, noop: state.alerts.length === before };
    });
}
export const removeAlert = id => removeAlerts([id]);
/* Restore exact alert snapshots for the UI's short-lived Undo action. */
export function restoreAlertSnapshots(snapshots) {
    const list = (Array.isArray(snapshots) ? snapshots : [snapshots]).map(s => sanitizeAlert(s).alert).filter(Boolean);
    const result = runAlertTransaction(() => {
        const seen = new Set(state.alerts.map(a => a.id));
        const valid = list.filter(a => { if (seen.has(a.id)) return false; seen.add(a.id); return true; });
        if (!valid.length) return { ok: false, error: 'These alerts can no longer be restored.' };
        for (const a of valid) state.alerts.push(a);
        return { ok: true, restored: valid.length };
    });
    if (result.ok) { sweepElapsedAlertWindows(); activeAlerts().filter(isIndicatorAlert).forEach(a => primeIndicatorAlert(a.s, a.interval)); }
    return result;
}
/* The tick baseline restarts from the live price after a pause or a restart: the price that was current before the pause is not "the previous tick" */
function resetTickBaseline(a) {
    if (a.moveInterval) resetRollingMove(a);
    if (isPriceAlert(a)) a.crossingSince = alertNow();
    delete a.lastPrice; delete a.lastTime;
    const last = livePrice(a.s);
    if (isUsablePrice(last)) { a.lastPrice = last; if (a.moveInterval) evaluateRollingMove(a, last, alertNow()); }
    if (isDrawingAlert(a)) a.lastTime = alertNow() / MS_PER_SECOND;
}
/* Pause / resume. An alert whose candle window has elapsed is never reopened by Resume: it expires instead (Restart starts a new window). */
function setAlertPaused(id, paused) {
    return runAlertTransaction(() => {
        const a = state.alerts.find(x => x.id === id && !x.fired);
        if (!a) return { ok: false, error: 'Alert is not active.' };
        if (!!a.paused === paused) return { ok: true, noop: true };
        if (!paused && alertCandleWindowElapsed(a, alertNow())) {
            appendAlertLogEntries([stopAlert(a, 'expired', alertNow()).event]);
            return { ok: true, expired: true };
        }
        if (paused) a.paused = true; else { delete a.paused; resetTickBaseline(a); }
        return { ok: true };
    });
}
export const pauseAlert = id => setAlertPaused(id, true);
export const resumeAlert = id => setAlertPaused(id, false);
function setAllAlertsPaused(paused, watchlistId) {
    return runAlertTransaction(() => {
        const now = alertNow();
        const targets = pendingAlerts().filter(a => (!watchlistId || a.watchlistId === watchlistId) && !!a.paused !== paused);
        for (const a of targets) {
            if (paused) a.paused = true;
            else if (alertCandleWindowElapsed(a, now)) appendAlertLogEntries([stopAlert(a, 'expired', now).event]);
            else { delete a.paused; resetTickBaseline(a); }
        }
        return { ok: true, changed: targets.length, expired: targets.filter(a => a.endReason === 'expired').length, noop: !targets.length };
    });
}
export const setWatchlistPaused = (id, paused) => setAllAlertsPaused(paused, id);
export const pauseAllAlerts = () => setAllAlertsPaused(true);
export const resumeAllAlerts = () => setAllAlertsPaused(false);

/* Fresh run-time state for an alert that starts (again): no hit, no throttle, not stopped, references and candle window taken from now.
   `triggerCount` is never reset: it is the sequence number that keeps one trigger from being announced twice. */
function resetAlertRuntime(a, keepPaused = false) {
    a.fired = 0; delete a.endReason; delete a.hit; delete a.lastTriggered; if (!keepPaused) delete a.paused;
    if (isIndicatorAlert(a)) { a.lastBar = 0; return; }
    delete a.lastBar;
    resetTickBaseline(a);
    if (isMovingCondition(a.condition)) {
        const last = livePrice(a.s);
        if (isUsablePrice(last)) { a.base = last; a.price = last; }
        if (a.candles !== undefined) a.windowStartBar = alertCandleWindowStart(a.candleInterval, alertNow());
    }
}
/* Changes a pending alert. Allowed for every kind: title, message, notifications, sound and trigger.
   Price alerts also take condition, price, amount, candles; drawing alerts take condition. A change starts the alert afresh.
   -> { ok: true } or { ok: false, error } */
export function updateAlert(id, patch) {
    return runAlertTransaction(() => applyAlertEdit(id, patch));
}
function applyAlertEdit(id, patch) {
        const a = state.alerts.find(x => x.id === id && !x.fired);
        if (!a) return { ok: false, error: 'Alert is no longer editable.' };
        const allowed = isIndicatorAlert(a) ? INDICATOR_ALERT_TRIGGERS : ALERT_TRIGGERS;
        const merged = { ...a, ...patch };
        const invalid = triggerError(merged, allowed);
        if (invalid) return { ok: false, error: invalid };
        const common = commonAlertFields(merged, a.message);
        let kindFields = {};
        const priceChanged = isPriceAlert(a) && ((merged.condition || LEGACY_LEVEL_CONDITION) !== (a.condition || LEGACY_LEVEL_CONDITION)
            || (!isMovingCondition(merged.condition) && merged.price !== a.price)
            || merged.amount !== a.amount || (merged.candles ?? null) !== (a.candles ?? null)
            || (merged.condition?.endsWith('_pct') && patch.interval !== undefined && patch.interval !== a.moveInterval)
            || (merged.candles && patch.interval !== undefined && patch.interval !== a.candleInterval));
        let reset = priceChanged || merged.trigger !== a.trigger || (isDrawingAlert(a) && merged.condition !== a.condition);
        if (priceChanged) {
            const last = livePrice(a.s);
            if (!isUsablePrice(last)) return { ok: false, error: 'No live price for this symbol yet.' };
            /* the timeframe of a window stays the one chosen at creation unless the caller names another: editing on another chart timeframe changes nothing */
            const options = { ...merged, interval: patch.interval !== undefined ? patch.interval : a.moveInterval || a.candleInterval };
            if (!('candles' in patch) && options.condition !== 'moving_up_pct') delete options.candles;
            const built = buildPriceAlertFields(a.s, merged.price, options, last, a.id);
            if (!built.ok) return built;
            kindFields = built.fields;
            for (const field of ['base', 'amount', 'moveInterval', 'candles', 'candleInterval', 'windowStartBar']) delete a[field];
        } else if (isDrawingAlert(a)) {
            if (!isValidDrawingCondition(a.drawingType, merged.condition)) return { ok: false, error: 'Unsupported alert condition for this drawing.' };
            kindFields = { condition: merged.condition };
        }
        if (isIndicatorAlert(a) && patch.params !== undefined) {
            const def = indicatorConditionDef(a.indicator, a.signal);
            const resolved = def ? resolveIndicatorAlertParams(def.params, patch.params) : { ok: true, params: {} };
            if (!resolved.ok) return resolved;
            if (pendingAlerts().some(x => x.id !== a.id && sameIndicatorConfig(x, a.s, a.indicator, a.signal, a.interval, a.settings, resolved.params))) return { ok: false, error: 'This alert already exists.' };
            reset ||= Object.keys({ ...a.params, ...resolved.params }).some(key => a.params?.[key] !== resolved.params[key]);
            a.params = resolved.params;
        }
        if (!common.title) delete a.title;
        if (!common.sound) delete a.sound;
        Object.assign(a, kindFields, common);
        if (reset) resetAlertRuntime(a, true);
        return { ok: true };
}
/* Moves the level of a pending PRICE alert; the direction is recomputed from the live price. -> { ok: true } or { ok: false, error } */
function editAlert(id, price) {
    if (!isUsablePrice(price)) return { ok: false, error: 'Enter a price above 0.' };
    return runAlertTransaction(() => {
        const a = state.alerts.find(x => x.id === id && !x.fired && isPriceAlert(x));
        if (!a) return { ok: false, error: 'Alert is no longer editable.' };
        if (a.condition !== undefined) return applyAlertEdit(id, { price });
        const last = livePrice(a.s);
        if (!isUsablePrice(last)) return { ok: false, error: 'No live price for this symbol yet.' };
        if (price === last) return { ok: false, error: 'That is the current price.' };
        if (pendingAlerts().some(x => x.id !== id && isPriceAlert(x) && x.s === a.s && x.price === price)) return { ok: false, error: 'This alert already exists.' };
        a.price = price;
        a.dir = price > last ? 'up' : 'down';
        return { ok: true };
    });
}
/* Moves the level ('price') of a pending price alert, keeping everything else. */
export function updateAlertLevel(id, field, price) {
    const a = state.alerts.find(x => x.id === id && !x.fired && isPriceAlert(x));
    if (!a || field !== 'price') return { ok: false, error: 'Alert is no longer editable.' };
    return updateAlert(id, { [field]: price });
}
/* A rejected price (duplicate, current price...) simply leaves the alert where it was */
export const updateAlertPrice = (id, price, field = 'price') => (field === 'price' ? editAlert(id, price) : updateAlertLevel(id, field, price));

/* An alert as a configuration only: no run-time state of any kind (the reference price and the candle window are taken again when it starts) */
const RUNTIME_ALERT_FIELDS = ['crossingSince', 'fired', 'endReason', 'paused', 'hit', 'lastTriggered', 'triggerCount', 'lastPrice', 'lastTime', 'lastBar', 'windowStartBar'];
const withoutRuntimeState = a => { const copy = cloneJson(a); for (const field of RUNTIME_ALERT_FIELDS) delete copy[field]; return copy; };
/* A new pending alert with the same settings (an explicit request, so the duplicate check does not apply). -> { ok, error? } */

/* Re-arms a stopped alert in place with a fresh reference, a fresh candle window and no old hit. An alert whose drawing is gone cannot restart. */
export function restartAlert(id) {
    const result = runAlertTransaction(() => {
        const a = state.alerts.find(x => x.id === id && x.fired);
        if (!a) return { ok: false, error: 'Alert is not stopped.' };
        if (isDrawingAlert(a)) { const ids = storedDrawingIds(a.s); if (ids && !ids.has(a.drawingId)) return { ok: false, error: 'The drawing of this alert no longer exists.' }; }
        resetAlertRuntime(a);
        return { ok: true };
    });
    const a = result.ok && state.alerts.find(x => x.id === id);
    if (a && isIndicatorAlert(a)) primeIndicatorAlert(a.s, a.interval);
    return result;
}

/* ---------- Event log: nothing here ever touches an alert ---------- */
export function removeAlertLogEntry(id) {
    return runAlertTransaction(() => { const before = state.alertLog.length; state.alertLog = state.alertLog.filter(e => e.id !== id); return { ok: true, noop: state.alertLog.length === before }; });
}
export function clearAlertLog() {
    if (!state.alertLog.length) return { ok: true };
    return runAlertTransaction(() => { state.alertLog = []; return { ok: true }; });
}

/* ---------- Export / import (JSON file) ---------- */
export const exportAlertsJson = () => JSON.stringify({ version: ALERT_EXPORT_VERSION, alerts: pendingAlerts().map(withoutRuntimeState) }, null, 2);
/* Adds the valid alerts of an exported file as new pending alerts. Every item is rebuilt from the whitelist and validated like a
   stored alert; invalid items, duplicates of an existing alert and items beyond the active limit are skipped. -> { ok, added, skipped } */
export function importAlertsJson(text) {
    if (typeof text !== 'string' || text.length > MAX_ALERT_IMPORT_CHARS) return { ok: false, error: 'File too large.' };
    let parsed;
    try { parsed = JSON.parse(text); } catch (err) { return { ok: false, error: 'This file is not valid JSON.' }; }
    const list = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.alerts) ? parsed.alerts : null;
    if (!Array.isArray(parsed) && parsed?.version !== ALERT_EXPORT_VERSION) return {ok:false,error:'Unsupported alert export version.'};
    if (list && list.length > 10000) return {ok:false,error:'Too many import records.'};
    if (!list) return { ok: false, error: 'This file does not contain alerts.' };
    const result = runAlertTransaction(() => {
        let added = 0;
        for (const item of list) {
            const candidate = isPlainObject(item) ? sanitizeAlert({ ...withoutRuntimeState(item), id: newAlertId(), created: Date.now(), fired: 0 }).alert : null;
            if (!candidate || !importableAlert(candidate)) continue;
            resetAlertRuntime(candidate);
            state.alerts.push(candidate);
            added += 1;
        }
        return { ok: true, added, skipped: list.length - added };
    });
    if (result.ok) activeAlerts().filter(isIndicatorAlert).forEach(a => primeIndicatorAlert(a.s, a.interval));
    return result;
}
/* Imported alerts must not duplicate a pending one and, once the indicator registry is loaded, must name a real indicator signal */
function importableAlert(candidate) {
    if (isIndicatorAlert(candidate)) {
        const module = indicatorRegistry()?.get(candidate.indicator);
        if (!module || Object.keys(candidate.settings || {}).some(k => !Object.hasOwn(module.defaults || {}, k) || typeof candidate.settings[k] !== typeof module.defaults[k])) return false;
        if (indicatorConfigError(candidate.indicator, candidate.signal, candidate.params)) return false;
        return !pendingAlerts().some(a => sameIndicatorConfig(a, candidate.s, candidate.indicator, candidate.signal, candidate.interval, candidate.settings, candidate.params));
    }
    if (isDrawingAlert(candidate)) return !pendingAlerts().some(a => isDrawingAlert(a) && a.s === candidate.s && a.drawingId === candidate.drawingId && a.condition === candidate.condition);
    const same = x => isPriceAlert(x) && x.s === candidate.s && (x.condition || LEGACY_LEVEL_CONDITION) === (candidate.condition || LEGACY_LEVEL_CONDITION);
    if (isMovingCondition(candidate.condition)) return !pendingAlerts().some(x => same(x) && x.amount === candidate.amount && x.candles === candidate.candles && x.moveInterval === candidate.moveInterval && x.candleInterval === candidate.candleInterval);
    return !pendingAlerts().some(x => same(x) && x.price === candidate.price);
}


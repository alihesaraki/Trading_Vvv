import { features } from '../core/features.js';
import { DRAWINGS_CACHE_MS, DRAWINGS_CACHE_MAX, alertEngineRuns, alertNow, happenedBeforeAlertSession, indexedAlerts, INDICATOR_ALERT_MIN_CANDLES, INDICATOR_ALERT_MAX_CANDLES, indicatorAlertKey, indicatorAlertsFor, INDICATOR_ALERT_RETRY_MS, indicatorAlertStreams, rebuildAlertIndex, INDICATOR_ALERT_TRIM_AT, emitAlertsChanged, INDICATOR_CATCH_UP_CANDLES } from './alert-state.js';
import { store, log, PANE } from '../core/bootstrap.js';
import { DRAWINGS_KEY_PREFIX, isPlainObject, isDrawingAlert } from './alert-storage.js';
import { isDrawingAlertable, alertBarIndex, MS_PER_SECOND } from './alert-conditions.js';
import { stopAlert, commitAlertEntries, fireAlert } from './alert-log.js';
import { state } from '../core/state.js';
import { indicatorRegistry, stableAlertJson, indicatorRequiresClose } from './alert-normalize.js';
import { getJ } from '../core/http.js';
import { EXCHANGE } from '../core/exchange.js';
import { candle, bar } from '../chart/chart.js';
/* ---------- Drawings: read straight from their own storage, never from the chart ---------- */
export const drawingsCache = new Map();
function drawingsOfSymbol(symbol) {
    const now = performance.now();
    const cached = drawingsCache.get(symbol);
    if (cached && now - cached.at < DRAWINGS_CACHE_MS) return cached.items;
    const raw = store.get(DRAWINGS_KEY_PREFIX + symbol, []);
    const items = Array.isArray(raw) ? raw.filter(isDrawingAlertable) : [];
    if (drawingsCache.size >= DRAWINGS_CACHE_MAX) drawingsCache.clear();
    drawingsCache.set(symbol, { at: now, items });
    return items;
}
/* The drawings of `symbol` an alert can be attached to (always read fresh: the dialog lists what is on the chart right now) */
export const alertableDrawings = symbol => { drawingsCache.delete(symbol); return drawingsOfSymbol(symbol); };
export const findAlertDrawing = a => drawingsOfSymbol(a.s).find(d => d.id === a.drawingId) || null;
/* Ids of ALL drawings stored for `symbol` (any type), or null when the key is missing or unreadable: "unknown" is never "deleted" */
export function storedDrawingIds(symbol) {
    const raw = store.get(DRAWINGS_KEY_PREFIX + symbol, null);
    return Array.isArray(raw) ? new Set(raw.filter(d => isPlainObject(d) && typeof d.id === 'string').map(d => d.id)) : null;
}
/* Stops every pending alert whose drawing is gone from `symbols` (one commit, one log line each). Safe to call at any time. */
export function reconcileDrawingAlerts(symbols) {
    if (!alertEngineRuns()) return;
    const now = alertNow(), stopped = [];
    for (const symbol of new Set(symbols)) {
        const ids = storedDrawingIds(symbol);
        if (!ids) continue;
        for (const a of indexedAlerts(symbol)) if (isDrawingAlert(a) && !a.fired && !ids.has(a.drawingId)) stopped.push(stopAlert(a, 'drawing_removed', now));
    }
    commitAlertEntries(stopped);
}
export const reconcileAllDrawingAlerts = () => reconcileDrawingAlerts(state.alerts.filter(a => isDrawingAlert(a) && !a.fired).map(a => a.s));

/* ---------- Indicator alerts: own candle history per (symbol, timeframe) ---------- */
const indicatorAlertData = new Map(), indicatorAlertLoads = new Set(), indicatorAlertRetryAt = new Map();
let indicatorAlertGeneration = 0; /* bumped by every reset: a history request started before it is discarded when it answers */

/* How many candles the slowest indicator among `relevant` needs to be warm, within Binance's limit of 1500 per request */
function indicatorAlertHistoryLimit(relevant) {
    const needs = relevant.map(a => {
        const registry = indicatorRegistry(), module = registry && registry.get(a.indicator);
        if (!module) return INDICATOR_ALERT_MIN_CANDLES;
        const params = { ...module.defaults, ...a.settings };
        if (a.indicator === 'volume') params.showMA = true; /* the same override the calculation uses */
        try { return module.need(params); } catch (err) { log.warn('indicator-alert-need', err); return INDICATOR_ALERT_MIN_CANDLES; }
    });
    return Math.min(INDICATOR_ALERT_MAX_CANDLES, Math.max(INDICATOR_ALERT_MIN_CANDLES, ...needs) + 10);
}
const isUsableCandle = c => isPlainObject(c) && [c.time, c.open, c.high, c.low, c.close].every(Number.isFinite);
const queuedIndicatorLoads = new Map();
const MAX_PARALLEL_INDICATOR_LOADS = 4;
export async function primeIndicatorAlert(symbol, interval) {
    const key = indicatorAlertKey(symbol, interval);
    if (!alertEngineRuns() || indicatorAlertData.has(key) || indicatorAlertLoads.has(key)) return;
    if (Date.now() < (indicatorAlertRetryAt.get(key) || 0)) return; /* a failed load is retried later, not on every 250ms kline */
    const relevant = indicatorAlertsFor(symbol, interval);
    if (!relevant.length) return;
    if (indicatorAlertLoads.size >= MAX_PARALLEL_INDICATOR_LOADS) {
        queuedIndicatorLoads.set(key, [symbol, interval]);
        return;
    }
    indicatorAlertLoads.add(key);
    const generation = indicatorAlertGeneration;
    let reload = false;
    try {
        const limit = indicatorAlertHistoryLimit(relevant);
        const raw = await getJ(EXCHANGE.klinesUrl({ symbol, interval, limit }));
        if (!Array.isArray(raw) || !raw.length) throw new Error('No candle history returned');
        const candles = raw.map(candle).filter(isUsableCandle);
        if (!candles.length) throw new Error('No usable candles');
        if (generation !== indicatorAlertGeneration) reload = true; /* a reconnect happened meanwhile: this history may already have a hole, ask again */
        else {
            indicatorAlertData.set(key, candles);
            indicatorAlertRetryAt.delete(key);
            catchUpIndicatorAlerts(symbol, interval, candles);
        }
    } catch (err) {
        indicatorAlertRetryAt.set(key, Date.now() + INDICATOR_ALERT_RETRY_MS);
        reportIndicatorHealth(relevant,'History unavailable · retrying');
        log.warn('indicator-alert-history', err);
    } finally {
        indicatorAlertLoads.delete(key);
        while (queuedIndicatorLoads.size && indicatorAlertLoads.size < MAX_PARALLEL_INDICATOR_LOADS) {
            const [nextKey, pair] = queuedIndicatorLoads.entries().next().value;
            queuedIndicatorLoads.delete(nextKey);
            primeIndicatorAlert(...pair);
        }
    }
    if (reload) primeIndicatorAlert(symbol, interval);
}
/* After a reconnect the stored candles may have a hole: forget them so the next kline reloads a complete history */
export function resetIndicatorAlertData() {
    indicatorAlertGeneration += 1;
    indicatorAlertData.clear();
    indicatorAlertRetryAt.clear();
    if (alertEngineRuns()) indicatorAlertStreams().map(key => key.split('|')).forEach(([symbol, interval]) => primeIndicatorAlert(symbol, interval));
}
/* Frees the candle history of streams no alert needs any more */
export function pruneIndicatorAlertData() {
    if (!indicatorAlertData.size) return;
    if (!state.alertIndex) rebuildAlertIndex();
    const needed = new Set(state.alertStreamCache);
    for (const key of [...indicatorAlertData.keys()]) if (!needed.has(key)) { indicatorAlertData.delete(key); indicatorAlertRetryAt.delete(key); }
}
/* Writes one kline into the history: replaces the forming candle, appends a new one, ignores a stale one. -> false when ignored */
function mergeIndicatorAlertCandle(candles, next) {
    const last = candles[candles.length - 1];
    if (last.time === next.time) candles[candles.length - 1] = next;
    else if (next.time > last.time) candles.push(next);
    else return false;
    if (candles.length > INDICATOR_ALERT_TRIM_AT) candles.splice(0, candles.length - INDICATOR_ALERT_MAX_CANDLES);
    return true;
}
/* Alerts of the same indicator with the same settings share one calculation: -> [{ config, members }] */
const indicatorHealth = new WeakMap();
export const indicatorStatus = a => indicatorHealth.get(a) || '';
function reportIndicatorHealth(members, status) {
    let changed = false;
    for (const a of members) if (indicatorStatus(a) !== status) {indicatorHealth.set(a,status); changed=true;}
    if (changed) emitAlertsChanged();
}
function groupIndicatorAlerts(relevant) {
    const groups = new Map();
    for (const a of relevant) {
        const settings = a.settings || {}, groupKey = a.indicator + '|' + a.signal + stableAlertJson(settings) + stableAlertJson(a.params || {});
        if (!groups.has(groupKey)) groups.set(groupKey, { config: { indicator: a.indicator, signal: a.signal, settings, params: a.params || {} }, members: [] });
        groups.get(groupKey).members.push(a);
    }
    for (const group of groups.values()) group.config.onStatus = status => reportIndicatorHealth(group.members,status);
    return [...groups.values()];
}
/* The alert's own option, or the indicator's rule (HalfTrend): checked here too so alerts saved or imported without the flag still wait for the close */
const waitsForClose = a => a.closeOnly === true || indicatorRequiresClose(a.indicator);
const indicatorEngineReady = () => !PANE && typeof window !== 'undefined' && features.indicators && typeof features.indicators.alertSignalsFor === 'function';
/* Called for EVERY kline the page receives (websocket.js), including the chart's own symbol/timeframe. */
export function checkSymbolIndicatorAlerts(symbol, interval, kline) {
    if (!alertEngineRuns() || !indicatorEngineReady() || !kline || typeof kline !== 'object') return;
    const relevant = indicatorAlertsFor(symbol, interval);
    if (!relevant.length) return;
    const candles = indicatorAlertData.get(indicatorAlertKey(symbol, interval));
    if (!candles || !candles.length) { primeIndicatorAlert(symbol, interval); return; }
    const next = bar(kline);
    if (!isUsableCandle(next) || !mergeIndicatorAlertCandle(candles, next)) return;
    const now = alertNow();
    const current = candles[candles.length - 1], entries = [];
    const calcCache = new Map();
    for (const { config, members } of groupIndicatorAlerts(relevant)) {
        if (kline.x !== true && members.every(waitsForClose)) continue;
        config.calcCache = calcCache;
        const signalIds = new Set(features.indicators.alertSignalsFor(candles, [config]).map(x => x.signal));
        for (const a of members) {
            if ((waitsForClose(a) && kline.x !== true) || !signalIds.has(a.signal) || a.lastBar === current.time) continue; /* at most one notification per candle, and never the same candle twice */
            entries.push(fireAlert(a, Number(current.close), now, { lastBar: current.time }));
        }
    }
    commitAlertEntries(entries);
}
/* Candles that CLOSED while the connection was down are never streamed: after a (re)load of the history, look at the last few closed
   candles that opened after the alert was made and notify once per alert for the newest signal missed there. Candles that opened before this page started are never looked at: only a gap inside this run is caught up. */
function catchUpIndicatorAlerts(symbol, interval, candles) {
    if (!alertEngineRuns() || !indicatorEngineReady()) return;
    const relevant = indicatorAlertsFor(symbol, interval);
    if (!relevant.length) return;
    const now = alertNow(), nowBar = alertBarIndex(interval, now), entries = [];
    const lastIsClosed = alertBarIndex(interval, candles[candles.length - 1].time * MS_PER_SECOND) < nowBar;
    const lastClosed = candles.length - (lastIsClosed ? 1 : 2);
    for (const { config, members } of groupIndicatorAlerts(relevant)) {
        const waiting = new Set(members);
        for (let end = lastClosed; end >= Math.max(1, lastClosed - INDICATOR_CATCH_UP_CANDLES + 1) && waiting.size; end -= 1) {
            const closed = candles[end], closedBar = alertBarIndex(interval, closed.time * MS_PER_SECOND);
            const signalIds = new Set(features.indicators.alertSignalsFor(candles.slice(0, end + 1), [config]).map(x => x.signal));
            for (const a of [...waiting]) {
                if (closed.time <= (a.lastBar || 0) || closedBar <= alertBarIndex(interval, a.created) || happenedBeforeAlertSession(closed.time * MS_PER_SECOND)) { waiting.delete(a); continue; }
                if (!signalIds.has(a.signal)) continue;
                waiting.delete(a);
                entries.push(fireAlert(a, Number(closed.close), now, { lastBar: closed.time }));
            }
        }
    }
    commitAlertEntries(entries);
}


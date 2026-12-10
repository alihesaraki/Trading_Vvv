import { LEGACY_LEVEL_CONDITION, MS_PER_SECOND, evaluateDrawingTick, evaluateRollingMove, evaluatePriceTick, alertCandleWindowElapsed, isUsablePrice, candleProvesCrossing } from './alert-conditions.js';
import { isDrawingAlert, isIndicatorAlert, ALERT_EVERY_COOLDOWN_MS, ALERT_KEY, ALERT_LOG_KEY, readStoredAlertLog, DRAWINGS_KEY_PREFIX, isPriceAlert } from './alert-storage.js';
import { findAlertDrawing, storedDrawingIds, reconcileAllDrawingAlerts, resetIndicatorAlertData, drawingsCache, reconcileDrawingAlerts, primeIndicatorAlert, checkSymbolIndicatorAlerts } from './alert-indicator.js';
import { livePrice } from './alert-normalize.js';
import { alertNow, alertEngineRuns, happenedBeforeAlertSession, ALERT_SESSION_STARTED_AT, alertListeners, loadRollingMoves, saveRollingMoves, ROLLING_SAVE_MS, indexedAlerts, pendingAlerts, loadAlertState, reloadAlertsFromStorage, ALERT_SWEEP_MS, activeAlerts, markAlertStorageSeen, emitAlertsChanged, alertSymbols, indicatorAlertStreams } from './alert-state.js';
import { commitAlertEntries, stopAlert, fireAlert } from './alert-log.js';
import { state } from '../core/state.js';
import { alertLeaderListeners, alertIsLeader, startAlertLeaderElection } from './alert-leader.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
import { visitListener, visitInterval } from '../core/page-lifetime.js';
import { PANE, log } from '../core/bootstrap.js';
import { missingMarketSymbol } from '../data/ticker-data.js';
import { EXCHANGE } from '../core/exchange.js';
import { getJ } from '../core/http.js';
/* ---------- Price and drawing alerts ---------- */
function priceAlertSpec(a) { return { condition: a.condition || LEGACY_LEVEL_CONDITION, price: a.price, base: a.base, amount: a.amount, dir: a.dir }; }
/* -> { state, crossed } for one tick of a price alert, or for a drawing alert (read fresh from the drawing's storage); null when it cannot be judged */
const drawingGeometry = new WeakMap();
function evaluateAlertTick(a, price, now) {
    if (isDrawingAlert(a)) {
        const drawing = findAlertDrawing(a);
        if (!drawing) return null;
        const signature = JSON.stringify(drawing.points);
        const previousGeometry = drawingGeometry.get(a);
        drawingGeometry.set(a, signature);
        if (previousGeometry !== undefined && signature !== previousGeometry) return { state: false, crossed: false };
        const previous = { price: Number.isFinite(a.lastPrice) ? a.lastPrice : price, time: Number.isFinite(a.lastTime) ? a.lastTime : now / MS_PER_SECOND };
        return evaluateDrawingTick(drawing, a.condition, previous, { price, time: now / MS_PER_SECOND });
    }
    if (a.moveInterval) return evaluateRollingMove(a, price, now);
    const previous = Number.isFinite(a.lastPrice) ? a.lastPrice : livePrice(a.s);
    return evaluatePriceTick(priceAlertSpec(a), Number.isFinite(previous) ? previous : price, price);
}
/* May a tick whose result is `{ state, crossed }` notify? 'every' needs a fresh crossing; 'once' (also the default) needs the condition to hold. */
const triggerAllows = (a, { state, crossed }) => (a.trigger === 'every' ? crossed : state);
/* Expires the pending alerts whose candle window has ended (paused ones too: a window is a fact of the clock, not of the pause) */
export function sweepElapsedAlertWindows(now = alertNow()) {
    if (!alertEngineRuns()) return;
    commitAlertEntries(state.alerts.filter(a => !a.fired && alertCandleWindowElapsed(a, now)).map(a => stopAlert(a, 'expired', now)));
}
/* Same sweep for start-up and a change of leader: those windows ended while the app was not running, so they are closed without a log line */
function sweepElapsedAlertWindowsQuietly(now = alertNow()) {
    if (!alertEngineRuns()) return;
    commitAlertEntries(state.alerts.filter(a => !a.fired && alertCandleWindowElapsed(a, now)).map(a => stopAlert(a, 'expired', now)), { writeLog: false });
}
/* Called for every live price of every symbol the page receives. Cheap: only the alerts of that symbol are looked at. */
export function checkAlerts(symbol, price) {
    if (!alertEngineRuns() || !Number.isFinite(price) || !(price > 0)) return;
    const candidates = indexedAlerts(symbol);
    if (!candidates.length) return;
    const now = alertNow(), entries = [];
    for (const a of candidates) {
        if (isIndicatorAlert(a) || a.fired || a.paused) continue;
        if (alertCandleWindowElapsed(a, now)) { entries.push(stopAlert(a, 'expired', now)); continue; } /* this tick belongs to a later candle than the window */
        const result = evaluateAlertTick(a, price, now);
        if (result === null) { /* a drawing alert whose drawing cannot be found: stop it only when storage shows the drawing is really gone */
            const ids = storedDrawingIds(a.s);
            if (ids && !ids.has(a.drawingId)) entries.push(stopAlert(a, 'drawing_removed', now));
            continue;
        }
        a.lastPrice = price;
        if (isDrawingAlert(a)) a.lastTime = now / MS_PER_SECOND;
        if (triggerAllows(a, result) && (a.trigger !== 'every' || !a.lastTriggered || now - a.lastTriggered >= (a.cooldownMs ?? ALERT_EVERY_COOLDOWN_MS))) entries.push(fireAlert(a, price, now));
    }
    commitAlertEntries(entries);
}

/* ---------- Start-up and cross-tab events ---------- */
function stopMissedTimeAlerts() {
    if (!alertEngineRuns()) return;
    const now = alertNow(), entries = [];
    for (const a of pendingAlerts()) {
        if (!isDrawingAlert(a) || a.drawingType !== 'vline') continue;
        const time = findAlertDrawing(a)?.points?.[0]?.time;
        if (Number.isFinite(time) && time <= now / MS_PER_SECOND) entries.push(stopAlert(a, 'missed', now));
        else a.lastTime = now / MS_PER_SECOND;
    }
    commitAlertEntries(entries, { writeLog: false }); /* a line that passed while the app was closed is ended quietly: nothing to report */
}
loadAlertState();
stopMissedTimeAlerts();
sweepElapsedAlertWindowsQuietly(); /* a window that ended while the page was closed is over on the first look, not when the next tick happens */
alertLeaderListeners.push(isLeader => {
    if (isLeader) { reloadAlertsFromStorage(); loadRollingMoves(); stopMissedTimeAlerts(); sweepElapsedAlertWindowsQuietly(); reconcileAllDrawingAlerts(); resetIndicatorAlertData(); void recoverPriceCrossings(); }
    else { saveRollingMoves(); ++priceRecoveryGeneration; } /* the next leader starts from what this one saved; losing leadership also cancels a recovery that is still paging */
    appEvents.emit(APP_EVENTS.STREAMS_CHANGED);
});
if (!PANE) visitInterval(sweepElapsedAlertWindows, ALERT_SWEEP_MS);
/* Rolling Move histories are saved by the leader only (see alert-state.js); an alert edit saves at once so a reload cannot bring a discarded history back. */
const saveRollingMovesIfLeader = () => { if (alertEngineRuns()) saveRollingMoves(); };
if (!PANE) visitInterval(saveRollingMovesIfLeader, ROLLING_SAVE_MS);
alertListeners.push(saveRollingMovesIfLeader);
visitListener(window, 'pagehide', saveRollingMovesIfLeader);
visitListener(window, 'visibilitychange', () => { if (document.visibilityState === 'hidden') saveRollingMovesIfLeader(); });
visitListener(window, 'tv-drawings-saved', e => { const symbol = e.detail && e.detail.symbol; if (typeof symbol !== 'string') return; drawingsCache.delete(symbol); reconcileDrawingAlerts([symbol]); });
/* Alerts changed in another tab or in the main page (multi-chart panes): reload them */
visitListener(window, 'storage', e => {
    if (e.key === null || e.key === ALERT_KEY) {
        reloadAlertsFromStorage();
        if (alertEngineRuns()) activeAlerts().filter(isIndicatorAlert).forEach(a => primeIndicatorAlert(a.s, a.interval));
        appEvents.emit(APP_EVENTS.STREAMS_CHANGED);
        return;
    }
    if (e.key === ALERT_LOG_KEY) { state.alertLog = readStoredAlertLog(); markAlertStorageSeen(); emitAlertsChanged(); return; }
    if (typeof e.key === 'string' && e.key.startsWith(DRAWINGS_KEY_PREFIX)) { const symbol = e.key.slice(DRAWINGS_KEY_PREFIX.length); drawingsCache.delete(symbol); reconcileDrawingAlerts([symbol]); }
});
/* ---------- Market-data wiring (see core/events.js): the stream layer publishes, the alert engine listens ---------- */
appEvents.on(APP_EVENTS.PRICE, ({ symbol, price }) => checkAlerts(symbol, price));
const usesCrossingCandle = a => isPriceAlert(a) && !a.moveInterval;
const candleLevelIndices = new WeakMap();
function candleCandidates(symbol, low, high) {
    const list = indexedAlerts(symbol);
    let idx = candleLevelIndices.get(list);
    if (!idx) {
        const levels = [], other = [];
        for (const a of list) if (isPriceAlert(a) && !a.fired && !a.paused) {
            (a.condition === 'crossing' ? levels : other).push(a);
        }
        levels.sort((a,b) => a.price - b.price); idx = { levels,other }; candleLevelIndices.set(list,idx);
    }
    let lo = 0, hi = idx.levels.length;
    while (lo < hi) { const mid = Math.floor((lo+hi)/2); if (idx.levels[mid].price < low) lo = mid+1; else hi = mid; }
    const found = idx.other.slice();
    while (lo < idx.levels.length && idx.levels[lo].price <= high) found.push(idx.levels[lo++]);
    return found;
}
function checkCrossingCandle(symbol, k) {
    if (!alertEngineRuns() || !k || k.x !== true || !Number.isSafeInteger(k.t) || k.T !== k.t + 59999) return;
    const entries = [];
    for (const a of candleCandidates(symbol, Number(k.l), Number(k.h))) {
        if (!usesCrossingCandle(a) || a.fired || a.paused || k.t < Math.max(a.created, a.crossingSince || 0) || happenedBeforeAlertSession(k.t) || alertCandleWindowElapsed(a, k.T)) continue;
        if (a.lastTriggered >= k.t || (a.trigger === 'every' && k.T - (a.lastTriggered || 0) < (a.cooldownMs ?? ALERT_EVERY_COOLDOWN_MS))) continue;
        const [o,h,l,c] = [k.o,k.h,k.l,k.c].map(Number);
        if (![o,h,l,c].every(isUsablePrice) || l > Math.min(o,c) || h < Math.max(o,c)) continue;
        const spec = priceAlertSpec(a);
        // Only use ordered observations: neither extreme is known to precede the other.
        const hit = [[o,o],[o,h],[o,l],[h,c],[l,c]].find(([p,q]) => triggerAllows(a,evaluatePriceTick(spec,p,q)));
        /* The OHLC proof is only valid for a level crossing. A reference-price (percentage) alert also stores `price`, but a candle that merely
           straddles that reference proves nothing about the required move, and `hit` is undefined there. */
        const isLevelCrossing = spec.condition === 'crossing';
        if (!hit && !(isLevelCrossing && candleProvesCrossing(a.price,o,h,l,c))) continue;
        entries.push(fireAlert(a, isLevelCrossing ? a.price : hit[1], k.T));
    }
    commitAlertEntries(entries);
}
appEvents.on(APP_EVENTS.KLINE, ({ symbol, interval, kline }) => {
    if (interval === '1m') checkCrossingCandle(symbol, kline);
    checkSymbolIndicatorAlerts(symbol, interval, kline);
});
/* Price alerts must keep working in a background tab: their symbols get the slow 2s miniTicker, always on, even when idle.
   The selected coin is already driven by aggTrade, except while idle (then nothing else is subscribed for it). */
appEvents.on(APP_EVENTS.STREAM_REQUEST, ({ idle }) => {
    if (PANE || !alertIsLeader()) return []; /* only the leader tab evaluates alerts (alert-leader.js); panes never do */
    return alertSymbols().filter(symbol => !missingMarketSymbol(symbol) && (idle || window.mcInactive || symbol !== state.sym)).map(symbol => EXCHANGE.stream.miniTicker(symbol))
        .concat([...new Set(activeAlerts().filter(usesCrossingCandle).map(a => a.s))].filter(symbol => !missingMarketSymbol(symbol)).map(symbol => EXCHANGE.stream.kline(symbol, '1m')))
        .concat(indicatorAlertStreams().filter(key => !missingMarketSymbol(key.split('|')[0])).map(key => { const [symbol, interval] = key.split('|'); return EXCHANGE.stream.kline(symbol, interval); }));
});
/* indicator alert candles may have a hole after a drop: reload them (first connect: just load them) */
const PRICE_PAGE_MINUTES = 499;
const PRICE_HISTORY_MINUTES = 7 * 24 * 60;
let priceRecoveryGeneration = 0;
async function recoverPriceCrossings(fetchRows = getJ) {
    const generation = ++priceRecoveryGeneration;
    if (!alertEngineRuns()) return;
    const end = Math.floor(alertNow() / 60000) * 60000;
    const starts = new Map();
    for (const a of activeAlerts().filter(usesCrossingCandle)) {
        if (missingMarketSymbol(a.s)) continue;
        const start = Math.max(end - PRICE_HISTORY_MINUTES * 60000, Math.ceil(Math.max(a.created, a.crossingSince || 0, ALERT_SESSION_STARTED_AT) / 60000) * 60000); /* only the gap of a dropped connection inside this run, never the time the app was closed */
        if (start < end) starts.set(a.s, Math.min(start, starts.get(a.s) ?? end));
    }
    for (const [symbol, startTime] of starts) {
        if (!alertEngineRuns() || generation !== priceRecoveryGeneration) return;
        try {
            for (let from = startTime; from < end; from += PRICE_PAGE_MINUTES * 60000) {
                if (!indexedAlerts(symbol).some(a => !a.fired && !a.paused && usesCrossingCandle(a))) break;
                const until = Math.min(end, from + PRICE_PAGE_MINUTES * 60000);
                const rows = await fetchRows(EXCHANGE.klinesUrl({ symbol, interval: '1m', startTime: from, endTime: until - 1, limit: PRICE_PAGE_MINUTES }));
                if (!alertEngineRuns() || generation !== priceRecoveryGeneration) return;
                if (!Array.isArray(rows)) break;
                for (const r of rows) {
                    if (!Array.isArray(r) || r[0] < from || r[0] % 60000 !== 0 || r[6] >= until) continue;
                    checkCrossingCandle(symbol, { t:r[0], T:r[6], o:r[1], h:r[2], l:r[3], c:r[4], x:true });
                }
            }
        } catch (err) { log.warn('price-alert-recovery', err); }
    }
}
appEvents.on(APP_EVENTS.STREAM_OPEN, ({ reconnected }) => {
    if (PANE) return;
    void recoverPriceCrossings();
    if (reconnected) resetIndicatorAlertData(); /* reload a complete history (and catch up closed candles) after a drop */
    else activeAlerts().filter(a => a.kind === 'indicator').forEach(a => primeIndicatorAlert(a.s, a.interval));
});
startAlertLeaderElection();

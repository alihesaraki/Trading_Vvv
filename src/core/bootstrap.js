/* =====================================================================
   Binance Futures chart - main app
   (chart, watchlist, live data via WebSocket, candle auto-update)
   ===================================================================== */
import { handleFailure } from './error-handler.js';
/* Foundation layer, loaded first: constants, tiny helpers ($, clamp), the safe `store`, the `KEYS` registry and `log`.
   It depends on nothing, so every other file can use it at load time without worrying about order.
   API = Binance USD-M Futures REST host. WSU_MARKET / WSU = the two combined-stream WebSocket endpoints (data/websocket.js tries
   the /market tier first and keeps the legacy /stream URL as fallback). LIM = default candle count per history request
   (data/history.js raises it when indicators need a longer warm-up, capped at 1500).
*/
const API = 'https://fapi.binance.com', WSU = 'wss://fstream.binance.com/stream', WSU_MARKET = 'wss://fstream.binance.com/market/stream', LIM = 250;
/* Watchlist row height in px. The virtual list (watchlist/sections.js) positions rows as index * ROW, so it must be a plain number.
   Phones and touch screens get taller rows (finger-sized targets); the listener re-measures when the device class changes
   (rotation, split view). buildView() / sched() are watchlist globals, called late-bound.
*/
const watchRowMedia = globalThis.matchMedia?.('(max-width: 743px), (pointer: coarse) and (max-height: 500px)');
let ROW = watchRowMedia?.matches ? 52 : 36;
watchRowMedia?.addEventListener('change', e => { ROW = e.matches ? 52 : 36; dispatchEvent(new Event('watch-row-resize')); });
/* Timeframe label -> Binance interval, and interval length in ms (1M is approximate, only used as a fallback) */
const TFS = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1D': '1d', '1W': '1w', '1M': '1M' };
const TFMS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '1h': 36e5, '4h': 144e5, '1d': 864e5, '1w': 6048e5, '1M': 26784e5 };
const $ = id => document.getElementById(id);
/* Multi-chart: every chart added next to the main one is this same app running inside an iframe (index.html?pane=N, N = 1..3).
   A pane has no watchlist / top bar of its own: it gets its coin list from the main page and is driven by it (see ui/pane-mode.js). */
const PANE = +((/[?&]pane=([1-3])(?:&|$)/.exec(location.search) || [])[1] || 0);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
/* Diagnostics: silent by default; run localStorage.setItem('debug','1') and reload to print swallowed errors.
   Used where a failure is expected and harmless (offline, blocked storage, cross-origin frame) but should stay findable. */
const log = { warn(scope, err) {
    try {
        const record = handleFailure(err, 'SYS_HANDLED', {scope});
        if (record && localStorage.getItem('debug') === '1') console.warn('[chart]', record);
    } catch (_) { /* diagnostics must never break the caller; storage may be blocked */ }
} };
/* localStorage wrapper that never throws. set() returns false when the write failed (quota, blocked storage) so callers can react. */
const store = { get(k, d) {
        try {
            /* Alerts live in the IndexedDB-backed store when assets/js/alert-database.js installed it; plain localStorage is the fallback. */
            if (k === 'alerts' && window.browserAlertRecords) return window.browserAlertRecords.get();
            const v = JSON.parse(localStorage.getItem((window.tradingScope || '') + k));
            /* missing or unparsable entry -> the caller's default: a corrupted value must never break startup */
            return v == null ? d : v;
        }
        catch (err) {
            log.warn('storage-read', err);
            return d;
        }
    }, set(k, v) {
        try {
            if (k === 'alerts' && window.browserAlertRecords) return window.browserAlertRecords.set(v);
            localStorage.setItem((window.tradingScope || '') + k, JSON.stringify(v));
        }
        catch (err) { log.warn('storage-write', err); return false; }
        /* drawings are saved through here: tell the alert engine at once (storage events only reach OTHER tabs) */
        if (typeof k === 'string' && k.startsWith('dr:v1:')) { try { dispatchEvent(new CustomEvent('tv-drawings-saved', { detail: { symbol: k.slice(6) } })); } catch (err) { log.warn('drawings-saved', err); } }
        return true;
    } };
/* Every localStorage key the app owns, in one place (value = the stored key; the VALUES are user data on disk, so never rename one
   without a migration). A key written through `store.get/set` must come from here (tests/integration/storage-keys.test.mjs enforces it).
   Keys that other windows react to through the `storage` event are marked (sync). The inline loader in index.html reads
   chartSelectedSymbol / chartSelectedTimeframe before this file exists, so those two literals are duplicated there on purpose. */
const KEYS = Object.freeze({
    /* selection and layout */
    chartSelectedSymbol: 'chartSelectedSymbol', /* '.p<N>' is appended for pane N (core/state.js, multichart/multichart.js) */
    chartSelectedTimeframe: 'chartSelectedTimeframe', /* (sync) the main page writes, panes follow */
    mcLayout: 'mcLayout', /* multi-chart layout and active chart */
    /* chart appearance */
    chartType: 'chartType', /* (sync) */
    lineCfg: 'lineCfg', cc: 'cc', cco: 'cco', cs: 'cs', stTab: 'stTab', /* candle colours / chart-type settings window */
    bg: 'bg', hdr: 'hdr', /* canvas background, header options */
    priceScaleMode: 'tview-price-scale-mode',
    tz: 'tz', /* (sync) chart time zone */
    /* watchlist */
    flags: 'flags', ord: 'ord', secs: 'secs', secOf: 'secOf',
    cw2: 'cw2', sw2: 'sw2', sh: 'sh', watchlistHidden: 'watchlistHidden',
    dopen: 'dopen', /* cached daily opens */
    mobileTools: 'mobileTools', rpSpeed: 'rpSpeed',
    /* indicators */
    inds: 'inds', /* (sync) the indicator list */
    indsV: 'indsV', isTab: 'isTab', lgc: 'lgc', rsiPaneHeight: 'rsiPaneHeight',
    indicatorDefaultPrefix: 'indDef:', /* + indicator type */
    /* alerts (the schema/backup keys are owned by alerts/alert-storage.js) */
    alerts: 'alerts', alertLog: 'alertLog', alertSchema: 'alertSchema', alertsBackup: 'alertsBackup', alertsRejected: 'alertsRejected',
    alertLeader: 'alertLeader', /* (sync) leader-tab lease */
    alertRolling: 'alertRolling', /* saved Rolling Move histories (written by the leader tab, read by the next one) */
    alertGroupBySymbol: 'alertGroupBySymbol', alertPanelPos: 'alertPanelPos',
    /* drawings */
    drawingsPrefix: 'dr:v1:', /* + symbol; (sync) the other chart showing the same coin reloads */
    drawingDefPrefix: 'dr:def:', /* + tool type: remembered style of each drawing tool */
    /* market data caches */
    tickerPreview: 'tickerPreview.v1',
    mcaps: 'mcaps', /* market caps, 6h TTL */
});

/* The drawings bundle loads after the app and publishes window.DR / window.DRX, then fires 'tvdr:ready'.
   whenDrawingsReady(fn) runs fn once, now if the layer is already there, otherwise on that event (replaces interval polling). */
const drawingsUp = () => !!(window.DR && window.DRX);
function whenDrawingsReady(fn) {
    if (drawingsUp()) { fn(); return; }
    const on = () => { if (!drawingsUp()) return; removeEventListener('tvdr:ready', on); fn(); };
    addEventListener('tvdr:ready', on);
}
export { API, WSU, WSU_MARKET, ROW, LIM, TFS, TFMS, $, PANE, clamp, log, store, KEYS, whenDrawingsReady };

import { TFS, KEYS, PANE, store } from './bootstrap.js';
import { appState } from './app-state.js';
/* ---------- State ---------- */
const SAVED_SYMBOL_KEY = KEYS.chartSelectedSymbol + (PANE ? '.p' + PANE : ''); /* each pane remembers its own coin */
const SAVED_TIMEFRAME_KEY = KEYS.chartSelectedTimeframe;
const validTimeframes = new Set(Object.values(TFS));
/* Restore the last session. Stored values are untrusted user data, so they are validated first: a bad symbol falls back to BTCUSDT and
   an unknown timeframe to 1d. Panes (PANE 1..3) default to different coins so a fresh multi-chart layout shows four distinct charts.
*/
const savedSymbol = store.get(SAVED_SYMBOL_KEY, ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'][PANE]);
const savedTimeframe = store.get(SAVED_TIMEFRAME_KEY, '1d');
/* The single mutable state object (imported by the features that own its updates). Groups, in order:
   selection (sym, tf) | watchlist (all, map, view, sort, rows, drag, column widths) | live candles (data, loading flags, countdown, ws*) |
   alerts (alert*) | chart look (cUp/cDn colours, opacity, chartType). Persisted fields start from `store.get(...)`.
*/
const state = {
    sym: typeof savedSymbol === 'string' && /^[^_\s]{2,30}USDT$/.test(savedSymbol) ? savedSymbol : 'BTCUSDT', tf: validTimeframes.has(savedTimeframe) ? savedTimeframe : '1d',
    all: [], map: {}, view: [], sortKey: 's', sortDir: -1, query: '',
    resettingViewport: false, data: [], noMore: false, loadingOld: false, lastClose: null, lastUp: true, closeAt: 0, skew: 0, skewOk: false, cdCol: '',
    pend: null, curKey: '', ctl: null, cuBusy: false, cuT: 0, cUp: '', cDn: '', tok: 0, loadTry: 0, wsSock: null, wsLastMsg: 0, wsIdle: false, wsIdleT: 0, tickerLastRef: 0, dailyDayMs: 0, dailyOpens: {}, alerts: [], alertLog: [], alertIndex: null, alertSymbolCache: null, alertStreamCache: null, alertSearch: '', alertSort: 'created-desc', alertTab: 'alerts', alertMenuOpen: '', alertSearchOpen: false, alertStatusFilter: 'all', alertGroupBySymbol: store.get(KEYS.alertGroupBySymbol, false) === true, secs: store.get(KEYS.secs, []), ord: store.get(KEYS.ord, []), cUpOpacity: 1, cDnOpacity: 1, chartType: 'candles', haArr: [], chartAlts: [], /* watchlist (shared by core/sections/drag-drop/columns/panel): */ flags: store.get(KEYS.flags, {}), flt: '', secOf: store.get(KEYS.secOf, {}), rows: [], fullRows: [], vis: [], lastKey: '', dg: null, dragS: '', noClick: 0, cw: store.get(KEYS.cw2, null), sw: store.get(KEYS.sw2, 0), /* 0 = default: a quarter of the window */
};
store.set(SAVED_SYMBOL_KEY, state.sym);
appState.set('sym', state.sym);
/* Every symbol change goes through setSym() so subscribers are told. */
const setSym = s => { state.sym = s; appState.set('sym', s); };
if (!PANE)
    store.set(SAVED_TIMEFRAME_KEY, state.tf); /* the timeframe belongs to the main page; panes only follow it */
/* pend: live candle that arrived before history finished loading; curKey: sym|tf of the data on screen;
   ctl: AbortController of in-flight chart requests; cuBusy/cuT: catch-up lock and last run time */
const DEFAULT_CANDLE_COLORS = ['#089981', '#F23645']; /* current TradingView default up / down colours */
let savedCandleColors = store.get(KEYS.cc, DEFAULT_CANDLE_COLORS);
// Migrate the former built-in default, but preserve any custom colors saved by the user.
const isOldDefault = c => Array.isArray(c) && ((c[0]?.toLowerCase() === '#0f9d7a' && c[1]?.toLowerCase() === '#f7e21f') || (c[0]?.toLowerCase() === '#26a69a' && c[1]?.toLowerCase() === '#ef5350'));
if (isOldDefault(savedCandleColors)) {
  savedCandleColors = DEFAULT_CANDLE_COLORS;
  store.set(KEYS.cc, savedCandleColors);
}
[state.cUp, state.cDn] = Array.isArray(savedCandleColors) && savedCandleColors.length >= 2 ? savedCandleColors : DEFAULT_CANDLE_COLORS;


export { state, setSym, SAVED_SYMBOL_KEY, SAVED_TIMEFRAME_KEY, validTimeframes, DEFAULT_CANDLE_COLORS, isOldDefault };

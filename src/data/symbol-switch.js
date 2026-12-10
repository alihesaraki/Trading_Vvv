import { features } from '../core/features.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
import { loadChart } from './history.js';
import { syncWS } from './websocket.js';
import { header } from '../chart/header.js';
import { stash } from '../chart/cache.js';
import { state } from '../core/state.js';
import { $ } from '../core/bootstrap.js';
import { setBars } from '../chart/chart-type.js';
import { fut } from '../chart/chart.js';
/* ---------- Symbol / timeframe switch ----------
   The toolbar only announces TIMEFRAME_CHANGED; the data layer resets what is tied to the old key and loads the new one. */
appEvents.on(APP_EVENTS.TIMEFRAME_CHANGED, () => {
    resetState();
    loadChart();
    syncWS();
    header();
});
/* Clear everything tied to the current symbol/timeframe (current data goes to the cache first) */
export function resetState() {
    features.replay && features.replay.beforeSwitch(); /* un-hide replayed candles so the cache keeps the full list */
    /* keep the candles in the in-memory cache (chart/cache.js) so switching back is instant */
    stash();
    /* invalidates every in-flight request of the old symbol / timeframe (see the `tok` guard in history.js) */
    state.tok++;
    state.loadTry = 0; /* new symbol / timeframe: start the retry back-off from the beginning */
    $('ld').textContent = 'Loading history…';
    state.ctl && state.ctl.abort();
    setBars([]);
    fut.setData([]);
    state.data = [];
    state.noMore = false;
    state.loadingOld = false;
    state.lastClose = null;
    state.closeAt = 0;
    state.pend = null;
    state.curKey = '';
    features.indicators && features.indicators.clear();
}

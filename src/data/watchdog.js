import { visitListener, visitInterval } from '../core/page-lifetime.js';
import { PANE } from '../core/bootstrap.js';
import { checkDay } from './daily-open.js';
import { state } from '../core/state.js';
import { wsReset, syncWS } from './websocket.js';
import { hasPendingRecovery, catchUp, markRecoveryStart } from './history-sync.js';
import { refresh } from './ticker-data.js';
/* ---------- Watchdog: dead socket, missed candle close, tab/network coming back ----------
   1 Hz heartbeat. checkDay() rolls the UTC day. Two failures are detected here: (1) a socket that is "open" but silent for 12s (Binance streams
   constantly, so silence means dead) -> wsReset(); (2) the candle should already have closed (exchange clock = local clock + skew) but no new one
   arrived -> catchUp() fetches it. */
visitInterval(() => {
    checkDay();
    if (document.hidden)
        return;
    const t = Date.now();
    if (!state.wsIdle && !window.mcInactive && state.chartFeedAt && t - state.chartFeedAt > 12000) {
        const notice=document.getElementById('feedStale');
        if (notice?.hidden) notice.hidden=false;
    }
    if (state.wsSock && state.wsSock.readyState === 1 && t - state.wsLastMsg > 12000)
        wsReset(); /* silently dead socket -> reconnect right away */
    if ((hasPendingRecovery() && !state.wsIdle && state.wsSock?.readyState === 1) || (state.skewOk && state.closeAt && t + state.skew > state.closeAt + 1500))
        catchUp(); /* candle closed but the next one never arrived -> fetch it */
}, 1000);
/* Background-tab policy (saves data and CPU): watchlist row streams stop at once, every stream stops after 30s hidden (wsIdle).
   On return: reconnect if the socket went stale meanwhile, refresh the coin list and catch up the candles that were missed.
*/
visitListener(document, 'visibilitychange', () => {
    clearTimeout(state.wsIdleT);
    if (document.hidden) {
        syncWS(); /* drops the row streams right away */
        state.wsIdleT = setTimeout(() => { markRecoveryStart(); state.wsIdle = true; syncWS(); }, 30000); /* ...and every stream after 30s in the background */
        return;
    }
    const wasIdle = state.wsIdle;
    state.wsIdle = false;
    if (!wasIdle && state.wsSock && state.wsSock.readyState === 1 && Date.now() - state.wsLastMsg > 5000)
        wsReset();
    refresh();
    syncWS();
    catchUp(true);
});
/* the network came back: reload the list and fill the candle gap */
visitListener(window, 'online', () => { refresh(false, true); catchUp(true); });
/* Full 24h list: every 60s only while the socket is down; with live streams running the visible rows already update
   themselves, so a refresh every 10 minutes (volume ranking, new listings) is enough. */
if (!PANE) visitInterval(() => {
    if (document.hidden)
        return;
    const live = state.wsSock && state.wsSock.readyState === 1 && Date.now() - state.wsLastMsg < 12000;
    if (Date.now() - state.tickerLastRef >= (live ? 600000 : 60000))
        refresh(false, true);
}, 15000);

import { features } from '../core/features.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
import { state } from '../core/state.js';
import { TFMS } from '../core/bootstrap.js';
import { applyBar } from './candle-updates.js';
/* ---------- Instant candle rollover ----------
   Binance only creates a new candle on its first trade, which can take many seconds on quiet coins.
   At the close time we immediately draw the new (flat) candle locally; the real one replaces it when it arrives. */
appEvents.on(APP_EVENTS.CANDLE_ROLLOVER_DUE, () => rollover());
export function rollover() {
    const l = state.data[state.data.length - 1];
    if (l.time * 1000 >= state.closeAt)
        return; /* new candle already exists */
    const b = { time: state.closeAt / 1000, open: l.close, high: l.close, low: l.close, close: l.close, v: 0 }, d = new Date(state.closeAt);
    /* b.T = the candle's close time (ms). Months have no fixed length, so a monthly candle ends at the last millisecond of its month; others add one interval. */
    b.T = state.tf === '1M' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - 1 : state.closeAt + TFMS[state.tf] - 1;
    applyBar(b);
    state.lastClose = b.close;
    state.lastUp = true;
    state.closeAt = b.T + 1;
    features.indicators && features.indicators.tick();
}

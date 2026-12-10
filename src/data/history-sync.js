import { features } from '../core/features.js';
import { state } from '../core/state.js';
import { TFMS, log } from '../core/bootstrap.js';
import { resetState } from './symbol-switch.js';
import { loadChart } from './history.js';
import { getJ } from '../core/http.js';
import { EXCHANGE } from '../core/exchange.js';
import { candle, syncFut } from '../chart/chart.js';
import { validatePriceScaleForData } from '../chart/price-scale.js';
import { setBars } from '../chart/chart-type.js';
/* Keep the recovery cursor until a successful merge: a live candle may arrive while offline history is in flight. */
let recoveryCursor = null;
export function hasPendingRecovery() { return recoveryCursor?.token === state.tok; }
export function markRecoveryStart() {
    if (state.data.length && recoveryCursor?.token !== state.tok)
        recoveryCursor = { token: state.tok, time: state.data[state.data.length - 1].time };
}
/* Fills the gap left by a dropped socket, a hidden tab or a missed candle close: downloads klines from the recovery cursor and merges them by open time.
   Guards: one run per load token (cuBusy), at most one run per 4s unless forced, never during bar replay. A gap longer than ~900 candles is cheaper to
   solve with a full reload than with a merge.
*/
export async function catchUp(force) {
    if (state.cuBusy === state.tok || !state.data.length || (features.replay && features.replay.on())) return;
    const now = Date.now();
    if (!force && now - state.cuT < 4000) return;
    state.cuT = now;
    markRecoveryStart();
    const my = state.tok, start = recoveryCursor.time;
    if (now - start * 1000 > 900 * (TFMS[state.tf] || 6e4)) {
        resetState(); /* live updates are parked in pend during the fresh load */
        loadChart(false, true);
        return;
    }
    /* Snapshot of the candles we hold from the cursor on. When the reply arrives, a candle that differs from this snapshot was updated by the live stream
       in the meantime, and the (older) REST copy must not overwrite it.
    */
    const before = new Map();
    for (let i = state.data.length - 1; i >= 0 && state.data[i].time >= start; --i) before.set(state.data[i].time, state.data[i]);
    state.cuBusy = my;
    try {
        const k = await getJ(EXCHANGE.klinesUrl({ symbol: state.sym, interval: state.tf, startTime: start * 1000, limit: 1000 }), state.ctl && state.ctl.signal);
        if (my !== state.tok || !Array.isArray(k) || !k.length || (features.replay && features.replay.on())) return;
        const merged = new Map(state.data.map(b => [b.time, b]));
        for (const row of k) {
            const b = candle(row), live = merged.get(b.time);
            /* Bars are replaced, not mutated, on each live update. Keep any version received since this request began. */
            if (!live || live === before.get(b.time)) merged.set(b.time, b);
        }
        state.data = [...merged.values()].sort((a, b) => a.time - b.time);
        const tail = state.data[state.data.length - 1], row = k[k.length - 1];
        state.lastClose = tail.close;
        state.lastUp = tail.close >= tail.open;
        if (tail.time * 1000 === row[0]) state.closeAt = row[6] + 1;
        validatePriceScaleForData();
        setBars(state.data);
        syncFut();
        features.indicators && features.indicators.full();
        recoveryCursor = null;
    }
    catch (err) { log.warn('history-sync', err); }
    finally { if (state.cuBusy === my) state.cuBusy = false; }
}

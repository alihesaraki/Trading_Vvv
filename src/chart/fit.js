import { features } from '../core/features.js';
import { state } from '../core/state.js';
import { chart, candle } from './chart.js';
import { getJ } from '../core/http.js';
import { EXCHANGE } from '../core/exchange.js';
import { validatePriceScaleForData } from './price-scale.js';
import { setBars } from './chart-type.js';
import { log } from '../core/bootstrap.js';
/* ---------- Initial fit and fast Reset Chart viewport ---------- */
/* Fit now and once more next frame: the first pass can run before the pane has its final size.
   The generation check drops the second pass if the symbol/timeframe changed in between. */
export const fitSoon = () => {
    const generation = state.tok;
    applyResetViewport();
    requestAnimationFrame(() => { if (generation === state.tok) applyResetViewport(); });
};

const RESET_VISIBLE_BARS = 250;
const RESET_RIGHT_OFFSET = 16; // Leave 16 empty bar slots to the right after Reset Chart.
const RESET_SCALE_MARGIN = 0.10; // Keep a compact 10% breathing room above and below price action on reset.
/* Single in-flight history top-up; a second Reset click for the same chart reuses it instead of re-requesting */
let resetHistoryJob = null;

/* Synchronous part of Reset Chart: never touches the network. Returns false when there are no candles yet. */
function applyResetViewport() {
    const count = state.data.length;
    if (!count) return false;

    // Native autoscaling follows the currently visible logical range and respects the
    // active Normal/Logarithmic mode, including visible indicator series on this scale.
    // Margins are measured from the top of the RSI / DMI / volume panes, so candles never overlap them.
    if (features.indicators) features.indicators.setMainMargins(RESET_SCALE_MARGIN, RESET_SCALE_MARGIN);
    else chart.priceScale('right').applyOptions({ scaleMargins: { top: RESET_SCALE_MARGIN, bottom: RESET_SCALE_MARGIN } });
    chart.priceScale('right').applyOptions({ autoScale: true });
    const ts = chart.timeScale();
    // Indicators and whitespace can contribute other timestamps to the shared time axis.
    const first = Math.max(0, count - RESET_VISIBLE_BARS);
    const from = ts.timeToIndex(state.data[first].time) ?? first;
    const to = (ts.timeToIndex(state.data[count - 1].time) ?? count - 1) + RESET_RIGHT_OFFSET;
    state.resettingViewport = true; /* lets range-change listeners (older-history loader) ignore this programmatic move */
    try {
        chart.timeScale().setVisibleLogicalRange({ from, to });
    } finally {
        state.resettingViewport = false;
    }
    return true;
}

/* Reset Chart: show the last RESET_VISIBLE_BARS candles immediately; if fewer are loaded, fetch only the missing
   older candles and reapply. The token/key checks make a response for a previous symbol or timeframe harmless. */
export async function resetChartView() {
    const token = state.tok;
    const key = `${state.sym}|${state.tf}`;
    applyResetViewport(); // Never wait on network for the immediate viewport reset.

    if (state.data.length >= RESET_VISIBLE_BARS || state.noMore || !state.data.length) return;
    if (resetHistoryJob?.key === key && resetHistoryJob?.token === token) return; // Coalesce rapid clicks for the same chart generation.

    // Ask only for the deficit, ending immediately before the oldest loaded candle.
    const needed = RESET_VISIBLE_BARS - state.data.length;
    const oldestTime = state.data[0].time;
    const signal = state.ctl?.signal;
    const job = { key, token, promise: null };
    job.promise = (async () => {
        try {
            const rows = await getJ(
                EXCHANGE.klinesUrl({ symbol: state.sym, interval: state.tf, limit: needed, endTime: oldestTime * 1000 - 1 }),
                signal
            );
            // Do not let a late response mutate a newly selected symbol/timeframe.
            if (token !== state.tok || key !== `${state.sym}|${state.tf}` || !Array.isArray(rows)) return;
            const older = rows.map(candle).filter(b => Number.isFinite(b.time) && b.time < state.data[0].time);
            if (rows.length < needed) state.noMore = true;
            if (!older.length) {
                state.noMore = true;
                return;
            }
            state.data = older.concat(state.data);
            validatePriceScaleForData();
            setBars(state.data);
            features.indicators && features.indicators.full();
            // Reapply only after the missing bars are available; this still targets the newest bars.
            applyResetViewport();
        } catch (e) {
            // Keep the already-applied viewport; a later click can retry. Aborts are expected on symbol switch.
            if (e?.name !== 'AbortError') log.warn('reset-chart-history', e);
        } finally {
            if (resetHistoryJob === job) resetHistoryJob = null;
        }
    })();
    resetHistoryJob = job;
    await job.promise;
}

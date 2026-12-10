import { features } from '../core/features.js';
import { state } from '../core/state.js';
import { validatePriceScaleForData } from '../chart/price-scale.js';
import { updateBar } from '../chart/chart-type.js';
import { chart, syncFut } from '../chart/chart.js';
/* ---------- Apply one candle (new or still forming) to the chart ---------- */
export function applyBar(b) {
    if (features.replay && features.replay.intercept(b))
        return; /* bar replay running: real-time candles are parked */
    const n = state.data.length;
    if (!n)
        return;
    const l = state.data[n - 1].time;
    /* same open time = the forming candle changed: replace it in place (never push a duplicate) */
    if (b.time === l) {
        state.data[n - 1] = b;
        validatePriceScaleForData([b]);
        updateBar(b);
        return;
    }
    if (b.time < l)
        return; /* older candles are ignored */
    /* new candle: if the newest candle is on screen, scroll along with it (the future points would otherwise stop the auto-scroll) */
    const ts = chart.timeScale(), rg = ts.getVisibleLogicalRange(), follow = !!rg && rg.from <= n - 1 && rg.to >= n - 1;
    state.data.push(b);
    validatePriceScaleForData([b]);
    updateBar(b);
    syncFut();
    if (follow)
        ts.setVisibleLogicalRange({ from: rg.from + 1, to: rg.to + 1 });
}

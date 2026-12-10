import { KEYS, store, $ } from '../core/bootstrap.js';
import { state } from '../core/state.js';
import { chart } from './chart.js';
/* ---------- Linear / logarithmic price scale ----------
   Use Lightweight Charts' native price-scale mode so candles, crosshair coordinates,
   drawing anchors, hit-testing, and price-axis labels share the same transformation.
   Linear is the default; the selected mode is persisted independently of chart layout.
*/
const PRICE_SCALE_STORAGE_KEY = KEYS.priceScaleMode;
const PRICE_SCALE_API = LightweightCharts.PriceScaleMode || {};
const PRICE_SCALE_MODES = {
    linear: PRICE_SCALE_API.Normal ?? 0,
    log: PRICE_SCALE_API.Logarithmic
};
let priceScaleMode = store.get(PRICE_SCALE_STORAGE_KEY, 'linear') === 'log' ? 'log' : 'linear';
let scaleWarningTimer = 0;

function hasOnlyPositiveOhlc(bars) {
    return bars.every(b => [b.open, b.high, b.low, b.close].every(v => Number.isFinite(v) && v > 0));
}

function showPriceScaleWarning(message) {
    const el = $('scaleWarning');
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
    clearTimeout(scaleWarningTimer);
    scaleWarningTimer = setTimeout(() => { el.hidden = true; }, 5500);
}

/* Keep the Settings radio buttons in step when the mode changed without them (e.g. a rejected log switch) */
export function syncCanvasScale() {
    for (const mode of ['linear', 'log']) {
        const radio = $('scale-' + mode);
        if (radio) radio.checked = mode === priceScaleMode;
    }
}
export function getPriceScaleMode() { return priceScaleMode; }

/* Returns true when the mode is now active. Log is refused for data with non-positive prices (the library would
   break) or a library build without log support; in both cases linear stays and the user sees a short warning. */
export function setPriceScaleMode(nextMode, { persist = true, warn = true } = {}) {
    if (!(nextMode in PRICE_SCALE_MODES)) return false;
    if (nextMode === 'log' && state.data.length && !hasOnlyPositiveOhlc(state.data)) {
        if (warn) showPriceScaleWarning('Log scale requires positive OHLC prices. Linear scale remains active for this dataset.');
        return false;
    }
    const mode = PRICE_SCALE_MODES[nextMode];
    if (mode == null || !chart.priceScale('right')?.applyOptions) {
        if (warn) showPriceScaleWarning('This chart library version does not expose logarithmic price scaling.');
        return false;
    }
    priceScaleMode = nextMode;
    chart.priceScale('right').applyOptions({ mode });
    syncCanvasScale();
    if (persist) store.set(PRICE_SCALE_STORAGE_KEY, priceScaleMode);
    return true;
}

/* Called after every data load: new candles can invalidate an already-active log mode, so fall back to linear and persist it */
export function validatePriceScaleForData(bars = state.data) {
    if (priceScaleMode === 'log' && bars.length && !hasOnlyPositiveOhlc(bars)) {
        setPriceScaleMode('linear', { persist: true, warn: false });
        showPriceScaleWarning('Log scale off: invalid or non-positive prices.');
    }
}

// Restore saved preference. Data validation runs after each candle batch is loaded.
setPriceScaleMode(priceScaleMode, { persist: false, warn: false });

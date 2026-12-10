import { features } from '../core/features.js';
import { state } from '../core/state.js';
import { store, KEYS, log, $ } from '../core/bootstrap.js';
import { rgbaC } from './candle-colors.js';
import { chart, series } from './chart.js';
import { scheduleHeaderValues } from './header.js';
/* ---------- Chart type (TradingView "Chart type" menu) ----------
   The candlestick `series` always stays on the chart: drawings, the countdown, the price line, markers and every
   coordinate helper depend on it. Candle-like types (Candles, Hollow, Heikin Ashi, High-low) only change the data and the
   per-bar colours that are sent to it. Every other type (Bars, Line, Area, Baseline, Columns ...) hides the candles and draws
   an extra helper series (chartAlts) from the same data. All writes go through setBars() / updateBar(). */
export const CLEAR = 'rgba(0,0,0,0)';
import { candleIcon } from './candle-icon.js';
export const TYPE_ICONS = {
    bars: '<path d="M6 3v14M6 6H3.5M6 13h2.5M14 2v13M14 5h-2.5M14 11h2.5"/>',
    candles: candleIcon,
    hollow: '<path d="M6 2.5v3M6 14v3.5M14 4v2M14 15v2.5"/><rect x="4" y="5.5" width="4" height="8.5" rx=".6" fill="none"/><rect x="12" y="6" width="4" height="9" rx=".6" class="solid"/>',
    line: '<path d="m2.5 14 4.5-5 3.5 3.5 6.5-8" fill="none"/>',
    linemk: '<path d="m2.5 14 4.5-5 3.5 3.5 6.5-8" fill="none"/><circle cx="2.5" cy="14" r="1.4" class="solid"/><circle cx="7" cy="9" r="1.4" class="solid"/><circle cx="10.5" cy="12.5" r="1.4" class="solid"/><circle cx="17" cy="4.5" r="1.4" class="solid"/>',
    step: '<path d="M2.5 14h4V9h4v4h3V5h3.5" fill="none"/>',
    area: '<path d="m2.5 14 4.5-5 3.5 3.5 6.5-8V17h-14z" class="soft"/><path d="m2.5 14 4.5-5 3.5 3.5 6.5-8" fill="none"/>',
    hlcarea: '<path d="m2.5 8 4.5-3 3.5 3 6.5-4M2.5 15l4.5-3 3.5 3 6.5-4" fill="none"/><path d="m2.5 11.5 4.5-3.5 3.5 3.5 6.5-5" fill="none" stroke-dasharray="2 1.6"/>',
    baseline: '<path d="M2.5 10h15" stroke-dasharray="2 2" fill="none"/><path d="m2.5 14 4.5-5 3.5 4 6.5-8" fill="none"/>',
    columns: '<path d="M4.5 17V9M8.5 17V5M12.5 17v-6M16.5 17V7" stroke-width="3" fill="none"/>',
    hilo: '<rect x="3.5" y="4" width="3" height="11" rx=".6" class="solid"/><rect x="8.5" y="7" width="3" height="9" rx=".6" class="solid"/><rect x="13.5" y="3" width="3" height="10" rx=".6" class="solid"/>',
    ha: '<path d="M6 2.5v2M6 15v2.5M14 4v1.5M14 15v2"/><rect x="4" y="4.5" width="4" height="10.5" rx=".6" class="solid"/><rect x="12" y="5.5" width="4" height="9.5" rx=".6" fill="none"/>'
};
export const CHART_TYPES = [
    ['bars', 'Bars'], ['candles', 'Candles'], ['hollow', 'Hollow candles'],
    ['line', 'Line'], ['linemk', 'Line with markers'], ['step', 'Step line'],
    ['area', 'Area'], ['hlcarea', 'HLC area'], ['baseline', 'Baseline'], ['columns', 'Columns'],
    ['hilo', 'High-low'], ['ha', 'Heikin Ashi']
];
export const CANDLE_BASED = new Set(['candles', 'hollow', 'hilo', 'ha']);
const typeIcon = (id, size = 20) => `<svg class="ct-ico" viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true">${TYPE_ICONS[id] || TYPE_ICONS.candles}</svg>`;
export const typeName = id => (CHART_TYPES.find(t => t[0] === id) || CHART_TYPES[1])[1];

state.chartType = store.get(KEYS.chartType, 'candles');
if (!CHART_TYPES.some(t => t[0] === state.chartType)) state.chartType = 'candles';
/* colour / thickness of the single-colour types (Line, Area, Baseline, High-low ...) */
export const LINE_DEFAULT = { color: '#2962FF', width: 2 };
export const lineCfg = Object.assign({}, LINE_DEFAULT, store.get(KEYS.lineCfg, {}));

state.haArr = []; /* Heikin Ashi candles aligned with `data` */
const haOf = (prev, b) => {
    const close = (b.open + b.high + b.low + b.close) / 4, open = prev ? (prev.open + prev.close) / 2 : (b.open + b.close) / 2;
    return { time: b.time, open, close, high: Math.max(b.high, open, close), low: Math.min(b.low, open, close) };
};

/* colour of one candle-like bar: each of body / border / wick has its own up and down colour (+ opacity, + on/off) */
/* Returns the per-part colours for one bar; `up` is decided by the previous close when that setting is on, else by open vs close */
function barColors(b) {
    const cfg = window.candleCfg;
    const up = b.close >= b.open;
    const pick = k => { const c = cfg[k]; return c.on ? rgbaC(up ? c.up : c.dn, up ? c.upO : c.dnO) : CLEAR; };
    return { up, color: pick('body'), borderColor: pick('border'), wickColor: pick('wick') };
}
/* Data point for the main candle series. Non-candle types still need the point (the series stays for price line and
   drawings), so they get fully transparent colours instead of being removed. */
function candlePoint(b, prev, i) {
    if (!CANDLE_BASED.has(state.chartType)) return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, color: CLEAR, borderColor: CLEAR, wickColor: CLEAR };
    if (state.chartType === 'hilo') {
        const c = rgbaC(lineCfg.color, 100);
        return { time: b.time, open: b.low, high: b.high, low: b.low, close: b.high, color: c, borderColor: c, wickColor: c };
    }
    if (state.chartType === 'ha') {
        const h = state.haArr[i] || haOf(null, b), k = barColors(h, state.haArr[i - 1]);
        return { time: b.time, open: h.open, high: h.high, low: h.low, close: h.close, color: k.color, borderColor: k.borderColor, wickColor: k.wickColor };
    }
    const k = barColors(b);
    if (state.chartType === 'hollow') {
        /* hollow = rising bars are empty, falling bars are filled; the outline follows the previous close */
        const filled = b.close < b.open, cfg = window.candleCfg, o = barColors(Object.assign({}, b, { open: prev ? prev.close : b.open }));
        return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, color: filled ? (cfg.body.on ? rgbaC(cfg.body.dn, cfg.body.dnO) : CLEAR) : CLEAR, borderColor: o.borderColor, wickColor: o.wickColor };
    }
    return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, color: k.color, borderColor: k.borderColor, wickColor: k.wickColor };
}
/* points for the helper series of the non-candle types, in the same order as chartAlts */
function altPoints(b, prev) {
    const up = b.close >= (prev ? prev.close : b.open);
    switch (state.chartType) {
        case 'bars': return [{ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }];
        case 'columns': return [{ time: b.time, value: b.close, color: up ? rgbaC(state.cUp, state.cUpOpacity) : rgbaC(state.cDn, state.cDnOpacity) }];
        case 'hlcarea': return [{ time: b.time, value: b.close }, { time: b.time, value: b.high }, { time: b.time, value: b.low }];
        case 'line': case 'linemk': case 'step': case 'area': case 'baseline': return [{ time: b.time, value: b.close }];
    }
    return [];
}
/* (Re)create the helper series that draw the active non-candle type; old ones are removed first so none leak. */
function buildAlts() {
    state.chartAlts.forEach(s => { try { chart.removeSeries(s); } catch (err) { log.warn('chart-type', err); } });
    state.chartAlts = [];
    const pf = series.options().priceFormat, c = lineCfg.color, w = lineCfg.width, LT = LightweightCharts.LineType || {};
    const base = { priceFormat: pf, priceLineVisible: false, lastValueVisible: false };
    const line = (o) => chart.addSeries(LightweightCharts.LineSeries, Object.assign({ crosshairMarkerVisible: true }, base, o));
    switch (state.chartType) {
        case 'bars': state.chartAlts = [chart.addSeries(LightweightCharts.BarSeries, Object.assign({ upColor: rgbaC(state.cUp, state.cUpOpacity), downColor: rgbaC(state.cDn, state.cDnOpacity), thinBars: false }, base))]; break;
        case 'line': state.chartAlts = [line({ color: c, lineWidth: w })]; break;
        case 'linemk': state.chartAlts = [line({ color: c, lineWidth: w, pointMarkersVisible: true })]; break;
        case 'step': state.chartAlts = [line({ color: c, lineWidth: w, lineType: LT.WithSteps ?? 1 })]; break;
        case 'area': state.chartAlts = [chart.addSeries(LightweightCharts.AreaSeries, Object.assign({ lineColor: c, lineWidth: w, topColor: rgbaC(c, 28), bottomColor: rgbaC(c, 0), crosshairMarkerVisible: true }, base))]; break;
        case 'hlcarea': state.chartAlts = [
            chart.addSeries(LightweightCharts.AreaSeries, Object.assign({ lineColor: c, lineWidth: w, topColor: rgbaC(c, 18), bottomColor: rgbaC(c, 0), crosshairMarkerVisible: false }, base)),
            line({ color: rgbaC(state.cUp, 100), lineWidth: 1, crosshairMarkerVisible: false }), line({ color: rgbaC(state.cDn, 100), lineWidth: 1, crosshairMarkerVisible: false })]; break;
        case 'baseline': state.chartAlts = [chart.addSeries(LightweightCharts.BaselineSeries, Object.assign({
            baseValue: { type: 'price', price: baselineMid() }, lineWidth: w,
            topLineColor: rgbaC(state.cUp, 100), bottomLineColor: rgbaC(state.cDn, 100),
            topFillColor1: rgbaC(state.cUp, 28), topFillColor2: rgbaC(state.cUp, 5), bottomFillColor1: rgbaC(state.cDn, 5), bottomFillColor2: rgbaC(state.cDn, 28)
        }, base))]; break;
        case 'columns': state.chartAlts = [chart.addSeries(LightweightCharts.HistogramSeries, Object.assign({}, base, {
            priceFormat: pf,
            /* columns start at the bottom of the pane; scale to the visible closes so the price axis is not stretched down to 0 */
            autoscaleInfoProvider: () => {
                const r = chart.timeScale().getVisibleLogicalRange(); let lo = Infinity, hi = -Infinity;
                for (let i = Math.max(0, Math.floor(r ? r.from : 0)); i <= Math.min(state.data.length - 1, Math.ceil(r ? r.to : state.data.length)); i++) { const v = state.data[i].close; if (v < lo) lo = v; if (v > hi) hi = v; }
                if (!(hi >= lo)) return null;
                const pad = (hi - lo) * 0.1 || hi * 0.01;
                return { priceRange: { minValue: Math.max(0, lo - pad * 4), maxValue: hi + pad } };
            }
        }))]; break;
    }
    /* the candles stay on the chart (price line, drawings, markers) but are invisible and do not take part in auto-scaling */
    series.applyOptions({ autoscaleInfoProvider: CANDLE_BASED.has(state.chartType) ? base0 => base0() : () => null });
}
/* Baseline type pivots on the middle of the last 200 closes so the up/down fill split stays meaningful */
function baselineMid() {
    const tail = state.data.slice(-200); if (!tail.length) return 0;
    let lo = Infinity, hi = -Infinity; for (const b of tail) { if (b.close < lo) lo = b.close; if (b.close > hi) hi = b.close; }
    return (lo + hi) / 2;
}
/* Full redraw of every series from `d` (history load, type or colour change) */
export function setBars(d) {
    if (state.chartType === 'ha') { state.haArr = []; for (let i = 0; i < d.length; i++) state.haArr.push(haOf(state.haArr[i - 1], d[i])); } else state.haArr = [];
    series.setData(d.map((b, i) => candlePoint(b, d[i - 1], i)));
    scheduleHeaderValues();
    if (!state.chartAlts.length) return;
    if (state.chartType === 'baseline') state.chartAlts[0].applyOptions({ baseValue: { type: 'price', price: baselineMid() } });
    const cols = state.chartAlts.map(() => []);
    d.forEach((b, i) => altPoints(b, d[i - 1]).forEach((pt, k) => cols[k] && cols[k].push(pt)));
    state.chartAlts.forEach((s, k) => s.setData(cols[k]));
}
/* Cheap path for live ticks: update only the last point. Anything that does not line up (new candle, HA array out of
   sync) falls back to a full setBars(). */
export function updateBar(b) {
    const n = state.data.length, i = n - 1;
    if (!n || state.data[i].time !== b.time) return setBars(state.data);
    const prev = state.data[i - 1];
    if (state.chartType === 'ha') {
        if (state.haArr.length !== n && state.haArr.length !== n - 1) return setBars(state.data);
        state.haArr[i] = haOf(state.haArr[i - 1], b);
    }
    series.update(candlePoint(b, prev, i));
    scheduleHeaderValues();
    altPoints(b, prev).forEach((pt, k) => state.chartAlts[k] && state.chartAlts[k].update(pt));
}
/* rebuild after a colour / type change */
export function restyleChart() {
    buildAlts();
    setBars(state.data);
    features.indicators && features.indicators.colors();
}
export function setChartType(id) {
    if (!CHART_TYPES.some(t => t[0] === id)) return;
    state.chartType = id;
    store.set(KEYS.chartType, id);
    restyleChart();
    syncTypeUi();
    window.dispatchEvent(new Event('charttypechange'));
}

/* Multi-chart: the chart type chosen in the main page's top bar is shared, so the other charts (iframes) follow it */
addEventListener('storage', e => {
    if (e.key !== KEYS.chartType)
        return;
    const id = store.get(KEYS.chartType, 'candles');
    if (id !== state.chartType && CHART_TYPES.some(t => t[0] === id)) {
        state.chartType = id;
        restyleChart();
        syncTypeUi();
        window.dispatchEvent(new Event('charttypechange'));
    }
});

/* ---------- Toolbar button + menu (next to Indicators) ---------- */
const btnType = $('btnType'), typeMenu = $('typemenu');
function syncTypeUi() {
    btnType.innerHTML = typeIcon(state.chartType, 20);
    btnType.title = 'Chart type: ' + typeName(state.chartType);
    btnType.setAttribute('aria-label', 'Chart type: ' + typeName(state.chartType));
    typeMenu.innerHTML = CHART_TYPES.map(([id, name]) => `<button type="button" role="menuitemradio" data-type="${id}" aria-checked="${id === state.chartType}" class="${id === state.chartType ? 'on' : ''}">${typeIcon(id, 20)}<span>${name}</span></button>`).join('');
}
export function closeTypeMenu() { typeMenu.hidden = true; btnType.setAttribute('aria-expanded', 'false'); }
/* Keep the menu inside the chart area: clamp horizontally, and flip above the button when there is no room below */
function positionTypeMenu() {
    const main = $('main'), b = btnType.getBoundingClientRect(), m = main.getBoundingClientRect(), w = typeMenu.offsetWidth || 200, h = typeMenu.offsetHeight || 300;
    const left = Math.max(8, Math.min(b.left - m.left, main.clientWidth - w - 8));
    const below = b.bottom - m.top + 3;
    typeMenu.style.left = left + 'px';
    typeMenu.style.top = (below + h <= main.clientHeight - 8 ? below : Math.max(8, b.top - m.top - h - 3)) + 'px';
}
btnType.onclick = e => {
    e.stopPropagation();
    if (!typeMenu.hidden) return closeTypeMenu();
    $('imenu').hidden = true; $('btnInd').setAttribute('aria-expanded', 'false'); $('pop').hidden = true;
    typeMenu.hidden = false; positionTypeMenu();
    btnType.setAttribute('aria-expanded', 'true');
};
typeMenu.onclick = e => { const b = e.target.closest('button[data-type]'); if (!b) return; closeTypeMenu(); setChartType(b.dataset.type); };
document.addEventListener('pointerdown', e => { if (!typeMenu.hidden && !typeMenu.contains(e.target) && !btnType.contains(e.target)) closeTypeMenu(); }, true);
addEventListener('keydown', e => { if (e.key === 'Escape') closeTypeMenu(); });
addEventListener('resize', () => { if (!typeMenu.hidden) positionTypeMenu(); });
syncTypeUi();
/* the helper series are created by applyCandleCfg() -> restyleChart() at startup (needs the candle colour settings) */

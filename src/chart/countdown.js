import { features } from '../core/features.js';
import { $, TFMS } from '../core/bootstrap.js';
import { state } from '../core/state.js';
import { chart, series } from './chart.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
import { fmt } from '../watchlist/core.js';
import { resetChartView } from './fit.js';
/* ---------- Countdown label on the price scale + per-frame work ---------- */
export const cd = $('cd'), cdPrice = $('cdPrice'), cdTime = $('cdTime');
let cdTxt = '', livePriceTxt = '', cdY = -1;
export const p2 = n => String(n).padStart(2, '0');
/* "1d 02:03" style remaining time. Frames longer than a day drop seconds because they would flicker needlessly. */
export function fmtCD(ms) {
    let s = Math.floor(Math.max(0, ms) / 1000);
    const d = Math.floor(s / 86400);
    s %= 86400;
    const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), longFrame = (TFMS[state.tf] || 0) > 86400000;
    return (d ? d + 'd ' : '') + (d || h ? p2(h) + ':' : '') + p2(m) + (longFrame ? '' : ':' + p2(s % 60));
}
/* Container height is cached from a ResizeObserver: reading clientHeight every frame would force layout */
const jumpEl = $('jumpNow'), cwEl = $('cw');
let cwH = 0;
if (typeof ResizeObserver === 'function') new ResizeObserver(() => { cwH = cwEl.clientHeight; }).observe(cwEl);
/* Runs on every animation frame, so it only writes to the DOM when a value actually changed
   (text, colour, width, position are all compared with their last written value first). */
export function loop() {
    requestAnimationFrame(loop);
    const jump = jumpEl, priceW = chart.priceScale('right').width(), jumpRight = priceW + 8;
    /* Keep the shortcut above the time axis instead of overlapping its labels. */
    const ts = chart.timeScale();
    const timeAxisH = ts.height() || 28;
    if (jump) {
        const range = ts.getVisibleLogicalRange();
        // Indicator timestamps can shift candle indices on the shared logical axis.
        const latest = range && state.data.length ? ts.timeToIndex(state.data[state.data.length - 1].time) : null;
        const canReset = latest != null && (latest < range.from || latest > range.to);
        if (jump.disabled === canReset) jump.disabled = !canReset;
    }
    const jumpBottom = timeAxisH + 6;
    if (jump && jump.dataset.right !== String(jumpRight)) {
        jump.style.right = jumpRight + 'px';
        jump.dataset.right = String(jumpRight);
    }
    if (jump && jump.dataset.bottom !== String(jumpBottom)) {
        jump.style.bottom = `calc(var(--tb-b, 0px) + ${jumpBottom}px)`;
        jump.dataset.bottom = String(jumpBottom);
    }
    features.indicators && features.indicators.frame(); /* keeps the RSI value label glued to the line */
    const replaying = !!(features.replay && features.replay.on());
    if (state.skewOk && state.closeAt && state.data.length && !replaying) { /* 300ms grace so the final tick of the old candle can arrive first */
        const late = Date.now() + state.skew - state.closeAt;
        if (late >= 300 && late < 5000) /* forced only within 0.3-5 s after the close; outside that window no local candle is drawn */
            appEvents.emit(APP_EVENTS.CANDLE_ROLLOVER_DUE);
    }
    if (replaying || state.lastClose == null || !state.closeAt) {
        cd.style.display = 'none';
        return;
    }
    /* Hide the badge in replay mode, before data exists, or when the price is scrolled out of the visible pane */
    const y = series.priceToCoordinate(state.lastClose), H = cwH || (cwH = cwEl.clientHeight);
    if (y == null || y < 12 || y > H - 50) {
        cd.style.display = 'none';
        return;
    }
    const txt = fmtCD(state.closeAt - (Date.now() + state.skew)), col = state.lastUp ? state.cUp : state.cDn;
    if (cd.style.display !== 'flex')
        cd.style.display = 'flex';
    if (txt !== cdTxt) {
        cdTxt = txt;
        cdTime.textContent = txt;
    }
    const live = state.map[state.sym], priceTxt = live ? fmt(live) : String(state.lastClose);
    if (priceTxt !== livePriceTxt) {
        livePriceTxt = priceTxt;
        cdPrice.textContent = priceTxt;
    }
    if (col !== state.cdCol) {
        state.cdCol = col;
        series.applyOptions({ priceLineVisible: true, lastValueVisible: false, priceLineColor: col });
        cd.style.background = `color-mix(in srgb, ${col} 16%, rgba(13,16,23,.96))`;
        cd.style.borderColor = `color-mix(in srgb, ${col} 48%, #343b4b)`;
        cd.style.color = col;
    }
    /* Match the countdown badge exactly to the live right price-scale width. */
    if (priceW > 0 && cd.style.width !== priceW + 'px')
        cd.style.width = priceW + 'px';
    const yy = Math.round(y + 10);
    if (yy !== cdY) {
        cdY = yy;
        cd.style.transform = `translateY(${yy}px)`;
    }
}
$('jumpNow').addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); resetChartView(); });
requestAnimationFrame(loop);

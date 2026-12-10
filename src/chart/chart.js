import { $, TFMS, KEYS, store, log } from '../core/bootstrap.js';
import { tickFmt, crossFmt, tzListeners } from '../core/time-format.js';
import { state } from '../core/state.js';
/* ---------- Chart ---------- */
const axisSize = window.matchMedia('(max-width: 743px)');
/* The one shared chart instance: indicators, drawings, alerts and replay all attach to it.
   Colours here are only the first-paint defaults; background.js re-applies the saved look right after load. */
export const chart = LightweightCharts.createChart($('chart'), {
    autoSize: true,
    layout: { background: { type: 'solid', color: '#09101c' }, textColor: '#d1d4dc', fontFamily: '-apple-system,BlinkMacSystemFont,Trebuchet MS,Roboto,Ubuntu,sans-serif', fontSize: axisSize.matches ? 10 : 11 },
    grid: { vertLines: { color: 'rgba(42,46,57,.25)' }, horzLines: { color: 'rgba(42,46,57,.25)' } },
    crosshair: { mode: 0, vertLine: { color: '#5d606b', labelBackgroundColor: '#2a2e39' }, horzLine: { color: '#5d606b', labelBackgroundColor: '#2a2e39' } },
    rightPriceScale: { borderColor: '#2a2e39', scaleMargins: { top: .08, bottom: .12 } },
    timeScale: { borderColor: '#2a2e39', timeVisible: true, secondsVisible: false, barSpacing: 9, minBarSpacing: 2, rightOffset: 6, rightBarStaysOnScroll: false, tickMarkFormatter: tickFmt },
    localization: { timeFormatter: crossFmt },
    /* Mouse wheel works like TradingView: wheel up zooms in, wheel down zooms out, anchored at the cursor's bar;
       a horizontal wheel/trackpad swipe pans through history. These are the library's own gestures, so they stay
       identical to TradingView's (including over the price axis, where the wheel zooms the price scale). */
    handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true }
});
/* Smaller axis font on phones (breakpoint matches the mobile layout in the CSS) */
axisSize.addEventListener('change', e => chart.applyOptions({ layout: { fontSize: e.matches ? 10 : 11 } }));
/* New function objects make Lightweight Charts drop its cached tick labels and redraw the axis in the new zone. */
tzListeners.push(() => chart.applyOptions({ timeScale: { tickMarkFormatter: (t, type) => tickFmt(t, type) }, localization: { timeFormatter: t => crossFmt(t) } }));
/* The main candle series. Its price line is kept visible while the last-value label is hidden:
   the countdown badge (countdown.js) replaces the label so it can also show the time left. */
export const series = chart.addSeries(LightweightCharts.CandlestickSeries, { priceLineStyle: 1, priceLineColor: '#089981', lastValueVisible: false, priceLineVisible: true });
/* Invisible helper series extends the time axis three years beyond the latest candle.
   To keep low-timeframe charts responsive, intraday timeframes use one future anchor per day;
   daily/weekly/monthly charts use their natural calendar interval. These are axis-only points. */
const FUTURE_YEARS = 3;
const FUTURE_HORIZON = FUTURE_YEARS * 365 * 24 * 60 * 60;
export const fut = chart.addSeries(LightweightCharts.LineSeries, { color: 'rgba(0,0,0,0)', lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null });
/* Axis-only future timestamps after `last` (unix seconds), shaped by timeframe so the point count stays small:
   monthly -> one per month; intraday -> every bar for 48 h, then one per day; 1D/1W -> natural step. */
export function futTimes(last) {
    const o = [];
    const intervalMs = TFMS[state.tf] || 60000;
    const interval = intervalMs / 1000;
    const end = last + FUTURE_HORIZON;

    if (state.tf === '1M') {
        const d = new Date(last * 1000);
        let y = d.getUTCFullYear(), m = d.getUTCMonth();
        while (Date.UTC(y, m + 1, 1) / 1000 <= end) {
            m++;
            if (m > 11) { y++; m = 0; }
            o.push({ time: Date.UTC(y, m, 1) / 1000 });
        }
        return o;
    }

    // Keep the near-future axis aligned to the selected intraday timeframe.
    // Daily anchors farther away avoid creating millions of points on 1m charts.
    if (intervalMs < 86400000) {
        const nearHorizon = Math.min(end, last + 48 * 60 * 60);
        for (let t = last + interval; t <= nearHorizon; t += interval) {
            o.push({ time: t });
        }
        const firstDaily = Math.floor(nearHorizon / 86400) * 86400 + 86400;
        for (let t = firstDaily; t <= end; t += 86400) {
            if (t > (o.length ? o[o.length - 1].time : last)) o.push({ time: t });
        }
        return o;
    }

    const step = intervalMs >= 604800000 ? interval : 86400;
    for (let t = last + step; t <= end; t += step) {
        o.push({ time: t });
    }
    return o;
}
/* Re-anchor the helper series after the candle data changed (no data -> no future axis) */
export const syncFut = () => fut.setData(state.data.length ? futTimes(state.data[state.data.length - 1].time) : []);
/* Bridge for the drawing tools (drawings.js, built from src/drawings): gives them the chart, the candle series and the current candles. */
window.TVDR = { keys: { prefix: KEYS.drawingsPrefix, defPrefix: KEYS.drawingDefPrefix }, chart, series, bars: () => state.data, sym: () => state.sym, dec: () => state.map[state.sym] ? state.map[state.sym].dec : 2, store };
/* REST kline array -> chart candle (v = volume, used by the Volume indicator) */
export const candle = k => ({ time: k[0] / 1000, open: +k[1], high: +k[2], low: +k[3], close: +k[4], v: +k[5] });
/* WebSocket kline object -> chart candle (T = close time, used for the countdown) */
export const bar = k => ({ time: k.t / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c, v: +k.v, T: k.T });
/* Apply the symbol's price precision to the candle series and to every alternative chart-type series */
export const applyPrec = d => { const pf = { priceFormat: { type: 'price', precision: d, minMove: 1 / Math.pow(10, d) } }; series.applyOptions(pf); state.chartAlts.forEach(s => { try { s.applyOptions(pf); } catch (err) { log.warn('chart', err); } }); };

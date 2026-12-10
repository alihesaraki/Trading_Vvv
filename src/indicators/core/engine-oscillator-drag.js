import { $, store, KEYS } from '../../core/bootstrap.js';
import { chart } from '../../chart/chart.js';
/* Oscillator pane interactions: drag the RSI price scale, drag the pane separator, mouse-wheel resize. ctx = { inds(), M, style, margins } supplied by engine.js. */
export const INDOSC = (function () {
    function bind(ctx) {
        let rsiScaleDrag = null;
        /* Scale dragging is restricted to the right axis strip so ordinary pane gestures remain available to the chart. */
        $('cw').addEventListener('pointerdown', e => {
            if (e.button !== 0 || $('iset').contains(e.target)) return;
            const rect = $('cw').getBoundingClientRect();
            const ind = ctx.inds().find(i => i.v && i.t === 'rsi' && i.pane && e.clientY >= rect.top + i.pane[0] * rect.height && e.clientY <= rect.top + i.pane[1] * rect.height);
            if (!ind || e.clientX < rect.right - Math.max(52, chart.priceScale('right').width() + 8)) return;
            const range = ind.scaleRange || { min: 0, max: 100 };
            rsiScaleDrag = { id: ind.id, y: e.clientY, min: range.min, max: range.max };
            document.body.classList.add('resizing-oscillator-scale');
            e.preventDefault();
        });
        addEventListener('pointermove', e => {
            if (!rsiScaleDrag) return;
            const ind = ctx.inds().find(i => i.id === rsiScaleDrag.id);
            if (!ind) return;
            const rect = $('cw').getBoundingClientRect();
            const delta = (e.clientY - rsiScaleDrag.y) / Math.max(40, rect.height * ((ind.pane[1] - ind.pane[0]))) ;
            const center = (rsiScaleDrag.min + rsiScaleDrag.max) / 2;
            const span = Math.max(10, Math.min(200, (rsiScaleDrag.max - rsiScaleDrag.min) * Math.exp(delta * 2.5)));
            const min = Math.max(0, Math.min(100 - span, center - span / 2));
            ind.scaleRange = { min, max: Math.min(100, min + span) };
            ctx.style(ind);
        });
        addEventListener('pointerup', () => { rsiScaleDrag = null; document.body.classList.remove('resizing-oscillator-scale'); });
        addEventListener('pointercancel', () => { rsiScaleDrag = null; document.body.classList.remove('resizing-oscillator-scale'); });
        /* Drag the oscillator separator to resize its pane, like TradingView. */
        let paneDrag = null;
        $('osep').addEventListener('pointerdown', e => {
            const handle = e.target.closest('.osc-resize');
            if (!handle) return;
            const ind = ctx.inds().find(i => i.id === +handle.dataset.oscId && ctx.M(i.t).osc && i.v);
            if (!ind) return;
            paneDrag = { y: e.clientY, height: Math.max(12, Math.min(45, Number(store.get(KEYS.rsiPaneHeight, 22)))), id: ind.id };
            handle.setPointerCapture?.(e.pointerId);
            document.body.classList.add('resizing-oscillator');
            e.preventDefault();
        });
        addEventListener('pointermove', e => {
            if (!paneDrag) return;
            const rect = $('cw').getBoundingClientRect();
            const delta = (paneDrag.y - e.clientY) / Math.max(1, rect.height) * 100;
            const height = Math.max(12, Math.min(45, paneDrag.height + delta));
            store.set(KEYS.rsiPaneHeight, height);
            ctx.margins();
        });
        addEventListener('pointerup', () => { if (paneDrag) { paneDrag = null; document.body.classList.remove('resizing-oscillator'); } });
        addEventListener('pointercancel', () => { paneDrag = null; document.body.classList.remove('resizing-oscillator'); });
        /* Mouse-wheel resizing on an oscillator pane; Shift+wheel remains available for normal chart navigation. */
        $('cw').addEventListener('wheel', e => {
            if (e.shiftKey || e.ctrlKey || e.metaKey) return;
            const rect = $('cw').getBoundingClientRect(), H = Math.max(1, rect.height - ((chart.timeScale().height && chart.timeScale().height()) || 28));
            const f = (e.clientY - rect.top) / H;
            const ind = ctx.inds().find(i => i.v && ctx.M(i.t).osc && i.pane && f >= i.pane[0] && f <= i.pane[1]);
            if (!ind) return;
            e.preventDefault();
            e.stopPropagation(); // oscillator resize owns this wheel gesture, not chart zoom
            const current = Math.max(12, Math.min(45, Number(store.get(KEYS.rsiPaneHeight, 22))));
            store.set(KEYS.rsiPaneHeight, Math.max(12, Math.min(45, current + (e.deltaY < 0 ? 1 : -1))));
            ctx.margins();
        }, { capture: true, passive: false });
    }
    return { bind };
})();

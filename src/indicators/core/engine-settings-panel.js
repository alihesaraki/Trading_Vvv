import { ColorPalette } from '../../chart/color-palette.js';
import { $ } from '../../core/bootstrap.js';
/* Indicator settings panel: HTML of one input row and dragging of the panel by its title bar. Pure view code; engine.js owns the state. */
function escHtml(v) {
    return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/* Settings markup is built from each module's field schema so indicator-specific controls share one persistence path. */
export const INDPANEL = (function () {
    /* The module's compact field schema is the only source of input types, bounds and option lists in this shared renderer. */
    function field(ind, f) {
        const v = ind.p[f.k];
        let inp;
        if (f.t === 'n')
            inp = `<input type="number" data-k="${escHtml(f.k)}" min="${escHtml(f.min)}" max="${escHtml(f.max)}" step="${escHtml(f.step)}" value="${escHtml(v)}">`;
        else if (f.t === 'c') {
            const opacity = ind.p[f.k + 'Opacity'] ?? 100;
            inp = `<div class="icolor"><div class="icolor-top"><button type="button" class="icolor-toggle" data-color-toggle="${escHtml(f.k)}" aria-expanded="false"><span class="icolor-swatch" style="background:${escHtml(/^#[0-9a-f]{6}$/i.test(v) ? v : '#888888')}"></span>Color</button></div><div class="icolor-panel" data-color-panel="${escHtml(f.k)}" hidden>${ColorPalette.html(c => `data-palette="${escHtml(c)}" data-k="${escHtml(f.k)}"`)}<div class="icolor-hex"><label>HEX <input type="text" class="ihex" data-k="${escHtml(f.k)}" value="${escHtml(v)}" maxlength="7" aria-label="HEX color"></label></div><div class="iopacity"><span>Opacity</span><input type="range" min="0" max="100" step="1" data-opacity="${escHtml(f.k)}" value="${escHtml(opacity)}"><output data-opacity-value="${escHtml(f.k)}">${opacity}%</output></div></div></div>`;
        }
        else if (f.t === 'b')
            inp = `<input type="checkbox" data-k="${escHtml(f.k)}" ${v ? 'checked' : ''}>`;
        else
            inp = `<select data-k="${escHtml(f.k)}">${f.o.map(o => `<option${o === v ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
        return `<label>${f.l}${inp}</label>`;
    }
    /* Dragging is bounded to the chart container so the settings panel cannot be stranded outside its owning pane. */
    function bindDrag() {
        /* Settings panel can be repositioned by dragging any indicator's title bar. */
        let settingsDrag = null;
        $('iset').addEventListener('pointerdown', e => {
            const head = e.target.closest('.ih');
            if (!head || e.target.closest('button')) return;
            const panel = $('iset'), rect = panel.getBoundingClientRect();
            settingsDrag = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top };
            head.setPointerCapture?.(e.pointerId);
            e.preventDefault();
        });
        addEventListener('pointermove', e => {
            if (!settingsDrag || $('iset').hidden) return;
            const panel = $('iset'), area = $('cw').getBoundingClientRect();
            const w = panel.offsetWidth, h = panel.offsetHeight;
            const left = Math.max(0, Math.min(area.width - w, settingsDrag.left - area.left + e.clientX - settingsDrag.x));
            const top = Math.max(0, Math.min(area.height - Math.min(h, area.height), settingsDrag.top - area.top + e.clientY - settingsDrag.y));
            panel.style.left = left + 'px'; panel.style.top = top + 'px';
        });
        addEventListener('pointerup', () => { settingsDrag = null; });
        addEventListener('pointercancel', () => { settingsDrag = null; });
    }
    return { field, bindDrag };
})();

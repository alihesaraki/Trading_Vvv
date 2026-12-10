import { state } from '../core/state.js';
import { $, log, clamp, store, KEYS } from '../core/bootstrap.js';
/* ---------- Watchlist columns: drag the dividers in the header to resize Symbol / Last / Chg% ----------
   Widths are kept as proportions of the panel (CSS vars --c1..--c3), so they scale when the panel is resized.
   Dragging a divider moves space between its two neighbours; double-click a divider to reset. */
/* CW0 = default proportions (equal thirds); CMIN = minimum pixel width of a column. cr = the divider drag in progress. */
const CW0 = [1, 1, 1], CMIN = 52;
let cr = null;
if (!state.cw || typeof state.cw !== 'object') state.cw = CW0; /* state.cw holds the stored widths (or null) */
if (!Array.isArray(state.cw) || state.cw.length !== 3 || !state.cw.every(v => v > 0))
    state.cw = CW0.slice();
/* Publish widths as CSS `fr` units so the grid keeps the same proportions when the panel is resized */
const applyCols = () => state.cw.forEach((v, i) => document.documentElement.style.setProperty('--c' + (i + 1), v + 'fr'));
applyCols();
$('cols').addEventListener('pointerdown', e => {
    const h = e.target.closest('.gr');
    if (!h || e.button)
        return;
    e.preventDefault();
    /* Pixel widths are measured at press time: the drag moves space between two neighbours using absolute px, then
       the result is stored as proportions (see pointermove) */
    cr = { i: +h.dataset.i, x: e.clientX, h, ws: [...$('cols').children].slice(2).map(c => c.getBoundingClientRect().width) }; /* current pixel widths */
    try {
        h.setPointerCapture(e.pointerId);
    }
    catch (err) { log.warn('watchlist-columns', err); }
    h.classList.add('on');
    document.body.classList.add('crs');
});
$('cols').addEventListener('pointermove', e => {
    if (!cr)
        return;
    /* Only the two columns next to the divider change; their combined width stays constant. */
    const { i, ws } = cr, tot = ws[i] + ws[i + 1];
    if (tot < 2 * CMIN)
        return;
    const a = clamp(ws[i] + e.clientX - cr.x, CMIN, tot - CMIN);
    state.cw = ws.slice();
    state.cw[i] = a;
    state.cw[i + 1] = tot - a;
    state.cw = state.cw.map(v => Math.round(v * 10) / 10);
    applyCols();
});
/* Persist once, on release (not per pointermove), to avoid hammering localStorage */
const crEnd = () => {
    if (!cr)
        return;
    cr.h.classList.remove('on');
    cr = null;
    document.body.classList.remove('crs');
    store.set(KEYS.cw2, state.cw);
};
$('cols').addEventListener('pointerup', crEnd);
$('cols').addEventListener('pointercancel', crEnd);
$('cols').addEventListener('dblclick', e => {
    if (e.target.closest('.gr')) {
        state.cw = CW0.slice();
        applyCols();
        store.set(KEYS.cw2, state.cw);
    }
});

/* The list's scrollbar narrows the rows but not the header. Reserve the same width in the header (--sbw)
   so every header label, e.g. "Chg%", sits exactly above the values below it. */
const syncSbw = () => { const l = $('list'); document.documentElement.style.setProperty('--sbw', Math.max(0, l.offsetWidth - l.clientWidth) + 'px'); };
new ResizeObserver(syncSbw).observe($('list'));
syncSbw();

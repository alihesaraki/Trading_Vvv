import { state } from '../core/state.js';
import { store, KEYS, $ } from '../core/bootstrap.js';
import { buildView, sched } from './sections.js';
/* ---------- Watchlist ---------- */
/* Price with thousands separators */
/* Decimal places: the coin's own precision, but prices above 10 are limited to 2-4 decimals so wide values stay readable */
const groupThousands = number => { const [i, d] = number.split('.'); return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d ? '.' + d : ''); };
export const fmt = s => s.p == null ? '–' : groupThousands((+s.p).toFixed(+s.p > 10 ? Math.min(4, Math.max(2, s.dec)) : s.dec));
/* The watchlist is scanned, not traded from, so it shows fewer decimals as the price grows.
   Each step is [minimum price, decimals]; prices below 1 keep 4 significant digits so cheap coins stay readable. */
const LIST_DECIMAL_STEPS = [[1000, 1], [100, 2], [1, 3]];
const LIST_SIGNIFICANT_DIGITS = 4;
function listDecimals(price, exchangeDecimals) {
    const step = LIST_DECIMAL_STEPS.find(([minimum]) => price >= minimum);
    const wanted = step ? step[1] : price > 0 ? LIST_SIGNIFICANT_DIGITS - 1 - Math.floor(Math.log10(price)) : exchangeDecimals;
    return Math.min(wanted, exchangeDecimals);
}
export const fmtList = s => s.p == null ? '–' : groupThousands((+s.p).toFixed(listDecimals(+s.p, s.dec)));
export const FLAG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M6 2h2v2h11l-2.5 5 2.5 5H8v8H6z"/></svg>';
/* Flags: red / green, picked from a small palette popup. flt = active filter ('' = all, 'g', 'r'). */
const FLAG_COLORS = [['r', 'Red'], ['g', 'Green']];
/* Outline flag = "no flag": picking it clears the coin's flag, so there is no separate remove control. */
const FLAG_OUTLINE = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 2h2v2h11l-2.5 5 2.5 5H8v8H6z"/></svg>';
/* Drop anything that is not a known flag color (e.g. blue flags from older versions) */
for (const k of Object.keys(state.flags))
    if (!FLAG_COLORS.some(([c]) => c === state.flags[k])) delete state.flags[k];
store.set(KEYS.flags, state.flags);
/* c = flag colour id, or '' to remove it. Rebuilds the view because an active flag filter can hide/show the row. */
export function setFlag(k, c) {
    if (c)
        state.flags[k] = c;
    else
        delete state.flags[k];
    store.set(KEYS.flags, state.flags);
    buildView();
    sched();
}
function updFltUi() {
    [...$('flt').children].forEach(x => { const active = x.dataset.f === state.flt; x.classList.toggle('on', active); x.setAttribute('aria-pressed', String(active)); });
}
/* Changing the filter returns to the top of the list so the user does not land in an arbitrary scroll position */
function setFilter(f) {
    state.flt = f; updFltUi(); buildView(); $('list').scrollTop = 0; sched();
}
/* The open flag-colour popup (one at a time); closed on outside press, Escape, wheel or window blur */
let flPick = null;
function closeFlagPicker() {
    if (flPick) {
        flPick.remove();
        flPick = null;
    }
}
export function toggleFlag(k, anchor) {
    closeFlagPicker();
    const el = document.createElement('div');
    el.id = 'flpick';
    /* The current colour is not offered again: a flagged coin can switch to the other colour or to the outline flag (clear). */
    const current = state.flags[k] || '';
    const options = FLAG_COLORS.filter(([c]) => c !== current).map(([c, n]) => `<button type="button" class="sw ${c}" data-c="${c}" title="${n} flag" aria-label="${n} flag">${FLAG}</button>`);
    if (current)
        options.push(`<button type="button" class="sw none" data-c="" title="No flag" aria-label="No flag">${FLAG_OUTLINE}</button>`);
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Flag');
    el.innerHTML = options.join('');
    document.body.appendChild(el);
    /* appended first so offsetWidth/Height are real, then clamped inside the viewport */
    const r = anchor.getBoundingClientRect();
    el.style.left = Math.max(4, Math.min(r.left, innerWidth - el.offsetWidth - 4)) + 'px';
    el.style.top = Math.max(4, Math.min(r.bottom + 4, innerHeight - el.offsetHeight - 4)) + 'px';
    el.onclick = e => {
        const b = e.target.closest('button');
        if (!b)
            return;
        closeFlagPicker();
        setFlag(k, b.dataset.c);
    };
    flPick = el;
}
document.addEventListener('pointerdown', e => {
    if (flPick && !flPick.contains(e.target))
        closeFlagPicker();
}, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape')
    closeFlagPicker(); });
addEventListener('wheel', closeFlagPicker, { passive: true });
addEventListener('blur', closeFlagPicker);
$('flt').onclick = e => {
    const b = e.target.closest('button');
    if (!b)
        return;
    setFilter(b.dataset.f);
};

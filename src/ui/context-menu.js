import { $, log } from '../core/bootstrap.js';
/* ---------- Context menu (shared by chart and watchlist) ---------- */
export const ctx = $('ctx');
let ctxFn = [];
export function showMenu(x, y, items, { compact = false, above = false } = {}) {
    ctx.classList.toggle('rail-menu', above);
    ctx.classList.toggle('ctx-compact', compact); /* compact = content-sized minimal menu (used by the chart "+" button) */
    /* Keep callbacks in memory and put only an integer index in the DOM; labels are rendered as text, not HTML. */
    ctxFn = items.map(i => i[1]);
    ctx.textContent = '';
    items.forEach((i, n) => { const b = document.createElement('button'); b.dataset.n = n; b.textContent = i[0]; ctx.appendChild(b); });
    ctx.hidden = false;
    /* Clamp both axes after measuring the menu so it remains fully reachable near viewport edges. */
    ctx.style.left = Math.max(0, Math.min(x, innerWidth - ctx.offsetWidth - 4)) + 'px';
    ctx.style.top = Math.max(0, Math.min(above ? y - ctx.offsetHeight : y, innerHeight - ctx.offsetHeight - 4)) + 'px';
}
ctx.onclick = e => {
    const b = e.target.closest('button');
    if (!b)
        return;
    const f = ctxFn[+b.dataset.n];
    ctx.hidden = true;
    f && f();
};
document.addEventListener('pointerdown', e => {
    if (!ctx.contains(e.target))
        ctx.hidden = true;
}, true);
document.addEventListener('keydown', e => {
    if (e.key === 'Escape')
        ctx.hidden = true;
});
addEventListener('blur', () => { ctx.hidden = true; });
addEventListener('wheel', () => { ctx.hidden = true; }, { passive: true });
/* Copy text to the clipboard (with a fallback for non-secure contexts) */
/* Clipboard API requires a secure context; the temporary textarea preserves copy support on older/non-secure pages. */
export function copyText(t) {
    const fb = () => {
        const a = document.createElement('textarea');
        a.value = t;
        a.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(a);
        a.select();
        try {
            document.execCommand('copy');
        }
        catch (err) { log.warn('copy-fallback', err); }
        a.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText)
        navigator.clipboard.writeText(t).catch(fb);
    else
        fb();
}

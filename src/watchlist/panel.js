import { $, store, KEYS, clamp } from '../core/bootstrap.js';
import { sched } from './sections.js';
import { state } from '../core/state.js';
/* ---------- Watchlist panel: drag to resize, hide/show (Alt+W) ---------- */
export const side = $('side'), rs = $('rs');
/* sh = saved panel height (phone layout), sw = saved width (desktop; declared in state), drag = resize in progress */
let sh = store.get(KEYS.sh, 0), drag = false;
const watchToggle = $('btnWatch');
const watchHeader = $('hd');
let watchHidden = store.get(KEYS.watchlistHidden, false);
function applyWatchlistVisibility() {
    /* Keep the restore control outside #side while hidden: the panel's
       visibility:hidden would otherwise hide fixed-position descendants too. */
    if (watchToggle && watchHeader) {
        if (watchHidden && watchToggle.parentElement !== document.body) document.body.append(watchToggle);
        else if (!watchHidden && watchToggle.parentElement !== watchHeader) watchHeader.append(watchToggle);
    }
    document.body.classList.toggle('watchlist-hidden', watchHidden);
    if (watchToggle) {
        watchToggle.title = (watchHidden ? 'Show watchlist' : 'Hide watchlist') + ' (Alt+W)';
        watchToggle.setAttribute('aria-label', watchHidden ? 'Show watchlist' : 'Hide watchlist');
        watchToggle.setAttribute('aria-expanded', String(!watchHidden));
        watchToggle.setAttribute('aria-controls', 'side');
        watchToggle.setAttribute('aria-pressed', String(!watchHidden)); /* pressed = watchlist is shown */
    }
}
/* Refit once on the next frame; no layout animation or stale timeout. */
function setWatchHidden(h) {
    if (watchHidden === h) return;
    watchHidden = h;
    store.set(KEYS.watchlistHidden, watchHidden);
    const focused = document.activeElement === watchToggle || (h && side.contains(document.activeElement));
    applyWatchlistVisibility();
    if (focused) watchToggle?.focus({preventScroll:true});
    requestAnimationFrame(() => { sched(); dispatchEvent(new Event('resize')); });
}
/* Desktop control. Phone navigation is handled exclusively by the bottom tabs. */
if (watchToggle) watchToggle.addEventListener('click', () => setWatchHidden(!watchHidden));
/* Alt+W is a desktop-only shortcut. On phones the Watchlist / Chart tabs own page visibility. */
const isPhoneLayout = () => innerWidth <= 743 || (matchMedia('(pointer: coarse)').matches && innerHeight <= 500);
addEventListener('keydown', e => {
    if (!isPhoneLayout() && !e.repeat && e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyW' || e.key.toLowerCase() === 'w')) {
        e.preventDefault();
        setWatchHidden(!watchHidden);
    }
});
applyWatchlistVisibility();
export const narrow = () => innerWidth <= 743; /* narrow screens: panel sits below the chart, resize changes its height */
/* Narrowest panel width in px a user can drag to (the default width in watchlist.css starts higher). */
const MIN_SIDE_WIDTH = 240;
/* Panel width is clamped to MIN_SIDE_WIDTH .. 70 % of the window so neither the chart nor the list can be squeezed out */
function maxSideWidth() { return Math.max(MIN_SIDE_WIDTH, Math.floor(innerWidth * .7)); }
/* Keeps the resize handle's ARIA slider values in step with the real width (keyboard / screen-reader support) */
function syncSideValue() {
    if (narrow()) return;
    const w = clamp(Math.round(side.getBoundingClientRect().width), MIN_SIDE_WIDTH, maxSideWidth());
    rs.setAttribute('aria-valuemin', String(MIN_SIDE_WIDTH)); rs.setAttribute('aria-valuemax', String(maxSideWidth()));
    rs.setAttribute('aria-valuenow', String(w)); rs.setAttribute('aria-valuetext', w + ' pixels');
}
rs.addEventListener('keydown', e => {
    if (narrow() || !['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    const current = side.getBoundingClientRect().width;
    state.sw = e.key === 'Home' ? MIN_SIDE_WIDTH : e.key === 'End' ? maxSideWidth() : clamp(Math.round(current) + (e.key === 'ArrowLeft' ? 16 : -16), MIN_SIDE_WIDTH, maxSideWidth());
    applySide(); store.set(KEYS.sw2, state.sw); sched();
});
if (window.ResizeObserver) new ResizeObserver(syncSideValue).observe(side);
/* Apply saved size: width on desktop, height on narrow screens; no saved width means the CSS default applies */
function applySide() {
    side.style.width = narrow() || !state.sw ? '' : clamp(state.sw, MIN_SIDE_WIDTH, maxSideWidth()) + 'px'; /* no saved width: CSS default */
    side.style.height = narrow() && sh ? clamp(sh, 160, innerHeight - 200) + 'px' : '';
    syncSideValue();
}
rs.onpointerdown = e => { rs.setPointerCapture(e.pointerId); drag = true; document.body.classList.add('drag'); };
rs.onpointermove = e => {
    if (!drag)
        return;
    if (narrow())
        sh = innerHeight - e.clientY;
    else {
        state.sw = clamp(innerWidth - e.clientX, MIN_SIDE_WIDTH, maxSideWidth());
    }
    applySide();
};
rs.onpointerup = rs.onpointercancel = () => {
    if (!drag)
        return;
    drag = false;
    document.body.classList.remove('drag');
    store.set(KEYS.sw2, state.sw);
    store.set(KEYS.sh, sh);
    sched();
};
addEventListener('resize', () => { applySide(); sched(); });
applySide();

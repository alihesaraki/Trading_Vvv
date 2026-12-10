import { $, store, KEYS } from '../core/bootstrap.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
import { state } from '../core/state.js';
/* ---------- Mobile navigation: bottom tab bar (Watchlist / Chart / Draw) ----------
   Phones show one page at a time. The tab bar is only displayed by the mobile CSS layout;
   on desktop it is hidden and the classes set here have no visual effect. */
export const mnav = $('mnav');
if (mnav) {
    let mView = 'chart', mTools = store.get(KEYS.mobileTools, false);
    document.getElementById('drawingToggle').onclick = () => {
        mTools = !mTools;
        store.set(KEYS.mobileTools, mTools);
        applyMobileView();
    };    const mobileNavOn = () => getComputedStyle(mnav).display !== 'none';
    /* Body classes let CSS switch whole app pages without destroying the chart or watchlist DOM and their live state. */
    function applyMobileView() {
        const toolsOn = mTools && mView === 'chart';
        document.body.classList.toggle('mview-watch', mView === 'watch');
        document.body.classList.toggle('m-tools', toolsOn);
        mnav.querySelectorAll('button').forEach(b => {
            const k = b.dataset.view, on = k === mView;
            b.classList.toggle('on', on);
            if (on) b.setAttribute('aria-current', 'page');
            else b.removeAttribute('aria-current');
        });
        $('drawingToggle').setAttribute('aria-pressed', String(toolsOn));
        requestAnimationFrame(() => appEvents.emit(APP_EVENTS.WATCHLIST_REPAINT));
    }
    mnav.addEventListener('click', e => {
        const b = e.target.closest('button[data-view]');
        if (!b)
            return;
        mView = b.dataset.view;
        applyMobileView();
    });
    /* Picking a coin in the watchlist jumps to the chart (select() itself already ran) */
    $('list').addEventListener('click', e => {
        if (!mobileNavOn() || Date.now() < state.noClick || e.target.closest('.sec,.fl,.sni'))
            return;
        if (e.target.closest('.row')) {
            mView = 'chart';
            applyMobileView();
        }
    });
    /* All mobile windows use viewport coordinates; desktop handlers use chart coordinates. */
    /* These panels use one viewport-relative drag path because their desktop-specific handlers are chart-relative. */
    const panels = '#iset,.dr-set,#pop,#rpDate,#alertPanel,.al-create-dialog';
    document.addEventListener('pointerdown', e => {
        if (!mobileNavOn() || e.button !== 0 || !e.isPrimary || e.target.closest('button,input,select,textarea')) return;
        const head = e.target.closest('.ih,.dr-sh,.st-head,.rp-dh,.al-tabs,.al-create-head');
        const panel = head?.closest(panels);
        if (!panel) return;
        e.preventDefault(); e.stopPropagation();
        const id = e.pointerId;
        // Start from the actual (possibly clamped after rotation or a tab change) offset.
        const start = panel.getBoundingClientRect();
        panel.style.removeProperty('--move-x'); panel.style.removeProperty('--move-y');
        const center = panel.getBoundingClientRect();
        const update = ev => {
            if (ev.pointerId !== id) return;
            panel.style.setProperty('--move-x', (start.left - center.left + ev.clientX - e.clientX) + 'px');
            panel.style.setProperty('--move-y', (start.top - center.top + ev.clientY - e.clientY) + 'px');
        };
        update(e);
        panel.setPointerCapture(id);
        panel.addEventListener('pointermove', update);
        panel.addEventListener('lostpointercapture', () => panel.removeEventListener('pointermove', update), { once: true });
    }, true);
    applyMobileView();
}

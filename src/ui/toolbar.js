import { $, TFS, PANE, store } from '../core/bootstrap.js';
import { state, SAVED_TIMEFRAME_KEY } from '../core/state.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
/* ---------- Toolbar ---------- */
$('tfs').innerHTML = Object.keys(TFS).map(t => `<button data-t="${t}" class="${TFS[t] === state.tf ? 'on' : ''}">${t}</button>`).join('');
/* Phones: one timeframe button (shows the active timeframe) that opens a picker with every timeframe. */
export const btnTf = $('btnTf'), tfMenu = $('tfmenu');
const tfName = () => Object.keys(TFS).find(k => TFS[k] === state.tf) || state.tf;
/* Rebuild the compact picker from the same TFS registry as the desktop buttons, avoiding two timeframe lists. */
function syncTfUi() {
    const n = tfName();
    [...$('tfs').children].forEach(b => b.classList.toggle('on', b.dataset.t === n));
    btnTf.setAttribute('aria-label', `Timeframe: ${n}`);
    btnTf.title = `Timeframe: ${n}`;
    btnTf.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/></svg>';
    tfMenu.innerHTML = Object.keys(TFS).map(t => `<button type="button" role="menuitemradio" data-t="${t}" aria-checked="${t === n}" class="${t === n ? 'on' : ''}">${t}</button>`).join('');
}
function closeTfMenu() { tfMenu.hidden = true; btnTf.setAttribute('aria-expanded', 'false'); }
/* The main page persists the choice for iframe panes; each chart then reloads its own data through the shared event contract. */
export function pickTf(t) {
    if (!t || TFS[t] === state.tf) return;
    state.tf = TFS[t];
    if (!PANE)
        store.set(SAVED_TIMEFRAME_KEY, state.tf); /* writing it is what tells the panes (storage event) to follow */
    syncTfUi();
    // Keep the active timeframe visible in the horizontally scrollable toolbar.
    $('tfs').querySelector('button.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
    appEvents.emit(APP_EVENTS.TIMEFRAME_CHANGED, { tf: state.tf }); /* data resets and reloads, chart redraws its header */
}
$('tfs').onclick = e => pickTf(e.target.dataset.t);
tfMenu.onclick = e => { const b = e.target.closest('button[data-t]'); if (!b) return; closeTfMenu(); pickTf(b.dataset.t); };
btnTf.onclick = e => {
    e.stopPropagation();
    if (!tfMenu.hidden) return closeTfMenu();
    const r = btnTf.getBoundingClientRect();
    tfMenu.hidden = false;
    tfMenu.style.top = Math.round(r.bottom + 6) + 'px';
    tfMenu.style.left = Math.max(6, Math.min(Math.round(r.left), innerWidth - tfMenu.offsetWidth - 6)) + 'px';
    btnTf.setAttribute('aria-expanded', 'true');
};
document.addEventListener('pointerdown', e => { if (!tfMenu.hidden && !tfMenu.contains(e.target) && !btnTf.contains(e.target)) closeTfMenu(); }, true);
addEventListener('keydown', e => { if (e.key === 'Escape') closeTfMenu(); });
addEventListener('resize', closeTfMenu);
syncTfUi();

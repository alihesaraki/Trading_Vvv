import { KEYS, store } from '../core/bootstrap.js';
import { alertPanel, btnAlert } from './panel-elements.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
import { renderAlertLines } from './alert-chart-lines.js';
import { renderAlertPanel } from './alert-rows.js';
import { state } from '../core/state.js';
import { pendingAlerts, alertListeners } from './alert-state.js';
import { isDrawingAlert, isIndicatorAlert } from './alert-storage.js';
import { alertSummaryText } from './alert-common.js';
import { openAlertDialog, ALERT_DIALOG_ID } from './alert-dialog.js';

/* Close alert panel when another modal panel opens */
appEvents.on(APP_EVENTS.MODAL_PANEL_OPENED, ({ panelType }) => {
    if (panelType !== 'alert' && !alertPanel.hidden) {
        closeAlertPanel();
    }
});
/* ---------- Drag: move the panel by its header; the position is remembered and kept inside the viewport ---------- */
const ALERT_POS_KEY = KEYS.alertPanelPos, ALERT_PANEL_MARGIN = 8, ALERT_PANEL_MIN_VISIBLE_PX = 48;
function placeAlertPanel(left, top) {
    const r = alertPanel.getBoundingClientRect();
    const x = Math.min(Math.max(left, ALERT_PANEL_MARGIN), Math.max(ALERT_PANEL_MARGIN, innerWidth - r.width - ALERT_PANEL_MARGIN));
    const y = Math.min(Math.max(top, ALERT_PANEL_MARGIN), Math.max(ALERT_PANEL_MARGIN, innerHeight - ALERT_PANEL_MIN_VISIBLE_PX));
    alertPanel.classList.add('al-moved'); /* switches off the default (button-anchored / mobile sheet) placement */
    alertPanel.style.left = x + 'px'; alertPanel.style.top = y + 'px';
    return { left: x, top: y };
}
/* Narrow screens use the CSS sheet placement; wider ones centre the panel over the chart area. */
const ALERT_DESKTOP_MIN_WIDTH = 743;
function centerAlertPanelOverChart() {
    const chartArea = document.getElementById('main');
    if (!chartArea || innerWidth <= ALERT_DESKTOP_MIN_WIDTH) return;
    const area = chartArea.getBoundingClientRect(), panel = alertPanel.getBoundingClientRect();
    placeAlertPanel(area.left + (area.width - panel.width) / 2, area.top + (area.height - panel.height) / 2);
}
/* A position the user dragged to wins; with none saved the panel opens centred over the chart (not stored, so it re-centres each time). */
function restoreAlertPanelPosition() {
    const pos = store.get(ALERT_POS_KEY, null);
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) placeAlertPanel(pos.left, pos.top);
    else centerAlertPanelOverChart();
}
alertPanel.addEventListener('pointerdown', e => {
    const head = e.target.closest('.al-tabs');
    /* The narrow grip area at the top of the tabs is the drag handle; tab buttons remain clickable. */
    if (!head || e.target.closest('button') || e.button > 0 || e.isPrimary === false) return;
    e.preventDefault();
    const r = alertPanel.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    let last = null;
    const move = ev => { last = placeAlertPanel(ev.clientX - dx, ev.clientY - dy); };
    const stop = () => {
        removeEventListener('pointermove', move); removeEventListener('pointerup', stop); removeEventListener('pointercancel', stop);
        alertPanel.classList.remove('al-dragging');
        if (last) store.set(ALERT_POS_KEY, last);
    };
    alertPanel.classList.add('al-dragging');
    addEventListener('pointermove', move); addEventListener('pointerup', stop); addEventListener('pointercancel', stop);
});
addEventListener('resize', () => { if (!alertPanel.hidden && alertPanel.classList.contains('al-moved')) { const r = alertPanel.getBoundingClientRect(); placeAlertPanel(r.left, r.top); } });

function openAlertPanel() {
    alertPanel.hidden = false;
    btnAlert.setAttribute('aria-expanded', 'true');
    appEvents.emit(APP_EVENTS.MODAL_PANEL_OPENED, { panelType: 'alert' });
    renderAlertPanel();
    /* Measure only after showing/rendering; hidden panels report a zero-sized rect. */
    restoreAlertPanelPosition();
}
export function closeAlertPanel() {
    alertPanel.hidden = true;
    btnAlert.setAttribute('aria-expanded', 'false');
}
btnAlert.onclick = () => (alertPanel.hidden ? openAlertPanel() : closeAlertPanel());
window.openAlertManager = openAlertPanel;
window.getDrawingAlertSummaries = (drawingId, symbol = state.sym) => pendingAlerts().filter(a => isDrawingAlert(a) && a.drawingId === drawingId && a.s === symbol).map(a => ({ id: a.id, symbol: a.s, summary: alertSummaryText(a), status: a.paused ? 'Paused' : 'Active' }));
window.getIndicatorAlertSummaries = (indicator, settings) => pendingAlerts().filter(a => isIndicatorAlert(a) && a.indicator === indicator && JSON.stringify(a.settings || {}) === JSON.stringify(settings || {})).map(a => ({ id: a.id, symbol: a.s, summary: alertSummaryText(a), status: a.paused ? 'Paused' : 'Active', interval: a.interval }));
/* On macOS, Option+A types "å", so e.key is not "a": the physical key (e.code) is matched too. e.key stays accepted so layouts
   where Alt+A already worked (e.g. AZERTY) keep working. */
const isOpenAlertDialogShortcut = e => e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyA' || e.key.toLowerCase() === 'a');
addEventListener('keydown', e => { if (isOpenAlertDialogShortcut(e) && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) { e.preventDefault(); openAlertDialog(); } });
addEventListener('keydown', e => { if (e.key === 'Escape' && !alertPanel.hidden) { closeAlertPanel(); btnAlert.focus(); } });
document.addEventListener('pointerdown', e => {
    if (alertPanel.hidden || !e.isTrusted) return; /* a script-made click (the export download link) is not the person clicking outside */
    /* A control can re-render the panel during its click handler, detaching the original target
       before this document listener runs. composedPath() still identifies that click as internal. */
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const insideDialog = path.some(node => node && node.id === ALERT_DIALOG_ID);
    if (path.includes(alertPanel) || alertPanel.contains(e.target) || btnAlert.contains(e.target) || insideDialog) return;
    closeAlertPanel();
}, true);
/* many changes in one tick (a burst of triggers, a bulk action) redraw once, on the next frame */
let alertUiRefreshFrame = 0;
alertListeners.push(() => {
    if (alertUiRefreshFrame) return;
    alertUiRefreshFrame = requestAnimationFrame(() => { alertUiRefreshFrame = 0; renderAlertLines(); renderAlertPanel(); window.dispatchEvent(new Event('alerts-ui-updated')); });
});
addEventListener('tzchange', renderAlertPanel);
appEvents.on(APP_EVENTS.APP_START, renderAlertPanel);

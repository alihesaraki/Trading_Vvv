import { state } from '../core/state.js';
import { renderAlertPanel } from './alert-rows.js';
import { alertEl, alertToolButton, alertTextButton } from './alert-common.js';
import { ALERT_SORTS, ALERT_STATUS_FILTERS, ALERT_GROUP_KEY, reportAlertResult, downloadAlertsFile, pickAlertsFile, clearActiveAlertsWithUndo } from './alert-panel-state.js';
import { store } from '../core/bootstrap.js';
import { activeAlerts, pausedAlerts } from './alert-state.js';
import { pauseAllAlerts, resumeAllAlerts, clearAlertLog } from './alert-actions.js';
import { alertPanel, btnAlert } from './alert-chart-lines.js';
import { openAlertDialog } from './alert-dialog.js';
import { inboxCount, markAlertInboxRead } from './alert-notify.js';
import { alertLogEntries } from './alert-log.js';
import { askConfirm } from '../ui/confirm-dialog.js';
import { closeAlertPanel } from './alert-panel-drag.js';
/* ---------- Toolbar ---------- */
/* At most one dropdown (filter / sort / more) is open: alertMenuOpen holds its name, '' means none. Opening one redraws the panel. */
function toggleAlertMenu(name) { state.alertMenuOpen = state.alertMenuOpen === name ? '' : name; renderAlertPanel(); }
if (!document.documentElement.dataset.alertOutsideMenuBound) {
    document.documentElement.dataset.alertOutsideMenuBound = '1';
    document.addEventListener('pointerdown', event => {
        if (!state.alertMenuOpen) return;
        if (event.target.closest('.al-menu-anchor')) return;
        if (event.target.closest('#alertPanel')) { state.alertMenuOpen = ''; renderAlertPanel(); return; }
        state.alertMenuOpen = '';
        renderAlertPanel();
    }, true);
}
function alertMenuAnchor(name, label, icon) {
    const wrap = alertEl('div', 'al-menu-anchor');
    wrap.append(alertToolButton(label, icon, () => toggleAlertMenu(name), state.alertMenuOpen === name));
    return wrap;
}
function buildSortMenu() {
    const menu = alertEl('div', 'al-sort-menu'); menu.setAttribute('role', 'menu');
    let previousSortKey = null;
    for (const [value, glyph, label] of ALERT_SORTS) {
        const sortKey = value.split('-')[0]; /* '<key>-<asc|desc>': a new key starts a new group */
        const startsGroup = previousSortKey !== null && sortKey !== previousSortKey;
        previousSortKey = sortKey;
        const b = alertEl('button', 'al-sort-option' + (startsGroup ? ' al-sort-group-start' : '') + (state.alertSort === value ? ' chosen' : ''));
        b.type = 'button'; b.setAttribute('role', 'menuitemradio'); b.setAttribute('aria-checked', String(state.alertSort === value));
        b.append(alertEl('span', 'al-sort-glyph', glyph), alertEl('span', '', label));
        b.onclick = () => { state.alertSort = value; state.alertMenuOpen = ''; renderAlertPanel(); };
        menu.append(b);
    }
    return menu;
}
function buildFilterMenu() {
    const menu = alertEl('div', 'al-more-menu al-filter-menu'); menu.setAttribute('role', 'menu');
    for (const [value, label] of ALERT_STATUS_FILTERS) {
        const b = alertEl('button', 'al-menu-check' + (state.alertStatusFilter === value ? ' chosen' : ''), label);
        b.type = 'button'; b.setAttribute('role', 'menuitemradio'); b.setAttribute('aria-checked', String(state.alertStatusFilter === value));
        b.onclick = () => { state.alertStatusFilter = value; state.alertMenuOpen = ''; renderAlertPanel(); };
        menu.append(b);
    }
    const group = alertEl('button', 'al-menu-check al-menu-separated' + (state.alertGroupBySymbol ? ' chosen' : ''), 'Group by symbol');
    group.type = 'button'; group.setAttribute('role', 'menuitemcheckbox'); group.setAttribute('aria-checked', String(state.alertGroupBySymbol));
    group.onclick = () => { state.alertGroupBySymbol = !state.alertGroupBySymbol; store.set(ALERT_GROUP_KEY, state.alertGroupBySymbol); state.alertMenuOpen = ''; renderAlertPanel(); };
    menu.append(group);
    return menu;
}
/* Bulk actions; items are disabled (not hidden) when they would do nothing. The Inbox tab has no bulk actions. */
function buildMoreMenu(pending) {
    const menu = alertEl('div', 'al-more-menu');
    const item = (label, enabled, action, separated = false) => {
        const b = alertTextButton(separated ? 'al-menu-separated' : '', label, () => { state.alertMenuOpen = ''; action(); renderAlertPanel(); });
        b.disabled = !enabled;
        menu.append(b);
    };
    if (state.alertTab === 'log') return menu;
    item('Stop all alerts', activeAlerts().length > 0, () => reportAlertResult(pauseAllAlerts()));
    item('Restart all alerts', pausedAlerts().length > 0, () => reportAlertResult(resumeAllAlerts()));
    item('Export alerts', pending.length > 0, downloadAlertsFile, true);
    item('Import alerts', true, pickAlertsFile);
    item('Remove all alerts', pending.length > 0, clearActiveAlertsWithUndo, true);
    return menu;
}
/* The whole panel is rebuilt on each keystroke, so focus and caret are restored on the new input afterwards */
function buildSearch() {
    const wrap = alertEl('div', 'al-search-wrap' + (state.alertSearchOpen ? ' expanded' : ''));
    const input = alertEl('input', 'al-search');
    input.type = 'search'; input.placeholder = 'Search'; input.value = state.alertSearch; input.setAttribute('aria-label', 'Search alerts');
    input.oninput = () => { state.alertSearch = input.value; const pos = input.selectionStart; renderAlertPanel(); const next = alertPanel.querySelector('.al-search'); next?.focus(); next?.setSelectionRange(pos, pos); };
    input.onkeydown = e => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        if (state.alertSearch) state.alertSearch = ''; else state.alertSearchOpen = false;
        renderAlertPanel();
    };
    const button = alertToolButton('Search', 'search', () => { state.alertSearchOpen = !state.alertSearchOpen; renderAlertPanel(); if (state.alertSearchOpen) alertPanel.querySelector('.al-search')?.focus(); }, state.alertSearchOpen);
    wrap.append(button, input);
    return wrap;
}
/* Contents depend on the active tab: Alerts = create / search / filter / sort / more; Inbox = mark read / clear / search */
export function buildToolbar(pending) {
    const toolbar = alertEl('div', 'al-toolbar');
    if (state.alertTab === 'alerts') toolbar.append(alertTextButton('al-create-quick', '＋ Create alert', () => openAlertDialog()));
    else {
        if (inboxCount()) toolbar.append(alertTextButton('al-mark-read', 'Mark all read', () => {markAlertInboxRead(); renderAlertPanel();}));
        const clear = alertTextButton('al-clear-log', 'Clear logs', () => { if (alertLogEntries().length) askConfirm('Clear all alert logs?', () => { reportAlertResult(clearAlertLog()); renderAlertPanel(); }, { title: 'Clear logs', okLabel: 'Clear' }); });
        clear.disabled = alertLogEntries().length === 0;
        toolbar.append(clear);
    }
    toolbar.append(alertEl('span', 'al-toolbar-spacer'), buildSearch());
    if (state.alertTab === 'alerts') {
        const filterWrap = alertMenuAnchor('filter', 'Filter and group', 'filter'), sortWrap = alertMenuAnchor('sort', 'Sort alerts', 'sort');
        if (state.alertMenuOpen === 'filter') filterWrap.append(buildFilterMenu());
        if (state.alertMenuOpen === 'sort') sortWrap.append(buildSortMenu());
        toolbar.append(filterWrap, sortWrap);
    }
    if (state.alertTab === 'alerts') {
        const moreWrap = alertMenuAnchor('more', 'More actions', 'more');
        if (state.alertMenuOpen === 'more') moreWrap.append(buildMoreMenu(pending));
        toolbar.append(moreWrap);
    }
    return toolbar;
}
export function buildTabs() {
    const tabs = alertEl('div', 'al-tabs');
    for (const [id, label] of [['alerts', 'Alerts'], ['log', inboxCount() ? `Inbox (${inboxCount()})` : 'Inbox']]) {
        const b = alertEl('button', 'al-tab' + (state.alertTab === id ? ' selected' : ''), label);
        b.type = 'button'; b.setAttribute('aria-pressed', String(state.alertTab === id));
        b.onclick = () => { if (id === state.alertTab) return; state.alertTab = id; state.alertMenuOpen = ''; renderAlertPanel(); };
        tabs.append(b);
    }
    tabs.append(alertToolButton('Close alerts', 'close', () => { closeAlertPanel(); btnAlert.focus(); }));
    return tabs;
}


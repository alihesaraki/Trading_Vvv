import { isIndicatorAlert, isDrawingAlert, isPriceAlert } from './alert-storage.js';
import { ALERT_TRIGGER_LABELS, hasCandleWindow, isMovingCondition, isUsablePrice } from './alert-conditions.js';
import { alertTimeText, alertEl, alertTextButton, alertOpenSymbol, alertSummaryText } from './alert-common.js';
import { reportAlertResult, deleteAlertWithUndo, deleteWatchlistWithUndo, sortAlertRows, alertMatchesSearch, alertMatchesStatus, ALERT_STATUS_FILTERS, logEntryMatchesSearch } from './alert-panel-state.js';
import { parseAlertPrice, livePrice } from './alert-normalize.js';
import { updateAlertLevel, resumeAlert, pauseAlert, setWatchlistPaused, restartAlert, removeAlertLogEntry } from './alert-actions.js';
import { showAlertToast, inboxEntries } from './alert-notify.js';
import { missingMarketSymbol } from '../data/ticker-data.js';
import { indicatorStatus } from './alert-indicator.js';
import { openAlertDialog } from './alert-dialog.js';
import { state } from '../core/state.js';
import { alertPriceText, pendingAlerts } from './alert-state.js';
import { alertPanel } from './alert-chart-lines.js';
import { buildTabs, buildToolbar } from './alert-toolbar.js';
/* ---------- Rows ---------- */
/* Value of the data-dir styling hook (the coloured rail on the row): up/down for price alerts, otherwise the alert kind */
const alertDirection = a => (isIndicatorAlert(a) ? 'signal' : isDrawingAlert(a) ? 'drawing' : a.dir);
function alertMetaText(a) {
    const parts = [ALERT_TRIGGER_LABELS[a.trigger || 'once']];
    if (hasCandleWindow(a)) parts.push(`${a.candles} × ${a.candleInterval}`);
    if (isIndicatorAlert(a)) parts.unshift(a.interval);
    return parts.join(' · ');
}
/* One alert row. Plain price levels (not moving, not paused) can be edited in place with a double-click; Enter or blur saves, Escape cancels. */
function buildAlertRow(a) {
    const li = alertEl('li', 'al-alert-row');
    li.dataset.dir = alertDirection(a); li.dataset.state = a.paused ? 'paused' : 'active'; /* styling hooks: direction rail */
    const main = alertEl('div', 'al-row-main');
    const symbolButton = alertTextButton('al-sym', a.s, () => alertOpenSymbol(a.s));
    const kindLabel = isIndicatorAlert(a) ? 'Indicator' : isDrawingAlert(a) ? 'Drawing' : 'Price';
    const level = alertEl('span', 'al-lvl', alertSummaryText(a));
    level.title = level.textContent;
    if (isPriceAlert(a) && !isMovingCondition(a.condition) && !a.paused) {
        level.title += ' · Double-click to edit';
        level.addEventListener('dblclick', () => {
            const input = alertEl('input', 'al-inline-price'); input.type = 'text'; input.inputMode = 'decimal'; input.value = String(a.price); input.setAttribute('aria-label', 'New alert price');
            level.replaceWith(input); input.focus(); input.select();
            const finish = save => {
                if (!input.isConnected) return;
                if (save) { const value = parseAlertPrice(input.value); const result = Number.isFinite(value) ? updateAlertLevel(a.id, 'price', value) : { ok:false, error:'Enter a valid price.' }; if (!result.ok) showAlertToast(result.error); }
                renderAlertPanel();
            };
            input.addEventListener('keydown', e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
            input.addEventListener('blur', () => finish(true), { once:true });
        });
    }
    const status = a.paused ? 'Paused' : missingMarketSymbol(a.s) ? 'Delisted' : !isUsablePrice(livePrice(a.s)) ? 'Awaiting price' : indicatorStatus(a) || 'Active';
    main.append(symbolButton, level, alertEl('span', 'al-kind', kindLabel), alertEl('span', 'al-status ' + (status === 'Active' ? 'active' : 'paused'), status));
    li.append(main);
    if (a.title) li.append(alertEl('div', 'al-title', a.title));
    const meta = alertEl('div', 'al-meta', alertMetaText(a));
    meta.title = `${meta.textContent} · Created ${alertTimeText(a.created)}`;
    li.append(meta);
    const actions = alertEl('div', 'al-actions');
    actions.append(
        alertTextButton('', a.paused ? 'Resume' : 'Pause', () => reportAlertResult(a.paused ? resumeAlert(a.id) : pauseAlert(a.id))),
        alertTextButton('', 'Edit', () => openAlertDialog({ alert: a })),
        alertTextButton('al-del', 'Delete', () => deleteAlertWithUndo(a.id)),
    );
    li.append(actions);
    return li;
}
/* Row DOM is reused while its signature (everything the row displays) is unchanged, so a live price tick does not rebuild
   every row; a row being edited inline is never replaced. */
const panelRowCache = new Map();
function cachedRow(key, signature, build) {
    const prior = panelRowCache.get(key);
    if (prior && prior.signature === signature && !prior.node.querySelector('.al-inline-price')) return prior.node;
    const node = build(); panelRowCache.set(key, {signature,node}); return node;
}
/* Collapse only siblings created by the same watchlist operation, before counting or paging. */
export function watchlistPanelRows(pending) {
    const groups = new Map(), rows = [];
    for (const a of pending) {
        if (!a.watchlistId) { rows.push(a); continue; }
        let row = groups.get(a.watchlistId);
        if (!row) {
            row = { ...a, s: 'Entire watchlist', members: [], paused: true };
            rows.push(row); groups.set(a.watchlistId, row);
        }
        row.members.push(a); row.paused &&= !!a.paused;
        row.lastTriggered = Math.max(row.lastTriggered || 0, a.lastTriggered || 0);
    }
    return rows;
}
/* Alerts made for a whole watchlist in one operation are shown as one row (see watchlistPanelRows); Pause/Delete act on all members */
function watchlistRow(a) {
    const li = alertEl('li', 'al-alert-row'), main = alertEl('div', 'al-row-main'), actions = alertEl('div', 'al-actions');
    li.dataset.dir = alertDirection(a); li.dataset.state = a.paused ? 'paused' : 'active';
    main.append(alertEl('span', 'al-sym', a.s), alertEl('span', 'al-lvl', alertSummaryText(a)), alertEl('span', 'al-status', `${a.members.length} symbols`));
    actions.append(alertTextButton('', a.paused ? 'Resume' : 'Pause', () => reportAlertResult(setWatchlistPaused(a.watchlistId, !a.paused))),
        alertTextButton('al-del', 'Delete', () => deleteWatchlistWithUndo(a.watchlistId)));
    li.append(main); if (a.title) li.append(alertEl('div', 'al-title', a.title));
    li.append(alertEl('div', 'al-meta', [a.paused ? 'Paused' : 'Active', a.interval, ALERT_TRIGGER_LABELS[a.trigger || 'once']].filter(Boolean).join(' · ')), actions);
    return li;
}
function alertPanelRow(a) {
    if (a.members) return watchlistRow(a);
    const signature = JSON.stringify([a, missingMarketSymbol(a.s), isUsablePrice(livePrice(a.s)), indicatorStatus(a), state.map[a.s]?.dec]);
    return cachedRow('a:'+a.id, signature, () => buildAlertRow(a));
}
/* Inbox row: the text was fixed when the event was written. "Restart" only appears while the owning alert is still stopped. */
function buildLogRow(entry) {
    const li = alertEl('li', 'al-alert-row');
    const owner = state.alerts.find(a => a.id === entry.alertId);
    const outcome = { missed: 'Missed', expired: 'Expired', drawing_removed: 'Stopped' }[entry.reason] || 'Triggered';
    li.dataset.dir = owner ? alertDirection(owner) : 'signal'; li.dataset.state = 'log';
    const main = alertEl('div', 'al-row-main');
    main.append(alertTextButton('al-sym', entry.s, () => alertOpenSymbol(entry.s)), alertEl('span', 'al-lvl al-log-text', entry.text),
        alertEl('span', 'al-status ' + (entry.reason === 'triggered' ? 'triggered' : 'paused'), outcome));
    const hit = Number.isFinite(entry.hit) ? `${alertPriceText(entry.s, entry.hit)} · ` : '';
    const actions = alertEl('div', 'al-actions');
    if (owner && owner.fired) actions.append(alertTextButton('', 'Restart', () => reportAlertResult(restartAlert(owner.id))));
    actions.append(alertTextButton('al-del', 'Remove', () => reportAlertResult(removeAlertLogEntry(entry.id))));
    li.append(main, alertEl('div', 'al-meta', hit + alertTimeText(entry.time)), actions);
    return li;
}
function sectionHead(label, count) {
    const head = alertEl('div', 'al-section-head');
    head.append(alertEl('span', '', label), alertEl('span', 'al-count', String(count)));
    return head;
}
function emptyState(title, hint, withButton) {
    const empty = alertEl('div', 'al-empty-state');
    empty.append(alertEl('div', 'al-empty-title', title), alertEl('p', '', hint));
    if (withButton) empty.append(alertTextButton('al-empty-create', 'Create alert', () => openAlertDialog()));
    return empty;
}
function buildQuickFilters(pending) {
    const wrap = alertEl('div', 'al-quick-filters');
    const counts = { all: pending.length, active: pending.filter(a => !a.paused).length, paused: pending.filter(a => a.paused).length };
    for (const [id, label] of [['all', 'All'], ['active', 'Active'], ['paused', 'Paused']]) {
        const b = alertTextButton('al-filter-chip' + (state.alertStatusFilter === id ? ' on' : ''), `${label} ${counts[id]}`, () => { state.alertStatusFilter = id; renderAlertPanel(); });
        b.setAttribute('aria-pressed', String(state.alertStatusFilter === id)); wrap.append(b);
    }
    return wrap;
}
const pageOffsets = { alerts: 0, log: 0 };
/* Pages of 50 rows; the offset is clamped so deleting rows can never leave the user on an empty page */
function pageRows(content, rows, key) {
    const size = 50, start = pageOffsets[key] = Math.min(pageOffsets[key], Math.floor((rows.length - 1) / size) * size);
    if (rows.length > size) {
        const nav = alertEl('nav', 'al-actions'); nav.setAttribute('aria-label', 'Result pages');
        for (const [label, offset] of [['Previous', start - size], ['Next', start + size]]) {
            const button = alertTextButton('', label, () => { pageOffsets[key] = offset; renderAlertPanel(); alertPanel.querySelector('[aria-label="Result pages"]')?.focus(); });
            button.disabled = offset < 0 || offset >= rows.length; nav.append(button);
        }
        nav.tabIndex = -1; nav.append(`${start + 1}–${Math.min(start + size, rows.length)} / ${rows.length}`); content.append(nav);
    }
    return rows.slice(start, start + size);
}
function buildAlertsContent(pending) {
    const content = alertEl('div', 'al-content');
    content.append(buildQuickFilters(pending));
    const rows = sortAlertRows(pending.filter(a => alertMatchesSearch(a) || a.members?.some(alertMatchesSearch)).filter(alertMatchesStatus));
    if (!rows.length) { content.append(emptyState(pending.length ? 'No matching alerts' : 'No alerts created yet.', pending.length ? 'Change the search or the filter.' : 'Create your first alert to get started.', !pending.length)); return content; }
    const visible = pageRows(content, rows, 'alerts');
    if (!state.alertGroupBySymbol) {
        const list = alertEl('ul', 'al-list');
        list.append(...visible.map(alertPanelRow));
        content.append(sectionHead(state.alertStatusFilter === 'all' ? 'Active' : ALERT_STATUS_FILTERS.find(f => f[0] === state.alertStatusFilter)[1], rows.length), list);
        return content;
    }
    for (const symbol of [...new Set(visible.map(a => a.s))].sort()) {
        const group = visible.filter(a => a.s === symbol), list = alertEl('ul', 'al-list');
        list.append(...group.map(alertPanelRow));
        content.append(sectionHead(symbol, group.length), list);
    }
    return content;
}
function buildLogContent() {
    const content = alertEl('div', 'al-content');
    const entries = inboxEntries().filter(logEntryMatchesSearch);
    if (!entries.length) { content.append(emptyState('No alert history yet.', 'Triggered alerts will appear here.', false)); return content; }
    const list = alertEl('ul', 'al-list al-fired');
    list.append(...pageRows(content, entries, 'log').map(buildLogRow));
    content.append(sectionHead('Log', entries.length), list);
    return content;
}

/* Full panel redraw. A closed panel is not drawn at all (and its row cache is dropped), so alert changes cost nothing while it is hidden. */
export function renderAlertPanel() {
    const pending = pendingAlerts();
    if (alertPanel.hidden) { panelRowCache.clear(); return; }
    alertPanel.replaceChildren(buildTabs(), buildToolbar(pending), state.alertTab === 'alerts' ? buildAlertsContent(watchlistPanelRows(pending)) : buildLogContent());
    for (const [key, entry] of panelRowCache) if (!entry.node.isConnected) panelRowCache.delete(key);
}


import { $, PANE, store } from '../core/bootstrap.js';
import { activeAlerts, pendingAlerts, alertPriceText } from './alert-state.js';
import { state } from '../core/state.js';
import { isPriceAlert, isDrawingAlert, DRAWINGS_KEY_PREFIX } from './alert-storage.js';
import { alertChartLevels, isDrawingAlertable, drawingAlertConditions } from './alert-conditions.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
import { series, chart } from '../chart/chart.js';
import { findAlertDrawing, alertableDrawings } from './alert-indicator.js';
import { removeAlerts, removeAlert, updateAlertPrice } from './alert-actions.js';
import { showAlertToast } from './alert-notify.js';
import { renderAlertPanel } from './alert-rows.js';
import { addDrawingAlert, parseAlertPrice, addAlert } from './alert-normalize.js';
/* ---------- Alerts UI: bell button, manager panel, chart price lines ----------
   Top-bar bell with a badge (pending alert count) and a small draggable panel: Alerts tab (search, filter, sort, group by symbol,
   pause / edit / delete per row, stop-all / restart-all, export / import) and Log tab (every notification, restart).
   Creating and editing happen in alert-dialog.js; notifications in alert-notify.js; data and evaluation in alert-state.js, alert-eval.js and alert-log.js.
   Dashed price lines show active price alerts, each with a small bell badge at the left end of the line (drawings that carry an alert get one too; clicking a drawing's bell removes its alert,
   and the drawing toolbar's bell toggles it). Hovering a price alert line shows only a delete icon, centred on the line like TradingView.
   Right-click on the chart -> "Add alert at <price>" creates a quick price alert (context-menu.js calls quickPriceAlertAt). */
export { btnAlert, alertPanel } from './panel-elements.js';

/* ---------- Price lines on the chart (every page, so multi-chart panes show them too) ---------- */
const ALERT_LINE_COLOR = '#f0b90b', ALERT_LINE_HIT_PX = 9, ALERT_LINE_DASHED = 2;
const alertLines = new Map();
let alertLinesSig = '';
/* [{ id, field, price, label }] for the active price alerts of the chart's symbol */
/* alertLineDrag = { id, field, price, startY, moved } while a line is being dragged; its level shows the dragged price until the pointer is released */
let alertLineDrag = null;
const chartAlertLevels = () => activeAlerts().filter(a => a.s === state.sym && isPriceAlert(a))
    .flatMap(a => alertChartLevels(a).map(level => ({ id: a.id, field: level.field, price: alertLineDrag && alertLineDrag.moved && alertLineDrag.id === a.id && alertLineDrag.field === level.field ? alertLineDrag.price : level.price, label: level.label })));
appEvents.on(APP_EVENTS.HEADER_UPDATED, () => renderAlertLines());
export function renderAlertLines() {
    const levels = chartAlertLevels();
    const sig = state.sym + '|' + levels.map(l => `${l.id}:${l.field}:${l.price}`).join(',');
    scheduleAlertBadges();
    if (sig === alertLinesSig) return;
    alertLinesSig = sig;
    const live = new Set();
    for (const level of levels) {
        const key = `${level.id}:${level.field}`, entry = alertLines.get(key);
        live.add(key);
        if (!entry) alertLines.set(key, { price: level.price, line: series.createPriceLine({ price: level.price, color: ALERT_LINE_COLOR, lineWidth: 1, lineStyle: ALERT_LINE_DASHED, axisLabelVisible: false, title: '' }) });
        else if (entry.price !== level.price) { entry.line.applyOptions({ price: level.price }); entry.price = level.price; }
    }
    for (const [key, entry] of alertLines) if (!live.has(key)) { series.removePriceLine(entry.line); alertLines.delete(key); }
}

/* ---------- Bell badges: every line that carries an active alert shows a small bell at its left end ----------
   One DOM badge per alert level (price alerts) and per drawing alert, kept on the line by a frame loop that runs only while there is
   something to show. Price-alert bells never take pointer events (the hover delete icon owns that line). A drawing's bell is a button:
   clicking it removes the alert, the same toggle the drawing toolbar's bell offers. */
const ALERT_BADGE_SVG = '<svg viewBox="0 0 16 16" width="11" height="11" focusable="false" aria-hidden="true"><path d="M8 2.1a3.6 3.6 0 0 0-3.6 3.6c0 2.4-1.2 3.3-1.2 4h9.6c0-.7-1.2-1.6-1.2-4A3.6 3.6 0 0 0 8 2.1ZM6.6 11.2a1.5 1.5 0 0 0 2.8 0" fill="currentColor"/></svg>';
const ALERT_BADGE_SIZE_PX = 18, ALERT_BADGE_EDGE_PX = 6;
const alertBadges = new Map();
let alertBadgeFrame = 0;
const clampAlertBadgeX = (x, width) => Math.round(Math.max(ALERT_BADGE_EDGE_PX, Math.min(x, width - ALERT_BADGE_SIZE_PX - ALERT_BADGE_EDGE_PX)));
/* A locked drawing shows a very small lock at the left end of its line, in the same row as its bell (when it has an alert too).
   The lock sits first (left-most) and the bell follows it, so the two never overlap. */
const LOCK_BADGE_SIZE_PX = 14, BADGE_GAP_PX = 3, LOCK_BADGE_SCAN_MS = 1000;
const LOCK_BADGE_SVG = '<svg viewBox="0 0 16 16" width="9" height="9" focusable="false" aria-hidden="true"><path d="M5 7V5.2a3 3 0 0 1 6 0V7M3.8 7h8.4c.4 0 .8.4.8.8v5.4c0 .4-.4.8-.8.8H3.8c-.4 0-.8-.4-.8-.8V7.8c0-.4.4-.8.8-.8Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const lockedCache = { symbol: '', at: -Infinity, items: [] };
/* Locked, visible drawings of the chart's symbol, read from their own storage (rescanned at most once per LOCK_BADGE_SCAN_MS or after a save). */
function lockedDrawings() {
    const now = performance.now();
    if (lockedCache.symbol === state.sym && now - lockedCache.at < LOCK_BADGE_SCAN_MS) return lockedCache.items;
    const raw = store.get(DRAWINGS_KEY_PREFIX + state.sym, []);
    lockedCache.items = Array.isArray(raw) ? raw.filter(d => d && d.locked && !d.hidden && typeof d.id === 'string' && Array.isArray(d.points) && d.points.length) : [];
    lockedCache.symbol = state.sym; lockedCache.at = now;
    return lockedCache.items;
}
/* The drawings store announces every save, so a lock or unlock shows up at once instead of at the next rescan. */
window.addEventListener('tv:drawings-saved', () => { lockedCache.at = -Infinity; scheduleAlertBadges(); });

/* Where a drawing's badges go: y is the line's height; left is its left-most x (null for a horizontal line, which starts at the chart edge). */
function drawingBadgeAnchor(drawing) {
    const points = Array.isArray(drawing.points) ? drawing.points : [];
    const ys = points.map(p => series.priceToCoordinate(p.price)).filter(v => v != null);
    if (!ys.length) return null;
    const y = ys.reduce((sum, v) => sum + v, 0) / ys.length;
    if (drawing.type === 'hline') return { y, left: null, right: null };
    const xs = points.map(p => chart.timeScale().timeToCoordinate(p.time)).filter(v => v != null);
    return xs.length ? { y, left: Math.min(...xs), right: Math.max(...xs) } : null;
}
/* [{ key, y, x, drawingId?, lock? }] badges to show: y is the line's height and x the badge's left edge, both in chart pixels */
function alertBadgeTargets(width) {
    const out = [];
    for (const level of chartAlertLevels()) { const y = series.priceToCoordinate(level.price); if (y != null) out.push({ key: `p:${level.id}:${level.field}`, y, x: ALERT_BADGE_EDGE_PX, priceText: alertPriceText(state.sym, level.price) }); }
    /* one entry per drawing that needs a badge: { drawing, hasAlert, locked } */
    const entries = new Map();
    for (const a of activeAlerts()) {
        if (a.s !== state.sym || !isDrawingAlert(a) || entries.has(a.drawingId)) continue;
        const drawing = findAlertDrawing(a);
        if (drawing) entries.set(a.drawingId, { drawing, hasAlert: true, locked: false });
    }
    for (const drawing of lockedDrawings()) {
        const entry = entries.get(drawing.id);
        if (entry) entry.locked = true; else entries.set(drawing.id, { drawing, hasAlert: false, locked: true });
    }
    for (const [drawingId, { drawing, hasAlert, locked }] of entries) {
        const anchor = drawingBadgeAnchor(drawing);
        if (!anchor) continue;
        const { y, left, right } = anchor, atEdge = left == null;
        if (!hasAlert && !atEdge && (right < 0 || left > width)) continue; /* a lock never points at a drawing that is out of view */
        const lockWidth = LOCK_BADGE_SIZE_PX + BADGE_GAP_PX;
        /* a horizontal line spans the whole chart, so its left end is the chart edge; any other drawing starts at its left-most point */
        let bellX = atEdge ? ALERT_BADGE_EDGE_PX : clampAlertBadgeX(left - ALERT_BADGE_SIZE_PX - 4, width), lockX = null;
        if (locked) {
            lockX = atEdge ? ALERT_BADGE_EDGE_PX : clampAlertBadgeX(left - (hasAlert ? ALERT_BADGE_SIZE_PX + 4 + lockWidth : LOCK_BADGE_SIZE_PX + 4), width);
            bellX = Math.max(bellX, lockX + lockWidth);
        }
        if (hasAlert) out.push({ key: `d:${drawingId}`, y, x: bellX, drawingId });
        if (locked) out.push({ key: `l:${drawingId}`, y, x: lockX, lock: true });
    }
    return out;
}
function createLockBadge() {
    const el = document.createElement('span');
    el.className = 'al-chart-lock';
    el.innerHTML = LOCK_BADGE_SVG;
    el.title = 'Locked';
    el.setAttribute('aria-hidden', 'true');
    alertChartHost.append(el);
    return el;
}
function createAlertBadge(target) {
    if (target.lock) return createLockBadge();
    const el = document.createElement('span');
    el.className = 'al-chart-bell';
    el.innerHTML = ALERT_BADGE_SVG;
    if (target.priceText) {
        const price = document.createElement('span');
        price.className = 'al-chart-bell-price';
        price.textContent = target.priceText;
        el.append(price);
        el.title = `Price alert at ${target.priceText}`;
        el.setAttribute('aria-label', `Price alert at ${target.priceText}`);
    }
    if (target.drawingId) {
        el.classList.add('is-actionable');
        el.setAttribute('role', 'button'); el.tabIndex = 0;
        el.title = 'Remove alert'; el.setAttribute('aria-label', 'Remove alert from this drawing');
        const toggleOff = event => { event.preventDefault(); event.stopPropagation(); toggleDrawingAlertById(target.drawingId); };
        el.addEventListener('click', toggleOff);
        el.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') toggleOff(event); });
        for (const type of ['pointerdown', 'mousedown', 'dblclick']) el.addEventListener(type, event => event.stopPropagation()); /* the chart must not pan or open Settings under the bell */
    } else {
        el.setAttribute('aria-hidden', 'true');
    }
    alertChartHost.append(el);
    return el;
}
function paintAlertBadges() {
    alertBadgeFrame = 0;
    if (!series || typeof series.priceToCoordinate !== 'function') return;
    const rect = alertChartHost.getBoundingClientRect(), targets = alertBadgeTargets(rect.width), live = new Set();
    for (const t of targets) {
        if (t.y < 0 || t.y > rect.height) continue;
        live.add(t.key);
        let el = alertBadges.get(t.key);
        if (!el) { el = createAlertBadge(t); alertBadges.set(t.key, el); }
        /* Existing badges are reused while a line is dragged. Refresh the
           text on every paint so the displayed price follows the live drag. */
        if (t.priceText) {
            let price = el.querySelector('.al-chart-bell-price');
            if (!price) { price = document.createElement('span'); price.className = 'al-chart-bell-price'; el.append(price); }
            if (price.textContent !== t.priceText) price.textContent = t.priceText;
            el.title = `Price alert at ${t.priceText}`;
            el.setAttribute('aria-label', `Price alert at ${t.priceText}`);
        }
        el.style.transform = `translate(${Math.round(t.x)}px, ${Math.round(t.y - el.offsetHeight / 2)}px)`;
    }
    for (const [key, el] of alertBadges) if (!live.has(key)) { el.remove(); alertBadges.delete(key); }
    if (targets.length) alertBadgeFrame = requestAnimationFrame(paintAlertBadges); /* follow zoom, scroll and price-scale changes */
}
const scheduleAlertBadges = () => { if (!alertBadgeFrame) alertBadgeFrame = requestAnimationFrame(paintAlertBadges); };

/* ---------- Bell toggle on a drawing: an alert exists -> delete it, none exists -> create the drawing's default one ----------
   The default is the first condition the drawing supports (lines: "Crossing", shapes: "Entering") with trigger "Only once";
   the full dialog stays available from the right-click menu and the drawing's Alerts tab. */
const drawingAlertIdsOf = (drawingId, symbol = state.sym) => pendingAlerts().filter(a => isDrawingAlert(a) && a.drawingId === drawingId && a.s === symbol).map(a => a.id);
function toggleDrawingAlertById(drawingId) {
    const ids = drawingAlertIdsOf(drawingId);
    if (!ids.length) return { ok: false, error: 'No alert on this drawing.' };
    const removed = removeAlerts(ids);
    if (!removed.ok) { showAlertToast(removed.error); return removed; }
    renderAlertLines(); renderAlertPanel();
    showAlertToast(ids.length > 1 ? 'Alerts deleted' : 'Alert deleted');
    return { ok: true, active: false };
}
/* -> { ok: true, active } with the drawing's alert state after the click, or { ok: false, error } (already shown as a toast) */
function toggleDrawingAlert(drawing) {
    if (!drawing || !isDrawingAlertable(drawing)) { const error = 'This drawing cannot trigger alerts.'; showAlertToast(error); return { ok: false, error }; }
    if (drawingAlertIdsOf(drawing.id).length) return toggleDrawingAlertById(drawing.id);
    if (PANE) { const error = 'Create drawing alerts from the main chart.'; showAlertToast(error); return { ok: false, error }; }
    const condition = drawingAlertConditions(drawing.type)[0]?.id;
    const stored = alertableDrawings(state.sym).find(d => d.id === drawing.id);
    if (!condition || !stored) { const error = 'This drawing cannot trigger alerts.'; showAlertToast(error); return { ok: false, error }; }
    const created = addDrawingAlert(state.sym, stored, condition, { trigger: 'once' });
    if (!created.ok) { showAlertToast(created.error); return created; }
    renderAlertLines(); renderAlertPanel();
    showAlertToast('Alert added');
    return { ok: true, active: true };
}
window.toggleDrawingAlert = toggleDrawingAlert;
window.hasDrawingAlert = drawing => !!drawing && drawingAlertIdsOf(drawing.id).length > 0;

/* Right-click on the chart -> a quick price alert at the clicked price ("crosses", once; the timeframe is the chart's).
   The context menu stays open while the symbol can still change (Space = next coin), so the menu passes the symbol it was
   opened on: a stale click is refused instead of creating an alert on another coin at this coin's price. */
export function quickPriceAlertAt(rawPrice, menuSymbol = state.sym) {
    if (menuSymbol !== state.sym) {
        const error = `Chart switched to ${state.sym}; no alert added. Try again.`;
        showAlertToast(error);
        return { ok: false, error };
    }
    const level = parseAlertPrice(Number(rawPrice).toFixed(state.map[state.sym] ? state.map[state.sym].dec : 2));
    const result = addAlert(state.sym, level, { condition: 'crossing', trigger: 'once', interval: state.tf });
    if (!result.ok) { showAlertToast(result.error); return result; }
    showAlertToast(`Alert added at ${alertPriceText(state.sym, level)}`);
    return result;
}

/* Chart alert lines can be dragged to a new price. Hovering a line shows a single delete icon, centred on the line (TradingView style). */
const alertChartHost = $('chart');
let alertLineHover = null;
let alertLineHoverTools = null;
function ensureAlertLineHoverTools() {
    if (alertLineHoverTools) return alertLineHoverTools;
    const tools = document.createElement('div');
    tools.className = 'al-chart-line-hover-tools';
    tools.setAttribute('role', 'group');
    tools.setAttribute('aria-label', 'Active price alert');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'al-chart-line-delete';
    remove.title = 'Delete alert';
    remove.setAttribute('aria-label', 'Delete alert');
    remove.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" focusable="false"><path d="M3.5 4.5h9M6 4.5V3h4v1.5m1.5 0-.5 8h-6l-.5-8M6.5 6.5v4m3-4v4" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    remove.addEventListener('click', event => {
        event.preventDefault(); event.stopPropagation();
        const id = alertLineHover && alertLineHover.id;
        if (!id || !state.alerts.some(a => a.id === id && !a.fired)) return;
        const removed = removeAlert(id);
        if (!removed.ok) { showAlertToast(removed.error); return; }
        alertLineHover = null;
        tools.classList.remove('visible');
        renderAlertLines(); renderAlertPanel();
        showAlertToast('Alert deleted');
    });
    tools.append(remove);
    alertChartHost.append(tools);
    alertLineHoverTools = tools;
    return tools;
}
function hideAlertLineHover() {
    alertLineHover = null;
    if (!alertLineDrag) alertChartHost.style.cursor = '';
    alertLineHoverTools?.classList.remove('visible');
}
function updateAlertLineHover(event) {
    if (alertLineDrag || event.target.closest?.('.al-chart-line-hover-tools')) return;
    const touch = event.pointerType === 'touch';
    if (touch && event.type === 'pointermove') return;
    const level = nearestAlertLine(event.clientY, touch ? 16 : ALERT_LINE_HIT_PX);
    if (!level) { hideAlertLineHover(); return; }
    const owner = state.alerts.find(a => a.id === level.id && !a.fired);
    if (!owner) { hideAlertLineHover(); return; }
    alertLineHover = level;
    alertChartHost.style.cursor = 'ns-resize';
    const tools = ensureAlertLineHoverTools();
    const rect = alertChartHost.getBoundingClientRect();
    const y = series.priceToCoordinate(level.price);
    if (y == null) { hideAlertLineHover(); return; }
    /* Centre of the plot area (not of the whole host, which includes the price scale); a fixed anchor keeps the icon from chasing the pointer. */
    const plotWidth = chart && chart.timeScale && chart.timeScale().width ? chart.timeScale().width() : rect.width;
    tools.style.left = `${Math.round(plotWidth / 2)}px`;
    tools.classList.toggle('touch', touch);
    tools.style.top = `${Math.round(touch ? Math.max(22, Math.min(rect.height - 22, y)) : y)}px`;
    tools.classList.add('visible');
}
function nearestAlertLine(clientY, radius = ALERT_LINE_HIT_PX) {
    if (!series || typeof series.priceToCoordinate !== 'function') return null;
    const rect = alertChartHost.getBoundingClientRect();
    const yPointer = clientY - rect.top;
    let nearest = null, distance = radius;
    for (const level of chartAlertLevels()) {
        const y = series.priceToCoordinate(level.price);
        if (y == null) continue;
        const d = Math.abs(y - yPointer);
        if (d < distance) { nearest = level; distance = d; }
    }
    return nearest;
}
alertChartHost.addEventListener('pointermove', updateAlertLineHover, true);
alertChartHost.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') hideAlertLineHover(); });
document.addEventListener('pointerdown', e => { if (!alertLineHoverTools?.contains(e.target)) hideAlertLineHover(); }, true);
alertChartHost.addEventListener('pointerdown', event => {
    if (event.target.closest('.al-chart-line-hover-tools')) return;
    const level = nearestAlertLine(event.clientY, event.pointerType === 'touch' ? 16 : ALERT_LINE_HIT_PX);
    if (!level || event.button !== 0 || alertLineDrag) return;
    event.preventDefault(); event.stopPropagation();
    alertLineDrag = { pointerId: event.pointerId, id: level.id, field: level.field, price: level.price, startY: event.clientY, moved: false };
    hideAlertLineHover();
    alertChartHost.style.cursor = 'ns-resize';
}, true);
const ALERT_DRAG_THRESHOLD_PX = 3;
function moveAlertLineDrag(event) {
    if (!alertLineDrag || event.pointerId !== alertLineDrag.pointerId) return;
    if (!alertLineDrag.moved && Math.abs(event.clientY - alertLineDrag.startY) < (event.pointerType === 'touch' ? 8 : ALERT_DRAG_THRESHOLD_PX)) return;
    const raw = series.coordinateToPrice(event.clientY - alertChartHost.getBoundingClientRect().top);
    if (!Number.isFinite(raw) || raw <= 0) return;
    alertLineDrag.moved = true;
    alertLineDrag.price = parseAlertPrice(raw.toFixed(state.map[state.sym] ? state.map[state.sym].dec : 2));
    renderAlertLines();
}
function endAlertLineDrag(event) {
    const drag = alertLineDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    alertLineDrag = null;
    alertChartHost.style.cursor = '';
    if (!drag.moved && event.type === 'pointerup' && event.pointerType === 'touch') { updateAlertLineHover(event); return; }
    if (drag.moved && event.type !== 'pointercancel') {
        const result = updateAlertPrice(drag.id, drag.price, drag.field); /* a rejected price leaves the alert where it was */
        if (!result.ok) showAlertToast(result.error);
    }
    renderAlertLines(); renderAlertPanel();
}
window.addEventListener('pointermove', moveAlertLineDrag);
window.addEventListener('pointerup', endAlertLineDrag);
window.addEventListener('pointercancel', endAlertLineDrag);
alertChartHost.addEventListener('contextmenu', event => {
    if (!nearestAlertLine(event.clientY)) return;
    event.preventDefault(); event.stopPropagation();
}, true);

import { TZ } from '../core/time-format.js';
import { alertConditionSummary } from './alert-conditions.js';
import { alertPriceText } from './alert-state.js';
import { state } from '../core/state.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
/* ---------- Alerts UI: small helpers shared by the alert modules (notify, dialog, panel) ----------
   All text is inserted with textContent (symbols, names and messages come from storage or from the user). */
export const alertEl = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
export const alertTimeText = ms => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
export const alertSummaryText = a => alertConditionSummary(a, alertPriceText);
/* Opens the chart of `symbol` when it is not the one on screen */
export const alertOpenSymbol = symbol => { if (symbol !== state.sym && state.map[symbol]) appEvents.emit(APP_EVENTS.SYMBOL_OPEN, { symbol }); };

const ALERT_ICON_PATHS = {
    plus: 'M12 5v14M5 12h14', search: 'M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14ZM16 16l5 5', sort: 'M4 7h16M4 12h12M4 17h8',
    filter: 'M4 5h16l-6 7v6l-4 2v-8z', more: 'M5 12h.01M12 12h.01M19 12h.01', close: 'M6 6l12 12M18 6 6 18',
};
function alertIcon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '18'); svg.setAttribute('height', '18'); svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    for (const [attr, value] of Object.entries({ d: ALERT_ICON_PATHS[name] || '', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) path.setAttribute(attr, value);
    svg.append(path);
    return svg;
}
export function alertToolButton(label, icon, action, active = false) {
    const button = alertEl('button', 'al-icon-btn' + (active ? ' active' : ''));
    button.type = 'button'; button.title = label; button.setAttribute('aria-label', label);
    button.append(alertIcon(icon));
    button.onclick = action;
    return button;
}
export function alertTextButton(className, label, action) {
    const button = alertEl('button', className, label);
    button.type = 'button';
    button.onclick = action;
    return button;
}

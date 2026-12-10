import { alertEl, alertTimeText, alertOpenSymbol, alertTextButton } from './alert-common.js';
import { alertPriceText, alertListeners, alertFireListeners } from './alert-state.js';
import { alertDisplayTitle, alertNotificationText, DEFAULT_ALERT_NOTIFICATIONS } from './alert-conditions.js';
import { log, store, PANE } from '../core/bootstrap.js';
import { alertLogEntries } from './alert-log.js';
import { renderAlertPanel } from './alert-rows.js';
import { playAlertSound } from './alert-sound.js';
import { alertStorageListeners } from './alert-storage.js';
/* ---------- Alerts UI: what happens when an alert fires ----------
   Channels (chosen per alert): popup (card), toast (compact),
   sound, browser (system notification, only after the user allowed it). Legacy 'app' and 'plain' mean toast. */
export const alertToasts = document.createElement('div');
alertToasts.id = 'alertToasts';
alertToasts.setAttribute('role', 'status');
alertToasts.setAttribute('aria-live', 'polite');
const alertPopups = document.createElement('div');
alertPopups.id = 'alertPopups';
document.getElementById('cw').append(alertToasts, alertPopups);

const MAX_VISIBLE_TOASTS = 4, MAX_VISIBLE_POPUPS = 3, NOTIFICATION_MS = 10_000;
export const TOAST_CHANNELS = ['toast', 'app', 'plain'];

/* Alert toasts can be dismissed early or opened to view the symbol. */
export function showAlertToast(message, dismissible = false, alert = null) {
    const priceAlert = alert && alert.kind !== 'indicator' && alert.kind !== 'drawing';
    const toast = alertEl('div', 'al-toast' + (priceAlert ? ' al-toast-' + alert.dir : ''));
    const body = alertEl('div', 'al-toast-body');
    if (alert) {
        const top = alertEl('div', 'al-toast-top');
        top.append(alertEl('b', '', alert.s));
        if (Number.isFinite(alert.hit)) top.append(alertEl('span', 'al-toast-hit', alertPriceText(alert.s, alert.hit)));
        body.append(top, alertEl('div', 'al-toast-sub', message + ' · ' + alertTimeText(alert.lastTriggered || alert.fired || Date.now())));
    }
    else body.append(alertEl('div', 'al-toast-top', message));
    toast.append(body);
    if (dismissible) {
        const close = alertEl('button', 'al-toast-x', '✕');
        close.type = 'button';
        close.setAttribute('aria-label', 'Dismiss');
        close.onclick = () => toast.remove();
        toast.append(close);
    }
    if (alert) {
        toast.tabIndex = 0;
        toast.setAttribute('role', 'button');
        toast.title = 'Open ' + alert.s;
        const open = () => { alertOpenSymbol(alert.s); toast.remove(); };
        toast.addEventListener('click', e => { if (!e.target.closest('.al-toast-x')) open(); });
        toast.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    }
    alertToasts.append(toast);
    setTimeout(() => toast.remove(), NOTIFICATION_MS);
    while (alertToasts.children.length > MAX_VISIBLE_TOASTS) alertToasts.firstChild.remove();
}

/* Larger card with explicit chart and dismiss actions. */
function showAlertPopup(alert, message) {
    const popup = alertEl('section', 'al-popup');
    popup.setAttribute('role', 'alertdialog');
    popup.setAttribute('aria-label', 'Alert triggered');
    const head = alertEl('div', 'al-popup-head');
    head.append(alertEl('strong', '', alertDisplayTitle(alert, alertPriceText)), alertEl('span', 'al-popup-time', alertTimeText(alert.lastTriggered || alert.fired || Date.now())));
    const actions = alertEl('div', 'al-popup-actions');
    actions.append(
        alertTextButton('al-popup-open', 'Open chart', () => { alertOpenSymbol(alert.s); popup.remove(); }),
        alertTextButton('al-popup-dismiss', 'Dismiss', () => popup.remove()),
    );
    popup.append(head, alertEl('p', 'al-popup-text', message), actions);
    alertPopups.append(popup);
    while (alertPopups.children.length > MAX_VISIBLE_POPUPS) alertPopups.firstChild.remove();
    setTimeout(() => popup.remove(), NOTIFICATION_MS);
}

/* System notification. Permission is asked only when the person ticks the option (a user gesture), never at fire time. */
const canShowBrowserNotifications = () => typeof Notification !== 'undefined';
export async function requestBrowserAlertPermission() {
    if (!canShowBrowserNotifications()) return 'unsupported';
    if (Notification.permission !== 'default') return Notification.permission;
    try { return await Notification.requestPermission(); }
    catch (err) { log.warn('alert-notification-permission', err); return 'denied'; }
}
function showBrowserAlert(alert, message) {
    if (!canShowBrowserNotifications() || Notification.permission !== 'granted') return;
    try { new Notification(alertDisplayTitle(alert, alertPriceText), { body: message, tag: alert.id }); }
    catch (err) { log.warn('alert-notification', err); }
}

const ALERT_ARCHIVE_KEY = 'alertInboxPending';
const archiveEntries = () => { const v = store.get(ALERT_ARCHIVE_KEY, []); return Array.isArray(v) ? v.filter(e => e && typeof e.id === 'string' && typeof e.s === 'string') : []; };
export function inboxEntries() {
    return [...new Map([...archiveEntries(),...alertLogEntries()].map(e => [e.id,e])).values()].sort((a,b) => b.time-a.time);
}
const ALERT_READ_KEY = 'alertInboxReadIds';
let unreadAlertCount = 0;
function refreshAlertInbox() {
    const saved = store.get(ALERT_READ_KEY, []), read = new Set(Array.isArray(saved) ? saved : []);
    unreadAlertCount = inboxEntries().filter(e => e.reason === 'triggered' && !read.has(e.id)).length;
    document.documentElement.dataset.alertUnread = unreadAlertCount || '';
    const base = document.title.replace(/^\[\d+\] /, '');
    document.title = (unreadAlertCount ? `[${unreadAlertCount}] ` : '') + base;
}
export const inboxCount = () => unreadAlertCount;
export function markAlertInboxRead() {
    if (store.set(ALERT_READ_KEY, alertLogEntries().map(e => e.id)) === false) return;
    if (store.set(ALERT_ARCHIVE_KEY, []) === false) return;
    refreshAlertInbox();
}
if (!PANE) {
    alertListeners.push(refreshAlertInbox);
    addEventListener('storage', e => { if (e.key === ALERT_READ_KEY || e.key === ALERT_ARCHIVE_KEY) {refreshAlertInbox(); renderAlertPanel();} });
    refreshAlertInbox();
}
/* Fired alert: run each channel the alert asked for. */
alertFireListeners.push((alert, event) => {
    if (event && store.set(ALERT_ARCHIVE_KEY, [event,...archiveEntries().filter(e => e.id !== event.id)]) === false) showAlertToast('Inbox storage full: consult alert history.', true);
    const message = event ? event.text : alertNotificationText(alert, alertPriceText, Date.now()); /* the text written at the moment of the trigger */
    const channels = Array.isArray(alert.notifications) ? alert.notifications : DEFAULT_ALERT_NOTIFICATIONS;
    if (channels.includes('sound')) playAlertSound(alert.sound);
    if (channels.some(channel => TOAST_CHANNELS.includes(channel))) showAlertToast(message, true, alert);
    if (channels.includes('popup')) showAlertPopup(alert, message);
    if (channels.includes('browser')) showBrowserAlert(alert, message);
});

/* A change that could not be saved is never silent: tell the person (storage full or blocked, invalid data set aside) */
alertStorageListeners.push(message => showAlertToast(message, true));

/* The IndexedDB alert store could not be used for this page load (see assets/js/loader.js): the app runs on localStorage instead. Say so once,
   because alerts saved now are merged into the database at the next normal start, and a cleared database cannot be rebuilt automatically. */
const ALERT_STORAGE_FALLBACK_TEXT = {
    'database-missing': 'The browser cleared the alert database. Alerts created now are kept in temporary storage; nothing was changed or deleted.',
    timeout: 'The alert database did not answer in time. Alerts created now are kept in temporary storage and merged on the next start.',
};
const alertStorageStatus = window.alertStorageStatus;
if (!PANE && alertStorageStatus?.mode === 'fallback') {
    showAlertToast(ALERT_STORAGE_FALLBACK_TEXT[alertStorageStatus.reason] || 'The alert database is unavailable. Alerts are kept in temporary storage and merged on the next normal start.', true);
}

import { buildAlertDialogControls, alertIndicatorChoices, alertDialogRow, alertTriggerOptions, fillAlertConditionChoices, fillAlertDrawingChoices, fillAlertIndicatorChoices } from './dialog-controls.js';
import { alertEl, alertToolButton, alertTextButton } from './alert-common.js';
import { state as market } from '../core/state.js';
import { ALERT_MESSAGE_PLACEHOLDERS, priceConditionDef, alertConditionSummary, defaultAlertMessage, alertNotificationText, drawingAlertConditions, resolveIndicatorAlertParams, DEFAULT_ALERT_NOTIFICATIONS, isMovingCondition, isDrawingAlertable } from './alert-conditions.js';
import { unlockAlertAudio, playAlertSound, DEFAULT_ALERT_SOUND } from './alert-sound.js';
import { normalizeAlertSymbol, parseAlertPrice, livePrice, indicatorRequiresClose, indicatorConditionDef, addWatchlistPercentAlerts, addAlert, addDrawingAlert, addIndicatorAlerts, addIndicatorAlert } from './alert-normalize.js';
import { alertableDrawings } from './alert-indicator.js';
import { alertPriceText } from './alert-state.js';
import { MAX_ALERT_MESSAGE_LENGTH, isPriceAlert, isDrawingAlert } from './alert-storage.js';
import { requestBrowserAlertPermission, TOAST_CHANNELS, showAlertToast } from './alert-notify.js';
import { TFS, PANE } from '../core/bootstrap.js';
import { updateAlert } from './alert-actions.js';
/* ---------- Alerts UI: create / edit dialog ----------
   Three tabs like TradingView: Settings (what to watch and when to notify), Message (text with {{placeholders}}) and
   Notifications (popup, toast, sound, browser). One dialog serves price, drawing and indicator alerts, and editing:
   openAlertDialog()                       new alert
   openAlertDialog({ drawing })            new alert on that drawing of the current symbol
   openAlertDialog({ alert })              edit a pending alert (kind and symbol stay fixed) */
export const ALERT_DIALOG_ID = 'alertCreateDialog';
const ALERT_DIALOG_TABS = [['settings', 'Settings'], ['message', 'Message'], ['notifications', 'Notifications']];
const ALERT_CHANNEL_CHOICES = [
    ['popup', 'Show popup', 'Show a chart card for 10 seconds'],
    ['toast', 'Show toast', 'A small message at the bottom of the chart'],
    ['sound', 'Play sound', ''],
    ['browser', 'Browser notification', 'A system notification, even when the tab is in the background'],
];
const ALERT_PLACEHOLDER_HINTS = {
    ticker: 'Symbol', exchange: 'Exchange', condition: 'What the alert waits for', close: 'Price that triggered it', price: 'Alert price',
    interval: 'Interval', time: 'Trigger time (UTC)', timenow: 'Current time (UTC)', name: 'Alert name',
};


let alertDialogIndicatorId = null, alertDialogConditionId = null;
export function openAlertDialog({ alert = null, drawing = null } = {}) {
    const indicatorId = alertDialogIndicatorId, preferredCondition = alertDialogConditionId;
    alertDialogIndicatorId = null; alertDialogConditionId = null;
    closeAlertDialog();
    const opener = document.activeElement;
    const editing = !!alert;
    const controls = buildAlertDialogControls(editing);
    const indicators = alertIndicatorChoices();
    const state = { tab: 'settings', messageEdited: editing };

    /* ----- frame ----- */
    const overlay = alertEl('div', 'al-create-backdrop');
    overlay.restoreFocus = () => { if (opener?.isConnected) opener.focus({ preventScroll: true }); };
    overlay.id = ALERT_DIALOG_ID;
    const dialog = alertEl('section', 'al-create-dialog');
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-label', editing ? 'Edit alert' : 'Create alert');
    const coin = alertEl('span', 'al-create-coin', alert ? alert.s : market.sym);
    const head = alertEl('header', 'al-create-head');
    head.append(alertEl('strong', '', editing ? 'Edit alert on' : 'Create alert on'), coin, alertToolButton('Close', 'close', closeAlertDialog));
    const tabs = alertEl('nav', 'al-dialog-tabs');
    tabs.setAttribute('role', 'tablist');
    const panes = {};
    for (const [id, label] of ALERT_DIALOG_TABS) {
        const tab = alertEl('button', 'al-dialog-tab', label);
        tab.type = 'button'; tab.dataset.tab = id; tab.setAttribute('role', 'tab');
        tab.onclick = () => { state.tab = id; showTab(); };
        tabs.append(tab);
        panes[id] = alertEl('div', 'al-create-body'); panes[id].dataset.pane = id;
    }
    const error = alertEl('div', 'al-create-error');
    error.setAttribute('role', 'alert');
    const footer = alertEl('footer', 'al-create-footer');
    const submit = alertTextButton('al-create-submit', editing ? 'Save' : 'Create', () => submitAlertDialog());
    footer.append(alertTextButton('al-create-cancel', 'Cancel', closeAlertDialog), submit);

    /* ----- Settings pane ----- */
    const rows = {
        scope: alertDialogRow('Apply alert to', controls.scope),
        symbol: alertDialogRow('Symbol', controls.symbol), type: alertDialogRow('Alert type', controls.type),
        priceCondition: alertDialogRow('Condition', controls.priceCondition), price: alertDialogRow('Price', controls.price),
        amount: alertDialogRow('Percent', controls.amount),
        drawing: alertDialogRow('Drawing', controls.drawing), drawingCondition: alertDialogRow('Condition', controls.drawingCondition),
        indicator: alertDialogRow('Indicator', controls.indicator), indicatorCondition: alertDialogRow('Condition', controls.indicatorCondition), indicatorParams: alertDialogRow('Alert options', controls.indicatorParams),
        closeOnly: alertDialogRow('Only on candle close', controls.closeOnly),
        interval: alertDialogRow('Interval', controls.interval), trigger: alertDialogRow('Trigger', controls.trigger),
        title: alertDialogRow('Alert name', controls.title),
    };
    const typePicker = alertEl('div', 'al-type-picker');
    const typeChoices = [['price', '◈', 'Price'], ['indicator', '⌁', 'Indicator'], ['drawing', '／', 'Drawing']];
    for (const [value, glyph, label] of typeChoices) {
        const choice = alertTextButton('al-type-choice', '', () => { controls.type.value = value; refresh(); });
        choice.dataset.kind = value;
        choice.append(alertEl('span', 'al-type-glyph', glyph), alertEl('span', 'al-type-copy'));
        choice.querySelector('.al-type-copy').append(alertEl('b', '', label));
        typePicker.append(choice);
    }
    const liveSummary = alertEl('div', 'al-live-summary');
    liveSummary.append(alertEl('span', 'al-live-summary-label', 'Alert summary'), alertEl('strong', 'al-live-summary-text', 'Choose an alert type to get started.'));
    rows.type.hidden = true;
    typePicker.hidden = editing;
    panes.settings.append(typePicker, ...Object.values(rows), liveSummary);

    /* ----- Message pane ----- */
    const preview = alertEl('div', 'al-message-preview');
    const chips = alertEl('div', 'al-placeholder-chips');
    for (const key of ALERT_MESSAGE_PLACEHOLDERS) {
        const chip = alertTextButton('al-chip', `{{${key}}}`, () => insertPlaceholder(key));
        chip.title = ALERT_PLACEHOLDER_HINTS[key] || key;
        chips.append(chip);
    }
    panes.message.append(controls.message, chips, alertEl('div', 'al-preview-label', 'Preview'), preview);

    /* ----- Notifications pane ----- */
    for (const [channel, label, hint] of ALERT_CHANNEL_CHOICES) {
        const input = Object.assign(document.createElement('input'), { type: 'checkbox', value: channel });
        controls.channels[channel] = input;
        const row = alertEl('label', 'al-channel-row');
        const text = alertEl('span', 'al-channel-text');
        text.append(alertEl('span', 'al-channel-name', label));
        if (hint) text.append(alertEl('span', 'al-channel-hint', hint));
        row.append(input, text);
        if (channel === 'sound') {
            const soundTools = alertEl('span', 'al-sound-tools');
            soundTools.append(controls.sound, alertTextButton('al-sound-preview', 'Preview', () => { unlockAlertAudio(); playAlertSound(controls.sound.value); }));
            row.append(soundTools);
        }
        panes.notifications.append(row);
    }
    const browserNote = alertEl('div', 'al-create-hint');
    panes.notifications.append(browserNote);

    /* ----- behaviour ----- */
    const symbolValue = () => normalizeAlertSymbol(controls.symbol.value) || (alert ? alert.s : market.sym);
    const selectedDrawing = () => alertableDrawings(symbolValue()).find(d => d.id === controls.drawing.value) || null;
    const selectedIndicator = () => indicators.find(item => String(item.id) === controls.indicator.value) || null;
    const kind = () => controls.type.value;
    const canBulk = () => !editing && (kind() === 'indicator' || priceInputs()?.inputs === 'percent');
    const bulk = () => canBulk() && controls.scope.value === 'watchlist';
    const priceInputs = () => (kind() === 'price' && priceConditionDef(controls.priceCondition.value)) || null;

    function showTab() {
        for (const button of tabs.children) { const on = button.dataset.tab === state.tab; button.classList.toggle('on', on); button.setAttribute('aria-selected', String(on)); }
        for (const [id, pane] of Object.entries(panes)) pane.hidden = id !== state.tab;
        if (state.tab === 'message') renderPreview();
    }
    function draftAlert() {
        const level = value => { const n = parseAlertPrice(value); return Number.isFinite(n) ? n : livePrice(symbolValue()) || 0; };
        const base = { s: symbolValue(), title: controls.title.value.trim(), hit: livePrice(symbolValue()), interval: controls.interval.value === 'same' ? market.tf : controls.interval.value };
        if (priceInputs()?.inputs === 'percent') base.moveInterval = base.interval;
        if (kind() === 'drawing') { const d = selectedDrawing(); return { ...base, kind: 'drawing', drawingType: d ? d.type : 'hline', condition: controls.drawingCondition.value }; }
        if (kind() === 'indicator') { const item = selectedIndicator(), shown = Object.entries(paramInputs).map(([key, input]) => `${key} ${input.value}`).join(', '); return { ...base, kind: 'indicator', name: (item ? `${item.name} · ${controls.indicatorCondition.selectedOptions[0]?.textContent || ''}` : 'Indicator') + (shown ? ` (${shown})` : '') }; }
        const condition = controls.priceCondition.value;
        return { ...base, kind: 'price', condition, price: level(controls.price.value), amount: level(controls.amount.value), base: livePrice(symbolValue()), dir: 'up' };
    }
    function renderLiveSummary() {
        const active = kind();
        typePicker.querySelectorAll('[data-kind]').forEach(button => button.classList.toggle('selected', button.dataset.kind === active));
        liveSummary.hidden = !active;
        if (!active) return;
        const draft = draftAlert();
        liveSummary.querySelector('.al-live-summary-text').textContent = `${bulk() ? `Watchlist (${market.all.length})` : draft.s} · ${alertConditionSummary(draft, alertPriceText)}`;
    }
    function defaultMessage() {
        if (kind() === 'indicator') { const draft = draftAlert(); return defaultAlertMessage(draft); }
        return '{{ticker}} {{condition}}';
    }
    function renderPreview() {
        preview.textContent = alertNotificationText({ ...draftAlert(), message: controls.message.value || defaultMessage() }, alertPriceText, Date.now()) || '—';
    }
    function insertPlaceholder(key) {
        const field = controls.message, token = `{{${key}}}`, from = field.selectionStart ?? field.value.length, to = field.selectionEnd ?? from;
        field.value = (field.value.slice(0, from) + token + field.value.slice(to)).slice(0, MAX_ALERT_MESSAGE_LENGTH);
        field.focus(); field.setSelectionRange(from + token.length, from + token.length);
        state.messageEdited = true; renderPreview();
    }
    function refreshVisibility() {
        const type = kind(), def = priceInputs();
        const showPrice = type === 'price', usesIndicator = type === 'indicator' && !editing;
        rows.priceCondition.hidden = !showPrice;
        rows.price.hidden = !(showPrice && def?.inputs === 'level');
        rows.amount.hidden = !(showPrice && def?.inputs === 'percent');
        rows.drawing.hidden = type !== 'drawing' || editing; rows.drawingCondition.hidden = type !== 'drawing';
        rows.indicator.hidden = !usesIndicator; rows.indicatorCondition.hidden = !usesIndicator;
        rows.indicatorParams.hidden = type !== 'indicator' || !controls.indicatorParams.childElementCount;
        rows.closeOnly.hidden = type !== 'indicator';
        const closeIsRequired = type === 'indicator' && indicatorRequiresClose(alert?.indicator ?? selectedIndicator()?.indicator);
        if (closeIsRequired) controls.closeOnly.checked = true;
        controls.closeOnly.disabled = closeIsRequired;
        controls.closeOnly.title = closeIsRequired ? 'This indicator only signals on a closed candle of its timeframe.' : '';
        rows.interval.hidden = !(type === 'indicator' && !editing) && !(showPrice && def?.inputs === 'percent');
        rows.symbol.hidden = rows.trigger.hidden = rows.title.hidden = !type;
        rows.scope.hidden = !canBulk();
        rows.symbol.hidden ||= bulk();
        coin.textContent = bulk() ? 'Watchlist' : symbolValue();
    }
    function refreshTriggers() {
        const previous = controls.trigger.value;
        alertTriggerOptions(controls.trigger, kind() === 'indicator' ? 'indicator' : 'price', previous);
    }
    function refreshConditionChoices() {
        const drawingItem = selectedDrawing();
        fillAlertConditionChoices(controls.drawingCondition, drawingItem ? drawingAlertConditions(drawingItem.type) : (alert && alert.kind === 'drawing' ? drawingAlertConditions(alert.drawingType) : []), controls.drawingCondition.value);
        const item = selectedIndicator();
        fillAlertConditionChoices(controls.indicatorCondition, (item && item.alerts) || [], controls.indicatorCondition.value);
        renderIndicatorParams();
    }
    /* The options of the chosen condition (a level, a distance...): each condition of each indicator declares its own, with limits */
    const paramInputs = {};
    function currentIndicatorCondition() {
        if (alert && alert.kind === 'indicator') return indicatorConditionDef(alert.indicator, alert.signal);
        const item = selectedIndicator();
        return item && controls.indicatorCondition.value ? indicatorConditionDef(item.indicator, controls.indicatorCondition.value) : null;
    }
    function renderIndicatorParams() {
        const def = currentIndicatorCondition(), host = controls.indicatorParams;
        if (host.dataset.for === (def ? def.id : '')) return;
        host.dataset.for = def ? def.id : '';
        host.replaceChildren();
        for (const key of Object.keys(paramInputs)) delete paramInputs[key];
        for (const option of (def && def.params) || []) {
            const input = Object.assign(document.createElement('input'), { type: 'number', min: String(option.min), max: String(option.max), step: String(option.step), value: String(alert && alert.params && alert.params[option.k] !== undefined ? alert.params[option.k] : option.def) });
            input.setAttribute('aria-label', option.l);
            input.oninput = () => { error.textContent = ''; renderLiveSummary(); refreshMessage(); };
            paramInputs[option.k] = input;
            const label = alertEl('label', 'al-indicator-param', option.l);
            label.append(input);
            host.append(label);
        }
    }
    /* -> { ok, params } read from the inputs and checked against the condition's limits */
    function indicatorParamValues() {
        const def = currentIndicatorCondition(), given = {};
        for (const [key, input] of Object.entries(paramInputs)) given[key] = input.value.trim() === '' ? NaN : Number(input.value);
        return resolveIndicatorAlertParams(def ? def.params : [], given);
    }
    function refreshMessage() {
        if (!state.messageEdited) controls.message.value = defaultMessage();
        if (state.tab === 'message') renderPreview();
    }
    function refresh() { error.textContent = ''; refreshTriggers(); refreshConditionChoices(); refreshVisibility(); refreshMessage(); renderLiveSummary(); }
    /* Ticking "Browser notification" is the user gesture that lets us ask for permission; a refusal unticks it. */
    controls.channels.browser.addEventListener('change', async () => {
        browserNote.textContent = '';
        if (!controls.channels.browser.checked) return;
        const permission = await requestBrowserAlertPermission();
        if (permission === 'granted') return;
        controls.channels.browser.checked = false;
        browserNote.textContent = permission === 'unsupported' ? 'Browser notifications unsupported.' : 'Allow notifications in browser settings.';
    });
    controls.scope.onchange = refresh;
    controls.type.onchange = refresh;
    controls.priceCondition.onchange = refresh;
    controls.trigger.onchange = refreshVisibility;
    controls.drawing.onchange = refresh;
    controls.indicator.onchange = refresh;
    controls.indicatorCondition.onchange = refresh;
    controls.symbol.addEventListener('change', () => {
        coin.textContent = symbolValue();
        fillAlertDrawingChoices(controls, symbolValue(), '');
        refresh();
    });
    controls.message.addEventListener('input', () => { state.messageEdited = true; renderPreview(); });
    for (const control of [controls.price, controls.amount, controls.title, controls.interval]) control.addEventListener('input', () => { error.textContent = ''; renderLiveSummary(); if (state.tab === 'message') renderPreview(); });

    /* ----- initial values ----- */
    controls.symbol.value = alert ? alert.s : market.sym;
    controls.type.value = alert ? (alert.kind || 'price') : drawing ? 'drawing' : indicatorId != null ? 'indicator' : 'price';
    /* an alert saved before conditions existed fires whenever the price is at or beyond its level: that is "Greater than" / "Less than" */
    const legacyCondition = alert && isPriceAlert(alert) && alert.condition === undefined ? (alert.dir === 'down' ? 'less' : 'greater') : '';
    controls.priceCondition.value = legacyCondition || (alert && isPriceAlert(alert) ? alert.condition : 'crossing');
    fillAlertDrawingChoices(controls, symbolValue(), drawing ? drawing.id : alert && alert.drawingId);
    fillAlertIndicatorChoices(controls, indicators, indicatorId == null ? (alert && alert.kind === 'indicator' ? alert.indicatorInstanceId : '') : indicatorId);
    controls.title.value = alert && alert.title ? alert.title : '';
    const savedInterval = alert?.moveInterval || alert?.candleInterval || alert?.interval;
    controls.interval.value = Object.values(TFS).includes(savedInterval) ? savedInterval : 'same';
    controls.sound.value = alert && alert.sound ? alert.sound : DEFAULT_ALERT_SOUND;
    const channels = alert && Array.isArray(alert.notifications) ? alert.notifications : DEFAULT_ALERT_NOTIFICATIONS;
    for (const [channel, input] of Object.entries(controls.channels)) input.checked = channels.includes(channel) || (channel === 'toast' && channels.some(c => TOAST_CHANNELS.includes(c)));
    if (alert) {
        if (alert.price !== undefined && !isMovingCondition(alert.condition)) controls.price.value = String(alert.price);
        if (alert.amount !== undefined) controls.amount.value = String(alert.amount);
        controls.message.value = alert.message || '';
    }
    refresh();
    if (alert) {
        controls.closeOnly.checked = !!alert.closeOnly;
        controls.trigger.value = alert.trigger || 'once';
        if (isDrawingAlert(alert)) controls.drawingCondition.value = alert.condition;
        refreshVisibility();
    }
    else if (drawing) controls.drawingCondition.value = drawingAlertConditions(drawing.type)[0].id;
    if (!alert && preferredCondition && [...controls.indicatorCondition.options].some(o => o.value === preferredCondition)) { controls.indicatorCondition.value = preferredCondition; refresh(); }

    /* ----- submit ----- */
    function readNumber(control, message) {
        const value = parseAlertPrice(control.value);
        if (!Number.isFinite(value)) { error.textContent = message; control.focus(); state.tab = 'settings'; showTab(); return null; }
        return value;
    }
    function commonOptions() {
        return {
            closeOnly: kind() === 'indicator' && controls.closeOnly.checked, trigger: controls.trigger.value, title: controls.title.value, message: controls.message.value || defaultMessage(),
            notifications: Object.entries(controls.channels).filter(([, input]) => input.checked).map(([channel]) => channel), sound: controls.sound.value,
            interval: controls.interval.value === 'same' ? market.tf : controls.interval.value,
        };
    }
    function priceOptions() {
        const def = priceInputs();
        const options = { ...commonOptions(), condition: controls.priceCondition.value };
        if (def.inputs === 'percent') { options.amount = readNumber(controls.amount, 'Enter an amount above 0.'); if (options.amount === null) return null; options.candles = undefined; return { options, price: NaN }; }
        const price = readNumber(controls.price, 'Enter a price above 0.');
        if (price === null) return null;
        return { options, price };
    }
    function submitAlertDialog() {
        error.textContent = '';
        const target = alert ? alert.s : normalizeAlertSymbol(controls.symbol.value);
        if (!bulk() && !target) { error.textContent = 'Enter a valid symbol, e.g. ETHUSDT.'; controls.symbol.focus(); return; }
        if (!kind()) { error.textContent = 'Choose Price, Drawing or Indicator first.'; return; }
        if (!Object.values(controls.channels).some(input => input.checked)) { error.textContent = 'Select at least one notification channel.'; return; }
        const result = alert ? saveEdited() : createNew(target);
        if (!result) return;
        if (!result.ok) { error.textContent = result.error; return; }
        if (bulk()) showAlertToast(`Watchlist alert: ${result.added.length} symbols added · ${result.skipped} already covered.`);
        window.dispatchEvent(new Event('alerts-ui-updated'));
        closeAlertDialog();
    }
    function saveEdited() {
        if (alert.kind === 'indicator') {
            const options = indicatorParamValues();
            if (!options.ok) { error.textContent = options.error; return null; }
            return updateAlert(alert.id, { ...commonOptions(), params: options.params });
        }
        if (alert.kind === 'drawing') return updateAlert(alert.id, { ...commonOptions(), condition: controls.drawingCondition.value });
        const draft = priceOptions();
        return draft && updateAlert(alert.id, { ...draft.options, price: draft.price });
    }
    function createNew(target) {
        if (kind() === 'price') { const draft = priceOptions(); return draft && (bulk() ? addWatchlistPercentAlerts(market.all.map(c => c.s), draft.options) : addAlert(target, draft.price, draft.options)); }
        if (kind() === 'drawing') {
            const picked = selectedDrawing();
            if (!picked) { error.textContent = 'Choose a drawing from this symbol.'; return null; }
            if (!controls.drawingCondition.value) { error.textContent = 'Choose a condition.'; return null; }
            return addDrawingAlert(target, picked, controls.drawingCondition.value, commonOptions());
        }
        const item = selectedIndicator();
        if (!item) { error.textContent = 'Choose an indicator on the chart.'; return null; }
        if (!controls.indicatorCondition.value) { error.textContent = 'Choose an indicator condition.'; return null; }
        const options = indicatorParamValues();
        if (!options.ok) { error.textContent = options.error; return null; }
        const config = { ...commonOptions(), settings: item.settings, params: options.params };
        return bulk() ? addIndicatorAlerts(market.all.map(coin => coin.s), item.indicator, controls.indicatorCondition.value, config)
            : addIndicatorAlert(target, item.indicator, controls.indicatorCondition.value, config);
    }

    dialog.append(head, tabs, ...Object.values(panes), error, footer);
    overlay.append(dialog);
    overlay.addEventListener('click', event => { if (event.target === overlay) closeAlertDialog(); });
    dialog.addEventListener('keydown', event => {
        if (event.key === 'Tab') {
            const items = [...dialog.querySelectorAll('button,input,select,textarea,[tabindex]')].filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
            const index = items.indexOf(document.activeElement);
            if (!items.length || (event.shiftKey ? index <= 0 : index === items.length - 1)) {
                event.preventDefault(); (event.shiftKey ? items.at(-1) : items[0])?.focus();
            }
        }
        if (event.key === 'Escape') { event.stopPropagation(); closeAlertDialog(); }
        else if (event.key === 'Enter' && event.target.tagName === 'INPUT' && event.target.type === 'text') { event.preventDefault(); submitAlertDialog(); }
    });
    document.body.append(overlay);
    showTab();
    /* Focus must end up inside the dialog: it is aria-modal and Escape is handled on the dialog element. A hidden control cannot take
       focus, and the type <select> is hidden behind the type picker (also the price field of a drawing or indicator alert), so the
       first choice that is actually shown gets it, and the dialog itself is the last resort. */
    const firstShownControl = alert ? controls.price : indicatorId != null ? controls.indicator : typePicker.querySelector('.al-type-choice.selected');
    firstShownControl?.focus();
    if (!dialog.contains(document.activeElement)) { dialog.tabIndex = -1; dialog.focus({ preventScroll: true }); }
}
function closeAlertDialog() {
    const overlay = document.getElementById(ALERT_DIALOG_ID);
    overlay?.remove(); overlay?.restoreFocus?.();
}
/* Called by the drawing tools ("Add alert on this drawing") */
window.openAlertForDrawing = drawing => { if (!PANE) openAlertDialog({ drawing }); };
window.canAlertOnDrawing = drawing => typeof isDrawingAlertable === 'function' && isDrawingAlertable(drawing);
window.openAlertForIndicator = (indicatorId, conditionId = null) => { if (!PANE) { alertDialogIndicatorId = indicatorId; alertDialogConditionId = conditionId; openAlertDialog(); } };
window.openAlertById = id => { const item = market.alerts.find(a => a.id === id && !a.fired); if (item) openAlertDialog({ alert: item }); };

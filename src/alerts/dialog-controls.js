import { features } from '../core/features.js';
import { INDICATOR_TRIGGER_LABELS, ALERT_TRIGGER_LABELS, INDICATOR_ALERT_TRIGGERS, ALERT_TRIGGERS, PRICE_ALERT_CONDITIONS, ALERT_SOUND_IDS, DRAWING_TYPE_LABELS } from './alert-conditions.js';
import { alertEl } from './alert-common.js';
import { MAX_ALERT_TITLE_LENGTH, MAX_ALERT_MESSAGE_LENGTH } from './alert-storage.js';
import { state } from '../core/state.js';
import { TFS } from '../core/bootstrap.js';
import { ALERT_SOUND_LABELS } from './alert-sound.js';
import { alertableDrawings } from './alert-indicator.js';
export const alertChoice = (select, value, label) => select.append(new Option(label, value));
export const alertTriggerOptions = (select, kind, selected) => {
    const labels = kind === 'indicator' ? INDICATOR_TRIGGER_LABELS : ALERT_TRIGGER_LABELS;
    select.replaceChildren();
    for (const id of kind === 'indicator' ? INDICATOR_ALERT_TRIGGERS : ALERT_TRIGGERS) alertChoice(select, id, labels[id]);
    select.value = Object.keys(labels).includes(selected) ? selected : 'once';
};
export const alertDialogRow = (label, control, extraClass = '') => {
    const row = alertEl('div', 'al-create-field' + (extraClass ? ' ' + extraClass : ''));
    row.append(alertEl('label', '', label), control);
    return row;
};
export const alertTextInput = (placeholder, extra = {}) => {
    const input = document.createElement('input');
    input.type = 'text'; input.autocomplete = 'off'; input.spellcheck = false; input.placeholder = placeholder;
    Object.assign(input, extra);
    return input;
};

export function buildAlertDialogControls(editing) {
    const priceInput = alertTextInput('Price', { inputMode: 'decimal' });
    const controls = {
        symbol: alertTextInput('e.g. ETHUSDT', { maxLength: 30 }),
        scope: document.createElement('select'),
        type: document.createElement('select'),
        priceCondition: document.createElement('select'),
        price: priceInput,
        amount: alertTextInput('e.g. 2', { inputMode: 'decimal' }),
        drawing: document.createElement('select'),
        drawingCondition: document.createElement('select'),
        indicator: document.createElement('select'),
        indicatorCondition: document.createElement('select'),
        indicatorParams: alertEl('div', 'al-indicator-params'),
        interval: document.createElement('select'),
        closeOnly: Object.assign(document.createElement('input'), {type:'checkbox'}),
        trigger: document.createElement('select'),
        title: alertTextInput('Optional name', { maxLength: MAX_ALERT_TITLE_LENGTH }),
        message: Object.assign(document.createElement('textarea'), { maxLength: MAX_ALERT_MESSAGE_LENGTH, rows: 3 }),
        sound: document.createElement('select'),
        channels: {},
    };
    controls.scope.setAttribute('aria-label', 'Apply alert to');
    alertChoice(controls.scope, 'symbol', 'Symbol');
    alertChoice(controls.scope, 'watchlist', 'Watchlist');
    controls.type.disabled = editing; controls.symbol.disabled = editing;
    for (const [value, label] of [['', 'Choose alert type'], ['price', 'Price'], ['drawing', 'Drawing'], ['indicator', 'Indicator']]) alertChoice(controls.type, value, label);
    for (const condition of PRICE_ALERT_CONDITIONS) alertChoice(controls.priceCondition, condition.id, condition.label);
    for (const [intervalId, label] of [['same', `Same as chart (${state.tf})`], ...Object.values(TFS).map(x => [x, x])]) alertChoice(controls.interval, intervalId, label);
    for (const id of ALERT_SOUND_IDS) alertChoice(controls.sound, id, ALERT_SOUND_LABELS[id]);
    return controls;
}
/* Fills the drawing list with what is on the chart of `symbol` right now */
export function fillAlertDrawingChoices(controls, symbol, preferredId) {
    const drawings = alertableDrawings(symbol);
    controls.drawing.replaceChildren();
    alertChoice(controls.drawing, '', drawings.length ? 'Choose a drawing' : `No supported drawings on ${symbol}`);
    drawings.forEach((drawing, index) => alertChoice(controls.drawing, drawing.id, `${DRAWING_TYPE_LABELS[drawing.type]} #${index + 1}`));
    controls.drawing.value = drawings.some(d => d.id === preferredId) ? preferredId : '';
    return drawings;
}
export function fillAlertConditionChoices(select, conditions, selected) {
    select.replaceChildren();
    if (!conditions.length) alertChoice(select, '', 'Choose first');
    for (const condition of conditions) alertChoice(select, condition.id, condition.label);
    if (conditions.some(c => c.id === selected)) select.value = selected;
}
export function alertIndicatorChoices() {
    return features.indicators && typeof features.indicators.alertIndicators === 'function' ? features.indicators.alertIndicators() : [];
}
export function fillAlertIndicatorChoices(controls, indicators, preferredId) {
    controls.indicator.replaceChildren();
    alertChoice(controls.indicator, '', indicators.length ? 'Choose indicator' : 'Add an indicator with alert conditions to the chart');
    for (const item of indicators) {
        const suffix = Object.entries(item.settings || {}).filter(([k]) => ['amp', 'dev', 'len', 'ob', 'mid', 'os', 'adx'].includes(k)).map(([k, v]) => `${k.toUpperCase()} ${v}`).join(', ');
        alertChoice(controls.indicator, String(item.id), `${item.name}${suffix ? ' · ' + suffix : ''}`);
    }
    controls.indicator.value = indicators.some(i => String(i.id) === String(preferredId)) ? String(preferredId) : '';
}

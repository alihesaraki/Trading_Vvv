import { INDREG } from '../indicators/core/kit.js';
import { ALERT_SYMBOL_RE, MAX_ALERT_MESSAGE_LENGTH, MAX_ALERT_TITLE_LENGTH, chartIntervalOrDefault, isPriceAlert, DRAWING_ID_RE, isDrawingAlert, isPlainObject, isIndicatorAlert, cloneJson } from './alert-storage.js';
import { state } from '../core/state.js';
import { normalizedAlertChannels, DEFAULT_ALERT_NOTIFICATIONS, ALERT_SOUND_IDS, isAlertTimeframe, LEGACY_LEVEL_CONDITION, isValidPriceCondition, isMovingCondition, isUsablePrice, movingAmountError, isValidCandleCount, ALERT_CANDLE_COUNT_ERROR, alertCandleWindowStart, ALERT_TRIGGERS, evaluateRollingMove, isDrawingAlertable, isValidDrawingCondition, MS_PER_SECOND, resolveIndicatorAlertParams, INDICATOR_ALERT_TRIGGERS } from './alert-conditions.js';
import { pendingAlerts, alertNow, runAlertTransaction } from './alert-state.js';
import { TFS } from '../core/bootstrap.js';
import { newAlertId } from './alert-log.js';
import { alertableDrawings, primeIndicatorAlert } from './alert-indicator.js';
/* ---------- Normalising what comes in ---------- */
/* "65,000.5", "65000.5" and Persian/Arabic digits ("۶۵۰۰۰") -> number, NaN when it is not a plain positive decimal */
export function parseAlertPrice(text) {
    const ascii = String(text).replace(/[۰-۹]/g, c => c.charCodeAt(0) - 0x06F0).replace(/[٠-٩]/g, c => c.charCodeAt(0) - 0x0660)
        .replace(/٫/g, '.').replace(/[,٬\s]/g, '');
    return /^\d+(\.\d+)?$/.test(ascii) ? Number(ascii) : NaN;
}
/* "  ethusdt " -> "ETHUSDT"; null when the result is not a valid symbol */
export function normalizeAlertSymbol(symbol) {
    if (typeof symbol !== 'string') return null;
    const normalized = symbol.trim().toUpperCase();
    return ALERT_SYMBOL_RE.test(normalized) ? normalized : null;
}
const isKnownAlertSymbol = symbol => !!state.map[symbol];
const alertMessageText = (options, fallback) => (typeof options.message === 'string' ? options.message.slice(0, MAX_ALERT_MESSAGE_LENGTH) : fallback);
const alertChannels = options => (Array.isArray(options.notifications) ? normalizedAlertChannels(options.notifications) : [...DEFAULT_ALERT_NOTIFICATIONS]);
const alertTitleText = options => (typeof options.title === 'string' ? options.title.trim().slice(0, MAX_ALERT_TITLE_LENGTH) : '');
export const livePrice = symbol => Number(state.map[symbol] && state.map[symbol].p);
const upOrDown = (condition, price, last) => (condition === 'moving_up_pct' ? 'up' : condition === 'moving_down_pct' ? 'down' : price > last ? 'up' : 'down');

/* Fields every kind shares: trigger, message, channels, sound, optional name (validate the trigger with triggerError first) */
export function commonAlertFields(options, fallbackMessage) {
    const title = alertTitleText(options);
    return {
        ...(typeof options.closeOnly === 'boolean' ? {closeOnly: options.closeOnly} : {}),
        trigger: options.trigger === undefined ? 'once' : options.trigger,
        message: alertMessageText(options, fallbackMessage), notifications: alertChannels(options),
        ...(title ? { title } : {}), ...(ALERT_SOUND_IDS.includes(options.sound) ? { sound: options.sound } : {}),
    };
}
/* An unknown trigger is refused, not silently replaced: "Expiration", "Once per bar" and the like no longer exist */
export const triggerError = (options, allowed) => (options.trigger === undefined || allowed.includes(options.trigger) ? null : 'Unsupported trigger: choose "Only once" or "Every time".');
/* The timeframe an alert is bound to: the one the caller names (the dialog passes the chart's timeframe at that moment), else the chart's */
const alertIntervalError = options => (options.interval === undefined || isAlertTimeframe(options.interval) ? null : 'Choose a supported Binance Futures timeframe.');
const barIntervalFor = options => (isAlertTimeframe(options.interval) ? options.interval : chartIntervalOrDefault());

/* Level or moving fields of a price alert. `ignoreId` is the alert being edited (it may keep its own levels).
   -> { ok: true, fields } or { ok: false, error } (error text is shown to the user) */
export function buildPriceAlertFields(symbol, price, options, last, ignoreId = '') {
    const condition = options.condition === undefined ? LEGACY_LEVEL_CONDITION : options.condition;
    if (!isValidPriceCondition(condition)) return { ok: false, error: 'Unsupported alert condition.' };
    const sameCondition = x => x.id !== ignoreId && isPriceAlert(x) && x.s === symbol && (x.condition || LEGACY_LEVEL_CONDITION) === condition;
    if (isMovingCondition(condition)) return buildMovingAlertFields(condition, options, last, sameCondition);
    if (options.candles !== undefined && options.candles !== null) return { ok: false, error: 'Candles only applies to Moving up %.' };
    if (!isUsablePrice(price)) return { ok: false, error: 'Enter a price above 0.' };
    if (condition === LEGACY_LEVEL_CONDITION && price === last) return { ok: false, error: 'That is the current price.' };
    if (pendingAlerts().some(x => sameCondition(x) && x.price === price)) return { ok: false, error: 'This alert already exists.' };
    const fields = { price, dir: upOrDown(condition, price, last) };
    return { ok: true, fields: options.condition === undefined ? fields : { condition, ...fields } };
}
/* A moving alert measures from the live price at creation: `price` and `base` both hold that reference, and a Number of Candles
   (Moving up % only) opens a window in real candles of the chosen timeframe that starts in the candle containing "now". */
function buildMovingAlertFields(condition, options, last, sameCondition) {
    const amountError = movingAmountError(condition, options.amount);
    if (amountError) return { ok: false, error: amountError };
    const fields = { condition, price: last, base: last, amount: options.amount, dir: upOrDown(condition, last, last) };
    if (options.candles == null) {
        fields.moveInterval = barIntervalFor(options);
        if (!Object.values(TFS).includes(fields.moveInterval)) return { ok: false, error: 'Choose a chart interval.' };
    }
    if (options.candles !== undefined && options.candles !== null) {
        if (condition !== 'moving_up_pct') return { ok: false, error: 'Candles only applies to Moving up %.' };
        if (!isValidCandleCount(options.candles)) return { ok: false, error: ALERT_CANDLE_COUNT_ERROR };
        const interval = barIntervalFor(options);
        Object.assign(fields, { candles: options.candles, candleInterval: interval, windowStartBar: alertCandleWindowStart(interval, alertNow()) });
    }
    if (pendingAlerts().some(x => sameCondition(x) && x.amount === fields.amount && x.candles === fields.candles && x.moveInterval === fields.moveInterval && x.candleInterval === fields.candleInterval)) return { ok: false, error: 'This alert already exists.' };
    return { ok: true, fields };
}

/* -> { ok: true } or { ok: false, error } (error text is shown to the user) */
/* One transaction and one duplicate scan for a whole watchlist. Members retain real symbol IDs for evaluation and logging. */
export function addWatchlistPercentAlerts(symbolInputs, options) {
    const symbols = [...new Set(symbolInputs.map(normalizeAlertSymbol))];
    if (!symbols.length) return { ok: false, error: 'The watchlist is empty.' };
    if (symbols.some(s => !s || !isKnownAlertSymbol(s))) return { ok: false, error: 'Unknown symbol.' };
    const { condition, amount, interval: moveInterval } = options;
    if (!['moving_up_pct', 'moving_down_pct'].includes(condition) || !Object.values(TFS).includes(moveInterval)) return { ok: false, error: 'Choose a percentage move and chart interval.' };
    const invalid = movingAmountError(condition, amount) || triggerError(options, ALERT_TRIGGERS);
    if (invalid) return { ok: false, error: invalid };
    return runAlertTransaction(() => {
        const wanted = new Set(symbols), created = Date.now(), common = commonAlertFields(options, '{{ticker}} {{condition}}');
        let watchlistId;
        for (const a of pendingAlerts()) if (isPriceAlert(a) && a.condition === condition && a.amount === amount && a.moveInterval === moveInterval) {
            wanted.delete(a.s);
            watchlistId ||= matchingWatchlistId(a, common);
        }
        watchlistId ||= newAlertId();
        for (const s of wanted) {
            const last = livePrice(s), priced = isUsablePrice(last);
            const a = { id: newAlertId(), watchlistId, kind: 'price', s, condition, amount, moveInterval, created, fired: 0,
                dir: condition === 'moving_up_pct' ? 'up' : 'down', ...(priced ? { price: last, base: last, lastPrice: last } : {}),
                ...common };
            if (priced) evaluateRollingMove(a, last, alertNow());
            state.alerts.push(a);
        }
        return { ok: true, noop: !wanted.size, added: [...wanted], skipped: symbols.length - wanted.size };
    });
}
export function addAlert(symbolInput, price, options = {}) {
    const symbol = normalizeAlertSymbol(symbolInput);
    if (!symbol) return { ok: false, error: 'Unknown symbol.' };
    const last = livePrice(symbol);
    if (!isMovingCondition(options.condition) && !isUsablePrice(price)) return { ok: false, error: 'Enter a price above 0.' };
    if (!isUsablePrice(last)) return { ok: false, error: 'No live price for this symbol yet.' };
    const invalid = triggerError(options, ALERT_TRIGGERS) || alertIntervalError(options);
    if (invalid) return { ok: false, error: invalid };
    return runAlertTransaction(() => {
        const built = buildPriceAlertFields(symbol, price, options, last);
        if (!built.ok) return built;
        state.alerts.push({
            id: newAlertId(), kind: 'price', s: symbol, ...built.fields, created: Date.now(), fired: 0, lastPrice: last,
            ...commonAlertFields(options, `${symbol} price alert, {{exchange}}:{{ticker}}`),
        });
        if (built.fields.moveInterval) evaluateRollingMove(state.alerts[state.alerts.length - 1], last, alertNow());
        return { ok: true };
    });
}
/* An alert on a drawing of `symbolInput`; `drawing` is the stored drawing object ({ id, type, points, style }). The drawing must exist in the storage of THAT symbol. */
export function addDrawingAlert(symbolInput, drawing, condition, options = {}) {
    const symbol = normalizeAlertSymbol(symbolInput);
    if (!symbol) return { ok: false, error: 'Unknown symbol.' };
    if (!isDrawingAlertable(drawing) || typeof drawing.id !== 'string' || !DRAWING_ID_RE.test(drawing.id)) return { ok: false, error: 'This drawing cannot trigger alerts.' };
    if (!isValidDrawingCondition(drawing.type, condition)) return { ok: false, error: 'Unsupported alert condition for this drawing.' };
    if (!alertableDrawings(symbol).some(d => d.id === drawing.id)) return { ok: false, error: `This drawing no longer exists on ${symbol}.` };
    const last = livePrice(symbol);
    if (!isUsablePrice(last)) return { ok: false, error: 'No live price for this symbol yet.' };
    const invalid = triggerError(options, ALERT_TRIGGERS);
    if (invalid) return { ok: false, error: invalid };
    return runAlertTransaction(() => {
        if (pendingAlerts().some(a => isDrawingAlert(a) && a.s === symbol && a.drawingId === drawing.id && a.condition === condition)) return { ok: false, error: 'This alert already exists.' };
        state.alerts.push({
            id: newAlertId(), kind: 'drawing', s: symbol, drawingId: drawing.id, drawingType: drawing.type, condition, created: Date.now(), fired: 0,
            lastPrice: last, lastTime: alertNow() / MS_PER_SECOND,
            ...commonAlertFields(options, '{{ticker}} {{condition}}'),
        });
        return { ok: true };
    });
}
export const indicatorRegistry = () => INDREG;
/* An indicator whose signals are only valid on a closed candle (its module says `closeOnly`): its alerts never evaluate on the forming one. */
export const indicatorRequiresClose = indicator => indicatorRegistry()?.get(indicator)?.closeOnly === true;
/* -> error text when the registry knows no such indicator or signal; null when fine or when the registry is not loaded yet */
export function indicatorConfigError(indicator, signal, params) {
    const registry = indicatorRegistry();
    if (!registry) return null;
    const module = registry.get(indicator);
    if (!module) return 'Unknown indicator.';
    const def = indicatorConditionDef(indicator, signal);
    if (!def) return 'Unsupported indicator condition.';
    const resolved = resolveIndicatorAlertParams(def.params, params);
    return resolved.ok ? null : resolved.error;
}
export const stableAlertJson = value => JSON.stringify(value, (_, v) => isPlainObject(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v);
function matchingWatchlistId(a, common) {
    return a.watchlistId && ['title', 'message', 'trigger', 'sound', 'notifications', 'closeOnly'].every(k => stableAlertJson(a[k] || null) === stableAlertJson(common[k] || null)) ? a.watchlistId : undefined;
}
export const sameIndicatorConfig = (a, symbol, indicator, signal, interval, settings, params) => isIndicatorAlert(a) && a.s === symbol && a.indicator === indicator && a.signal === signal
    && a.interval === interval && stableAlertJson(a.settings || {}) === stableAlertJson(settings || {}) && stableAlertJson(a.params || {}) === stableAlertJson(params || {});
/* The condition definition of an indicator ({ id, label, params, available }) or null */
export const indicatorConditionDef = (indicator, signal) => { const registry = indicatorRegistry(), module = registry ? registry.get(indicator) : null; return module && Array.isArray(module.alerts) ? module.alerts.find(x => x.id === signal) || null : null; };
export function addIndicatorAlert(symbolInput, indicator, signal, options = {}) {
    return addIndicatorAlerts([symbolInput], indicator, signal, options, false);
}
export function addIndicatorAlerts(symbolInputs, indicator, signal, options = {}, bulk = true) {
    const symbols = [...new Set(symbolInputs.map(normalizeAlertSymbol))];
    if (!symbols.length) return { ok: false, error: 'Watchlist is empty.' };
    if (symbols.some(s => !s || !isKnownAlertSymbol(s))) return { ok: false, error: 'Unknown symbol.' };
    const registry = indicatorRegistry(), module = registry ? registry.get(indicator) : null;
    const condition = indicatorConditionDef(indicator, signal);
    if (!condition || condition.hidden) return { ok: false, error: 'Unsupported indicator condition.' };
    const interval = options.interval || chartIntervalOrDefault();
    if (!isAlertTimeframe(interval)) return { ok: false, error: 'Choose a supported Binance Futures timeframe.' };
    const invalid = triggerError(options, INDICATOR_ALERT_TRIGGERS);
    if (invalid) return { ok: false, error: invalid };
    const settings = isPlainObject(options.settings) ? cloneJson(options.settings) : {};
    if (typeof condition.available === 'function' && !condition.available({ ...module.defaults, ...settings })) return { ok: false, error: 'Needs a different indicator setting (e.g. smoothing on).' };
    const resolved = resolveIndicatorAlertParams(condition.params, options.params);
    if (!resolved.ok) return resolved;
    const params = resolved.params;
    const result = runAlertTransaction(() => {
        const wanted = new Set(symbols), common = { ...commonAlertFields(options, `${module.name} ${signal}, {{exchange}}:{{ticker}}`), ...(indicatorRequiresClose(indicator) ? { closeOnly: true } : {}) };
        let watchlistId;
        for (const a of pendingAlerts()) {
            if (wanted.has(a.s) && sameIndicatorConfig(a, a.s, indicator, signal, interval, settings, params)) {
                wanted.delete(a.s);
                if (bulk) watchlistId ||= matchingWatchlistId(a, common);
            }
        }
        if (!bulk && !wanted.size) return { ok: false, error: 'This alert already exists.' };
        if (bulk) watchlistId ||= newAlertId();
        for (const symbol of wanted) state.alerts.push({
            ...(watchlistId ? { watchlistId } : {}),
            id: newAlertId(), kind: 'indicator', s: symbol, indicator, signal, interval, name: `${module.name} · ${condition.label || signal}`, settings, params,
            ...common,
            created: Date.now(), fired: 0, lastBar: 0,
        });
        return { ok: true, noop: !wanted.size, added: [...wanted], skipped: symbols.length - wanted.size };
    });
    if (result.ok) for (const symbol of result.added) primeIndicatorAlert(symbol, interval);
    return result;
}


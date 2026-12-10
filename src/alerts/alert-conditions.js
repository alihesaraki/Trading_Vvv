/* ---------- Alert conditions: pure rules (no DOM, no storage, no globals) ----------
   Everything here is a function of its arguments, so it can be unit-tested and reused by the engine files alert-eval.js / alert-state.js and the
   UI modules (labels, chart levels, message text). Price alerts and drawing alerts share one result shape:
     { state, crossed }
   `state`   - the condition is true for the current tick (what "Only once" tests).
   `crossed` - it just became true on this tick (what "Every time" tests, so a price that stays beyond a level does not fire
               on every tick). Pure crossing conditions have state === crossed. */

const ALERT_EXCHANGE_NAME = 'BINANCE';
export const MS_PER_SECOND = 1000, MS_PER_MINUTE = 60 * MS_PER_SECOND, MS_PER_HOUR = 60 * MS_PER_MINUTE, MS_PER_DAY = 24 * MS_PER_HOUR, MS_PER_WEEK = 7 * MS_PER_DAY;
const EPOCH_TO_FIRST_MONDAY_MS = 4 * MS_PER_DAY; /* 1970-01-01 was a Thursday; Binance weekly candles open on Monday 00:00 UTC */
/* Every timeframe an alert may be bound to (the chart's own list, in Binance's spelling) */
export const ALERT_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'];
const ALERT_INTERVAL_MS = {
    '1m': MS_PER_MINUTE, '3m': 3 * MS_PER_MINUTE, '5m': 5 * MS_PER_MINUTE, '15m': 15 * MS_PER_MINUTE, '30m': 30 * MS_PER_MINUTE,
    '1h': MS_PER_HOUR, '2h': 2 * MS_PER_HOUR, '4h': 4 * MS_PER_HOUR, '6h': 6 * MS_PER_HOUR, '8h': 8 * MS_PER_HOUR, '12h': 12 * MS_PER_HOUR,
    '1d': MS_PER_DAY, '3d': 3 * MS_PER_DAY, '1w': MS_PER_WEEK,
};
const rollingMoves = new WeakMap();
const MAX_SAVED_ROLLING_POINTS = 48, ROLLING_FUTURE_TOLERANCE_MS = MS_PER_MINUTE;
/* Starts the alert's history over. The empty window is deliberate: it is what stops a saved copy (see importRollingMove) from refilling an alert that was just edited, resumed or restarted. */
export function resetRollingMove(a) { rollingMoves.set(a, { points: [], head: 0, held: false }); }
/* Only undominated extrema can become a future reference. Each tick enters and leaves once. */
export function evaluateRollingMove(a, price, now) {
    let w = rollingMoves.get(a);
    if (!w || now < w.time) { w = { points: [], head: 0, held: false }; rollingMoves.set(a, w); }
    let cutoff = now - ALERT_INTERVAL_MS[a.moveInterval];
    if (a.moveInterval === '1M') {
        const d = new Date(now), day = d.getUTCDate();
        d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1);
        const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
        d.setUTCDate(Math.min(day, last)); cutoff = +d;
    }
    const q = w.points, up = a.condition === 'moving_up_pct';
    while (w.head < q.length && q[w.head].time < cutoff) w.head++;
    const reference = q[w.head]?.price;
    const qualifies = value => reference !== undefined && (up ? value >= reference + reference * a.amount / 100 : value <= reference - reference * a.amount / 100);
    const state = qualifies(price), crossed = state && !(w.held && qualifies(w.last));
    while (q.length > w.head && (up ? q[q.length - 1].price >= price : q[q.length - 1].price <= price)) q.pop();
    q.push({ time: now, price });
    if (w.head > 128 && w.head * 2 >= q.length) { w.points = q.slice(w.head); w.head = 0; }
    w.held = state; w.last = price; w.time = now;
    return { state, crossed };
}

/* ---------- Rolling Move history that outlives the page ----------
   The window above lives in memory, keyed by the alert object, so a reload or a hand-over to another leader tab would start it empty. These
   functions turn it into plain data (exportRollingMove) and back (importRollingMove); where the data is kept is alert-storage.js's business. */
/* What a saved window must still match to describe THIS alert: the rule, and `crossingSince`, which every edit, resume and restart moves. */
export const rollingMoveSignature = a => [a.condition, a.moveInterval, a.amount, a.crossingSince ?? 0].join('|');
/* A shorter list is only ever less sensitive: with a middle point gone the reference becomes the next more extreme point, so a move can be
   reported later than it could have been, never earlier or when it did not happen. */
const thinRollingPoints = points => {
    if (points.length <= MAX_SAVED_ROLLING_POINTS) return points;
    const step = (points.length - 1) / (MAX_SAVED_ROLLING_POINTS - 1);
    return Array.from({ length: MAX_SAVED_ROLLING_POINTS }, (_, i) => points[Math.round(i * step)]);
};
/* -> undefined when this context holds no window for the alert, null when the window is empty, otherwise a JSON-safe copy */
export function exportRollingMove(a) {
    const w = rollingMoves.get(a);
    if (!w) return undefined;
    const live = w.points.slice(w.head);
    if (!live.length) return null;
    return { signature: rollingMoveSignature(a), held: w.held, last: w.last, time: w.time, points: thinRollingPoints(live).map(p => [p.time, p.price]) };
}
/* Saved data is untrusted: it must match the alert and keep the shape the algorithm guarantees (times never go back, and the queue of an
   upward alert only holds rising prices, of a downward one falling prices). */
function isRollingSnapshot(a, snapshot, now) {
    if (!snapshot || typeof snapshot !== 'object' || snapshot.signature !== rollingMoveSignature(a) || typeof snapshot.held !== 'boolean') return false;
    if (!isUsablePrice(snapshot.last) || !Number.isFinite(snapshot.time) || snapshot.time > now + ROLLING_FUTURE_TOLERANCE_MS) return false;
    const points = snapshot.points;
    if (!Array.isArray(points) || !points.length || points.length > MAX_SAVED_ROLLING_POINTS) return false;
    const rising = a.condition === 'moving_up_pct';
    let previous;
    for (const point of points) {
        if (!Array.isArray(point) || point.length !== 2) return false;
        const [time, price] = point;
        if (!Number.isFinite(time) || !isUsablePrice(price) || time > snapshot.time) return false;
        if (previous && (time < previous[0] || (rising ? price <= previous[1] : price >= previous[1]))) return false;
        previous = point;
    }
    return true;
}
/* Gives the alert its saved window. Never replaces a window that already exists. -> whether the snapshot was used */
export function importRollingMove(a, snapshot, now) {
    if (rollingMoves.has(a) || !isRollingSnapshot(a, snapshot, now)) return false;
    /* `time` is capped at now: the clock correction may not be known yet, and evaluateRollingMove restarts a window whose time lies ahead of the tick. */
    rollingMoves.set(a, { points: snapshot.points.map(([time, price]) => ({ time, price })), head: 0, held: snapshot.held, last: snapshot.last, time: Math.min(snapshot.time, now) });
    return true;
}
/* The stored list is rebuilt as new objects after another tab saved it: the window follows the alert as long as the alert is the same rule. */
export function transferRollingMove(from, to) {
    const w = from && rollingMoves.get(from);
    if (w && !rollingMoves.has(to) && rollingMoveSignature(from) === rollingMoveSignature(to)) rollingMoves.set(to, w);
}

const MONTHS_PER_YEAR = 12;
const PERCENT = 100;

/* The legacy condition of alerts saved before conditions existed: the direction is fixed at creation and the test is level-based. */
export const LEGACY_LEVEL_CONDITION = 'level';
export const PRICE_ALERT_CONDITIONS = [
    { id: 'crossing', label: 'Crossing', inputs: 'level' },
    { id: 'moving_up_pct', label: 'Moving up %', inputs: 'percent' },
    { id: 'moving_down_pct', label: 'Moving down %', inputs: 'percent' },
];
const PRICE_CONDITION_BY_ID = Object.fromEntries(PRICE_ALERT_CONDITIONS.map(c => [c.id, c]));
export const priceConditionDef = id => PRICE_CONDITION_BY_ID[id] || null;
export const isValidPriceCondition = id => id === LEGACY_LEVEL_CONDITION || id in PRICE_CONDITION_BY_ID;
export const isMovingCondition = id => priceConditionDef(id)?.inputs === 'percent';

export const ALERT_TRIGGERS = ['once', 'every'];
export const ALERT_TRIGGER_LABELS = { once: 'Only once', every: 'Every time' };
/* indicator alerts offer the same two modes */
export const INDICATOR_ALERT_TRIGGERS = ['once', 'every'];
export const INDICATOR_TRIGGER_LABELS = { once: 'Only once', every: 'Every time' };

export const ALERT_SOUND_IDS = ['chime', 'beep', 'bell', 'alarm', 'pulse'];
export const ALERT_NOTIFICATION_CHANNELS = ['popup', 'toast', 'sound', 'browser', 'app', 'plain']; /* 'app' and 'plain' are the legacy names of 'toast' */
export const normalizedAlertChannels = channels => {
    const valid = channels.filter(x => ALERT_NOTIFICATION_CHANNELS.includes(x));
    return valid.length ? valid : ['toast'];
};
export const DEFAULT_ALERT_NOTIFICATIONS = ['toast', 'sound'];
export const ALERT_MESSAGE_PLACEHOLDERS = ['ticker', 'exchange', 'condition', 'close', 'price', 'interval', 'time', 'timenow', 'name'];
/* {{price2}} was the second level of the removed channel conditions. Messages saved with it keep working: it renders empty instead of
   leaking the raw token into the notification. It is deliberately not offered as a chip in ALERT_MESSAGE_PLACEHOLDERS. */
const LEGACY_EMPTY_PLACEHOLDERS = { price2: '' };

/* ---------- Bars ---------- */
/* Number of the candle of `interval` that contains `ms`; two ticks share a bar exactly when their numbers are equal. */
export function alertBarIndex(interval, ms) {
    if (interval === '1M') { const d = new Date(ms); return d.getUTCFullYear() * MONTHS_PER_YEAR + d.getUTCMonth(); }
    if (interval === '1w') return Math.floor((ms - EPOCH_TO_FIRST_MONDAY_MS) / MS_PER_WEEK);
    const step = ALERT_INTERVAL_MS[interval] || MS_PER_MINUTE;
    return Math.floor(ms / step);
}

/* ---------- Shared input rules: the dialog and the engine validate with the same functions ---------- */
export const MAX_ALERT_CANDLES = 10000;
export const isUsablePrice = value => Number.isFinite(value) && value > 0;
export const isAlertTimeframe = id => ALERT_TIMEFRAMES.includes(id);
/* "" -> undefined (no limit), "4" -> 4, anything that is not a whole number of 1..MAX -> NaN */
export function parseAlertCandleCount(text) {
    const trimmed = String(text == null ? '' : text).trim();
    if (!trimmed) return undefined;
    const count = /^\d{1,5}$/.test(trimmed) ? Number(trimmed) : NaN;
    return Number.isInteger(count) && count >= 1 && count <= MAX_ALERT_CANDLES ? count : NaN;
}
export const ALERT_CANDLE_COUNT_ERROR = `Candles must be a whole number, 1 to ${MAX_ALERT_CANDLES}.`;
export const isValidCandleCount = count => Number.isInteger(count) && count >= 1 && count <= MAX_ALERT_CANDLES;
/* -> error text or null */
export function movingAmountError(condition, amount) {
    if (!isUsablePrice(amount)) return 'Enter an amount above 0.';
    if (condition === 'moving_down_pct' && amount >= PERCENT) return 'A percentage drop must be below 100%.';
    return null;
}

/* ---------- Candle windows ("Moving up %" with a Number of Candles) ----------
   The window is bound to the timeframe chosen when the alert was made and counted in real candles of THAT timeframe
   (alertBarIndex), never in guessed durations and never from the chart's current timeframe. The reference candle is the one that
   contains the moment the reference price was taken; the window covers the rest of it plus the next \`candles\` full candles.
   It is over as soon as a tick falls into a later candle, so missing candles, a late tick after a reconnect or a closed tab can never
   stretch it, and an elapsed window is a fact of the clock that nothing can reopen except an explicit restart. */
export const hasCandleWindow = a => Number.isInteger(a.candles) && Number.isInteger(a.windowStartBar) && isAlertTimeframe(a.candleInterval);
export const alertCandleWindowStart = (interval, now) => alertBarIndex(interval, now);
const lastEligibleCandle = a => a.windowStartBar + a.candles;
export const alertCandleWindowElapsed = (a, now) => hasCandleWindow(a) && alertBarIndex(a.candleInterval, now) > lastEligibleCandle(a);
/* candles still to come after the one containing `now` (0 = this is the last eligible candle) */
export const alertCandlesRemaining = (a, now) => (hasCandleWindow(a) ? Math.max(0, lastEligibleCandle(a) - alertBarIndex(a.candleInterval, now)) : null);

/* ---------- Indicator alert parameters (a level, a distance...): numbers that belong to the ALERT, not to the indicator ---------- */
export const MAX_ALERT_PARAMS = 8;
/* defs = the condition's [{ k, l, min, max, step, def }]; given = what the caller supplied -> { ok, params } with defaults filled in, or { ok: false, error } */
export function resolveIndicatorAlertParams(defs, given) {
    const out = {}, src = isPlainObjectValue(given) ? given : {}, known = new Set((defs || []).map(x => x.k));
    for (const key of Object.keys(src)) if (!known.has(key)) return { ok: false, error: `Unknown alert option "${key}".` };
    for (const x of defs || []) {
        const raw = src[x.k] === undefined ? x.def : src[x.k], v = typeof raw === 'number' ? raw : NaN;
        if (!Number.isFinite(v) || v < x.min || v > x.max) return { ok: false, error: `${x.l} must be a number from ${x.min} to ${x.max}.` };
        out[x.k] = v;
    }
    return { ok: true, params: out };
}
const isPlainObjectValue = value => !!value && typeof value === 'object' && !Array.isArray(value);

/* ---------- Price conditions ---------- */
/* Is the condition true for `price`? Crossing is event-style (it has no state) and returns null. */
export function priceConditionHolds(spec, price) {
    const { condition, price: level, base, amount, dir } = spec;
    switch (condition) {
        case LEGACY_LEVEL_CONDITION: return dir === 'up' ? price >= level : price <= level;
        case 'moving_up_pct': return price >= base * (1 + amount / PERCENT);
        case 'moving_down_pct': return price <= base * (1 - amount / PERCENT);
        default: return null;
    }
}
const priceCrossesLevel = (level, previous, current) => (previous < level && current >= level) || (previous > level && current <= level);
/* A crossing proved by OHLC alone: open precedes both extremes and close follows both.
   Never assume that the high preceded the low (or vice versa). */
export function candleProvesCrossing(level, open, high, low, close) {
    if (![level, open, high, low, close].every(v => Number.isFinite(v) && v > 0) || low > Math.min(open, close) || high < Math.max(open, close)) return false;
    const up = (open < level && high >= level) || (low < level && close >= level);
    const down = (open > level && low <= level) || (high > level && close <= level);
    return up || down || (low < level && high > level);
}
/* -> { state, crossed } for one tick from `previous` to `current` */
export function evaluatePriceTick(spec, previous, current) {
    if (spec.condition === 'crossing') {
        const crossed = priceCrossesLevel(spec.price, previous, current);
        return { state: crossed, crossed };
    }
    const state = priceConditionHolds(spec, current);
    return { state, crossed: state && !priceConditionHolds(spec, previous) };
}
/* Price levels worth drawing on the chart for a price alert: [{ price, label }] */
export function alertChartLevels(a) {
    if (a.moveInterval || a.kind === 'indicator' || a.kind === 'drawing') return [];
    const condition = a.condition || LEGACY_LEVEL_CONDITION;
    if (isMovingCondition(condition)) {
        const up = condition === 'moving_up_pct', delta = a.base * a.amount / PERCENT;
        return [{ price: up ? a.base + delta : a.base - delta, label: up ? '↑' : '↓' }];
    }
    return [{ price: a.price, field: 'price', label: a.dir === 'down' ? '↓' : '↑' }];
}

/* ---------- Drawing alerts ---------- */
export const DRAWING_ALERT_TYPES = ['hline', 'hray', 'trend', 'arrow', 'vline', 'rect', 'pchannel'];
export const DRAWING_TYPE_LABELS = { hline: 'Horizontal line', hray: 'Horizontal ray', trend: 'Trend line', arrow: 'Arrow', vline: 'Vertical line', rect: 'Rectangle', pchannel: 'Parallel channel' };
const LINE_DRAWING_CONDITIONS = [{ id: 'crossing', label: 'Crossing' }, { id: 'crossing_up', label: 'Crossing up' }, { id: 'crossing_down', label: 'Crossing down' }];
const SHAPE_DRAWING_CONDITIONS = [{ id: 'entering', label: 'Entering' }, { id: 'exiting', label: 'Exiting' }, { id: 'inside', label: 'Inside' }, { id: 'outside', label: 'Outside' }];
const TIME_DRAWING_CONDITIONS = [{ id: 'crossing', label: 'Time reached' }];
export function drawingAlertConditions(type) {
    if (type === 'vline') return TIME_DRAWING_CONDITIONS;
    if (type === 'rect' || type === 'pchannel') return SHAPE_DRAWING_CONDITIONS;
    return DRAWING_ALERT_TYPES.includes(type) ? LINE_DRAWING_CONDITIONS : [];
}
export const isValidDrawingCondition = (type, id) => drawingAlertConditions(type).some(c => c.id === id);
export const isDrawingAlertable = drawing => !!drawing && DRAWING_ALERT_TYPES.includes(drawing.type) && Array.isArray(drawing.points)
    && drawing.points.length >= (drawing.type === 'pchannel' ? 3 : ['trend', 'arrow', 'rect'].includes(drawing.type) ? 2 : 1);

if (typeof window !== "undefined") window.isDrawingAlertable = isDrawingAlertable; /* the drawings bundle asks through window (separate bundle) */

function lineValueAt(from, to, timeSec) {
    const run = to.time - from.time;
    return run === 0 ? null : from.price + (to.price - from.price) * (timeSec - from.time) / run;
}
/* A trend line or channel only exists between its anchors unless it is extended to the left / right. */
function isWithinExtent(drawing, timeSec) {
    const times = drawing.points.slice(0, 2).map(p => p.time), style = drawing.style || {};
    if (!style.extL && timeSec < Math.min(...times)) return false;
    return !!style.extR || timeSec <= Math.max(...times);
}
/* What a drawing means at `timeSec` (UTC seconds, the unit drawings are stored in):
   { kind: 'line', value } | { kind: 'band', low, high } | { kind: 'time', time } | null when it does not exist at that moment. */
export function drawingAlertLevel(drawing, timeSec) {
    if (!isDrawingAlertable(drawing)) return null;
    const [a, b, q] = drawing.points;
    switch (drawing.type) {
        case 'hline': return { kind: 'line', value: a.price };
        case 'hray': return timeSec >= a.time ? { kind: 'line', value: a.price } : null;
        case 'vline': return { kind: 'time', time: a.time };
        case 'arrow':
        case 'trend': {
            if (!isWithinExtent(drawing, timeSec)) return null;
            const value = lineValueAt(a, b, timeSec);
            return value === null ? null : { kind: 'line', value };
        }
        case 'rect':
            if (timeSec < Math.min(a.time, b.time) || timeSec > Math.max(a.time, b.time)) return null;
            return { kind: 'band', ...bandOf(a.price, b.price) };
        case 'pchannel': {
            if (!isWithinExtent(drawing, timeSec)) return null;
            const base = lineValueAt(a, b, timeSec), anchor = lineValueAt(a, b, q.time);
            if (base === null || anchor === null) return null;
            return { kind: 'band', ...bandOf(base, base + (q.price - anchor)) };
        }
        default: return null;
    }
}
const bandOf = (x, y) => ({ low: Math.min(x, y), high: Math.max(x, y) });
const isInsideBand = (price, band) => !!band && price >= band.low && price <= band.high;

/* -> { state, crossed } for a tick from `previous` { price, time } to `current` { price, time }; time is in UTC seconds. */
export function evaluateDrawingTick(drawing, condition, previous, current) {
    const before = drawingAlertLevel(drawing, previous.time), now = drawingAlertLevel(drawing, current.time);
    if (!now) return { state: false, crossed: false };
    if (now.kind === 'time') {
        const crossed = previous.time < now.time && current.time >= now.time;
        return { state: crossed, crossed };
    }
    if (now.kind === 'line') {
        if (!before || before.kind !== 'line') return { state: false, crossed: false };
        const priorGap = previous.price - before.value, currentGap = current.price - now.value;
        const up = priorGap < 0 && currentGap >= 0, down = priorGap > 0 && currentGap <= 0;
        const crossed = condition === 'crossing_up' ? up : condition === 'crossing_down' ? down : up || down;
        return { state: crossed, crossed };
    }
    const wasInside = isInsideBand(previous.price, before), isInside = isInsideBand(current.price, now);
    if (condition === 'entering') { const crossed = !wasInside && isInside; return { state: crossed, crossed }; }
    if (condition === 'exiting') { const crossed = wasInside && !isInside; return { state: crossed, crossed }; }
    const state = condition === 'outside' ? !isInside : isInside;
    const wasState = condition === 'outside' ? !!before && !wasInside : wasInside;
    return { state, crossed: state && !wasState };
}

/* ---------- Labels and message text ---------- */
export const conditionLabel = (a) => {
    if (a.kind === 'drawing') return (drawingAlertConditions(a.drawingType).find(c => c.id === a.condition) || {}).label || a.condition;
    const def = priceConditionDef(a.condition);
    return def ? def.label : (a.dir === 'down' ? 'Crossing down' : 'Crossing up');
};
/* One line describing what an alert waits for, e.g. "Crossing 3,250.40" or "Moving up % 2%". `fmt(symbol, price)` formats prices. */
export function alertConditionSummary(a, fmt) {
    if (a.kind === 'indicator') return a.name || `${a.indicator} ${a.signal}`;
    if (a.kind === 'drawing') return `${conditionLabel(a)} · ${DRAWING_TYPE_LABELS[a.drawingType] || 'Drawing'}`;
    const condition = a.condition || LEGACY_LEVEL_CONDITION;
    if (condition === LEGACY_LEVEL_CONDITION) return `${a.dir === 'up' ? '≥' : '≤'} ${fmt(a.s, a.price)}`;
    const def = priceConditionDef(condition);
    if (def.inputs === 'percent') return `${def.label} ${a.amount}%${a.moveInterval ? ` within ${a.moveInterval}` : ''}`;
    return `${def.label} ${fmt(a.s, a.price)}`;
}
export const alertDisplayTitle = (a, fmt) => a.title || `${a.s} · ${alertConditionSummary(a, fmt)}`;
export const defaultAlertMessage = a => (a.kind === 'indicator' ? `${a.name || a.indicator}, {{exchange}}:{{ticker}}` : `{{ticker}} {{condition}}`);

export function formatAlertMessage(template, values) {
    return String(template).replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, key) => (Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : whole));
}
/* The level an alert watches: the target of a moving alert (reference +/- amount), the stored price of every other price alert. */
function alertLevelPrice(a) {
    if (a.kind === 'indicator' || a.kind === 'drawing') return NaN;
    const levels = alertChartLevels(a);
    return levels.length ? levels[0].price : NaN;
}
/* The values a message template may use. `fmt(symbol, price)` formats prices; `now` is injected so the result is deterministic. */
function alertMessageValues(a, fmt, now) {
    const stamp = ms => new Date(ms).toISOString();
    return {
        ticker: a.s, exchange: ALERT_EXCHANGE_NAME, condition: alertConditionSummary(a, fmt), name: a.title || '',
        close: Number.isFinite(a.hit) ? fmt(a.s, a.hit) : '', price: Number.isFinite(alertLevelPrice(a)) ? fmt(a.s, alertLevelPrice(a)) : '',
        interval: a.moveInterval || a.interval || a.candleInterval || '',
        time: stamp(a.lastTriggered || a.fired || now), timenow: stamp(now),
        ...LEGACY_EMPTY_PLACEHOLDERS,
    };
}
export const alertNotificationText = (a, fmt, now) => formatAlertMessage(a.message || defaultAlertMessage(a), alertMessageValues(a, fmt, now));

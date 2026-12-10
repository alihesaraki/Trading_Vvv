/*
 * Unit tests — app/data/alert-conditions.js
 *
 * Module under test: the pure alert rules shared by the alert engine, the alert dialog and the chart overlays:
 * bar indexing, input validation, candle windows, price-condition evaluation, drawing-alert evaluation and
 * message/label text.
 * Expected behaviour: every evaluator returns `{ state, crossed }` — `state` is "condition holds now",
 * `crossed` is "it became true on this tick" — so an alert set to "Every time" cannot fire on every tick while
 * a price stays beyond its level. Validation never throws; it returns an error string, NaN or `{ ok: false }`.
 * Dependencies: none (the fragment is documented as having no DOM, storage or globals). No mocks; the price
 * formatter that callers inject is replaced by a trivial deterministic function.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../tests/helpers/load-fragments.mjs';

const { context, exposed } = loadFragments({
  bundle: 'app',
  files: ['alerts/alert-conditions.js'],
  expose: [
    'candleProvesCrossing', 'MAX_ALERT_CANDLES', 'ALERT_CANDLE_COUNT_ERROR', 'ALERT_TIMEFRAMES', 'isValidCandleCount', 'isAlertTimeframe',
    'isValidPriceCondition', 'isMovingCondition', 'hasCandleWindow', 'alertCandleWindowStart',
    'alertCandleWindowElapsed', 'alertCandlesRemaining', 'isValidDrawingCondition', 'isDrawingAlertable',
    'conditionLabel', 'alertDisplayTitle', 'alertNotificationText', 'PRICE_ALERT_CONDITIONS',
  ],
});
const rules = { ...context, ...exposed };

const MS_PER_HOUR = 3_600_000;

test('rolling moves use only ordered prices in the trailing window, inclusive of its start', () => {
  for (const [condition, level, inside] of [['moving_up_pct', 120, 110], ['moving_down_pct', 80, 90]]) {
    const a = {condition, amount: 20, moveInterval: '5m'};
    const tick = (time, price) => rules.evaluateRollingMove(a, price, time).crossed;
    assert.equal(tick(0, 100), false);
    assert.equal(tick(300001, level), false, 'stale reference must not trigger');
    assert.equal(tick(400000, 100), false);
    assert.equal(tick(700000, level), true, 'exact five-minute move long after creation');
    assert.equal(tick(700001, level), false);
    assert.equal(tick(800000, 100), false);
    assert.equal(tick(800001, inside), false);
    assert.equal(tick(800002, level), true, 'fresh excursion re-arms');
  }
});
const formatPrice = (_symbol, price) => price.toFixed(2);

test('closed minute proves a wick crossing even when the close returns below; invalid or untouched ranges do not', () => {
  const f = rules.candleProvesCrossing;
  assert.equal(f(100, 98, 101, 97, 99), true, 'wick above the level, close back below');
  assert.equal(f(100, 98, 99, 97, 99), false, 'range never reaches the level');
  assert.equal(f(100, 102, 103, 100, 101), true, 'wick below the level, close back above');
  assert.equal(f(100, 98, 97, 96, 99), false, 'inconsistent OHLC is not proof');
});

/* ---------- Bars ---------- */

test('alertBarIndex: two ticks share a bar exactly when their indices are equal', () => {
  assert.equal(rules.alertBarIndex('1m', 0), rules.alertBarIndex('1m', 59_999));
  assert.notEqual(rules.alertBarIndex('1m', 59_999), rules.alertBarIndex('1m', 60_000));
  assert.equal(rules.alertBarIndex('4h', 4 * MS_PER_HOUR - 1), 0);
  assert.equal(rules.alertBarIndex('4h', 4 * MS_PER_HOUR), 1);
});

test('alertBarIndex: weekly bars open on Monday 00:00 UTC (Binance), not on the epoch Thursday', () => {
  const monday = Date.UTC(2024, 0, 1);
  const sundayEnd = Date.UTC(2024, 0, 7, 23, 59, 59, 999);
  const nextMonday = Date.UTC(2024, 0, 8);
  assert.equal(rules.alertBarIndex('1w', monday), rules.alertBarIndex('1w', sundayEnd));
  assert.equal(rules.alertBarIndex('1w', nextMonday), rules.alertBarIndex('1w', monday) + 1);
});

test('alertBarIndex: monthly bars follow calendar months of different length', () => {
  assert.equal(rules.alertBarIndex('1M', Date.UTC(2024, 0, 31, 23)), rules.alertBarIndex('1M', Date.UTC(2024, 0, 1)));
  assert.equal(rules.alertBarIndex('1M', Date.UTC(2024, 1, 1)), rules.alertBarIndex('1M', Date.UTC(2024, 0, 1)) + 1);
  assert.equal(rules.alertBarIndex('1M', Date.UTC(2025, 0, 1)), rules.alertBarIndex('1M', Date.UTC(2024, 0, 1)) + 12);
});

/* ---------- Input validation ---------- */

test('parseAlertCandleCount: blank means "no limit"; anything but a whole number in range is NaN', () => {
  assert.equal(rules.parseAlertCandleCount(''), undefined);
  assert.equal(rules.parseAlertCandleCount(null), undefined);
  assert.equal(rules.parseAlertCandleCount('  7 '), 7);
  assert.equal(rules.parseAlertCandleCount(String(rules.MAX_ALERT_CANDLES)), rules.MAX_ALERT_CANDLES);
  for (const rejected of ['0', '10001', '1.5', '-3', 'abc', '1e3', '123456']) {
    assert.ok(Number.isNaN(rules.parseAlertCandleCount(rejected)), `"${rejected}" must be rejected`);
  }
});

test('isValidCandleCount only accepts integers in 1..MAX', () => {
  assert.equal(rules.isValidCandleCount(1), true);
  assert.equal(rules.isValidCandleCount(rules.MAX_ALERT_CANDLES), true);
  for (const bad of [0, rules.MAX_ALERT_CANDLES + 1, 2.5, NaN, '3', undefined]) assert.equal(rules.isValidCandleCount(bad), false, String(bad));
});

test('movingAmountError rejects non-positive amounts and drops of 100% or more', () => {
  assert.equal(rules.movingAmountError('moving_up_pct', 0), 'Enter an amount above 0.');
  assert.equal(rules.movingAmountError('moving_up_pct', NaN), 'Enter an amount above 0.');
  assert.equal(rules.movingAmountError('moving_down_pct', 100), 'A percentage drop must be below 100%.');
  assert.equal(rules.movingAmountError('moving_down_pct', 99.5), null);
  assert.equal(rules.movingAmountError('moving_up_pct', 250), null, 'an up-move has no upper bound');
});

test('resolveIndicatorAlertParams fills defaults and rejects unknown, non-numeric or out-of-range values', () => {
  const definitions = [{ k: 'pct', l: 'Distance (%)', min: 0.01, max: 100, def: 2 }];
  assert.deepEqual(toHostValue(rules.resolveIndicatorAlertParams(definitions, {})), { ok: true, params: { pct: 2 } });
  assert.deepEqual(toHostValue(rules.resolveIndicatorAlertParams(definitions, null)), { ok: true, params: { pct: 2 } });
  assert.deepEqual(toHostValue(rules.resolveIndicatorAlertParams(definitions, { pct: 5 })), { ok: true, params: { pct: 5 } });
  assert.equal(rules.resolveIndicatorAlertParams(definitions, { pct: 0 }).ok, false);
  assert.equal(rules.resolveIndicatorAlertParams(definitions, { pct: '5' }).ok, false, 'strings are not coerced');
  assert.match(rules.resolveIndicatorAlertParams(definitions, { nope: 1 }).error, /Unknown alert option "nope"/);
  assert.deepEqual(toHostValue(rules.resolveIndicatorAlertParams(undefined, {})), { ok: true, params: {} });
});

test('price alerts offer exactly Crossing, Moving up % and Moving down %', () => {
  assert.deepEqual(toHostValue(rules.PRICE_ALERT_CONDITIONS.map(c => c.id)), ['crossing', 'moving_up_pct', 'moving_down_pct']);
  assert.deepEqual(toHostValue(rules.PRICE_ALERT_CONDITIONS.map(c => c.label)), ['Crossing', 'Moving up %', 'Moving down %']);
});

test('condition registries agree with each other (every price condition is valid and classified)', () => {
  assert.ok(rules.isValidPriceCondition('level'), 'legacy alerts stay valid');
  for (const { id, inputs } of rules.PRICE_ALERT_CONDITIONS) {
    assert.ok(rules.isValidPriceCondition(id), id);
    assert.equal(rules.isMovingCondition(id), inputs === 'percent', id);
  }
  assert.equal(rules.isValidPriceCondition('made_up'), false);
});

test('the removed price conditions are no longer valid', () => {
  for (const id of ['crossing_up', 'crossing_down', 'greater', 'less', 'entering', 'exiting', 'inside', 'outside', 'moving_up', 'moving_down']) {
    assert.equal(rules.isValidPriceCondition(id), false, id);
    assert.equal(rules.isMovingCondition(id), false, id);
  }
});

/* ---------- Candle windows ---------- */

test('candle window: ends as soon as a tick lands in a later candle and counts remaining candles', () => {
  const windowStart = rules.alertCandleWindowStart('1h', 10 * MS_PER_HOUR + 5);
  const alert = { candles: 2, windowStartBar: windowStart, candleInterval: '1h' };
  assert.equal(rules.hasCandleWindow(alert), true);

  assert.equal(rules.alertCandlesRemaining(alert, 10 * MS_PER_HOUR), 2);
  assert.equal(rules.alertCandlesRemaining(alert, 11 * MS_PER_HOUR), 1);
  assert.equal(rules.alertCandlesRemaining(alert, 12 * MS_PER_HOUR + 30 * 60_000), 0, 'last eligible candle');
  assert.equal(rules.alertCandleWindowElapsed(alert, 12 * MS_PER_HOUR + 30 * 60_000), false);
  assert.equal(rules.alertCandleWindowElapsed(alert, 13 * MS_PER_HOUR), true);
});

test('candle window helpers ignore alerts without a (valid) window', () => {
  assert.equal(rules.hasCandleWindow({}), false);
  assert.equal(rules.hasCandleWindow({ candles: 2, windowStartBar: 1, candleInterval: '7m' }), false);
  assert.equal(rules.alertCandleWindowElapsed({}, Date.now()), false);
  assert.equal(rules.alertCandlesRemaining({}, Date.now()), null);
});

/* ---------- Price conditions ---------- */

test('crossing fires only on the tick that crosses the level, in either direction', () => {
  const at = (condition, previous, current) => rules.evaluatePriceTick({ condition, price: 100 }, previous, current);
  assert.deepEqual(toHostValue(at('crossing', 99, 100)), { state: true, crossed: true });
  assert.equal(at('crossing', 101, 102).crossed, false, 'already above: no new cross');
  assert.equal(at('crossing', 101, 100).crossed, true);
  assert.equal(at('crossing', 99, 101).crossed, true);
  assert.equal(at('crossing', 101, 99).crossed, true);
  assert.equal(at('crossing', 100, 100).crossed, false, 'touching without moving is not a cross');
});

test('legacy "level" alerts keep their saved direction (>= for up, <= for down)', () => {
  assert.equal(rules.priceConditionHolds({ condition: 'level', price: 100, dir: 'up' }, 100), true);
  assert.equal(rules.priceConditionHolds({ condition: 'level', price: 100, dir: 'down' }, 100), true);
  assert.equal(rules.priceConditionHolds({ condition: 'level', price: 100, dir: 'up' }, 99), false);
});

test('moving conditions measure from the stored reference price', () => {
  const up = { condition: 'moving_up_pct', base: 100, amount: 50 };
  assert.deepEqual(toHostValue(rules.evaluatePriceTick(up, 140, 150)), { state: true, crossed: true });
  assert.deepEqual(toHostValue(rules.evaluatePriceTick(up, 151, 152)), { state: true, crossed: false });
  assert.equal(rules.priceConditionHolds({ condition: 'moving_down_pct', base: 200, amount: 10 }, 180), true);
  assert.equal(rules.priceConditionHolds({ condition: 'moving_down_pct', base: 200, amount: 10 }, 181), false);
  assert.equal(rules.priceConditionHolds({ condition: 'moving_up_pct', base: 100, amount: 5 }, 105), true);
});

test('alertChartLevels: where each kind of alert is drawn on the chart', () => {
  assert.deepEqual(toHostValue(rules.alertChartLevels({ condition: 'moving_up_pct', base: 100, amount: 5 })), [{ price: 105, label: '↑' }]);
  assert.deepEqual(toHostValue(rules.alertChartLevels({ condition: 'moving_down_pct', base: 100, amount: 7 })), [{ price: 93, label: '↓' }]);
  assert.deepEqual(toHostValue(rules.alertChartLevels({ condition: 'crossing', price: 50, dir: 'down' })), [{ price: 50, field: 'price', label: '↓' }]);
  assert.deepEqual(toHostValue(rules.alertChartLevels({ kind: 'indicator' })), []);
  assert.deepEqual(toHostValue(rules.alertChartLevels({ kind: 'drawing' })), []);
});

/* ---------- Drawing alerts ---------- */

const trendLine = (style = {}) => ({ type: 'trend', style, points: [{ time: 0, price: 100 }, { time: 100, price: 200 }] });

test('drawingAlertLevel: a trend line exists only between its anchors unless extended', () => {
  assert.deepEqual(toHostValue(rules.drawingAlertLevel(trendLine(), 50)), { kind: 'line', value: 150 });
  assert.equal(rules.drawingAlertLevel(trendLine(), 150), null, 'right of the last anchor, not extended');
  assert.deepEqual(toHostValue(rules.drawingAlertLevel(trendLine({ extR: true }), 150)), { kind: 'line', value: 250 });
  assert.equal(rules.drawingAlertLevel(trendLine(), -10), null, 'left of the first anchor, not extended');
  assert.deepEqual(toHostValue(rules.drawingAlertLevel(trendLine({ extL: true }), -10)), { kind: 'line', value: 90 });
});

test('drawingAlertLevel: horizontal ray, vertical line, rectangle and parallel channel', () => {
  const hray = { type: 'hray', points: [{ time: 100, price: 50 }] };
  assert.equal(rules.drawingAlertLevel(hray, 99), null);
  assert.deepEqual(toHostValue(rules.drawingAlertLevel(hray, 100)), { kind: 'line', value: 50 });

  assert.deepEqual(toHostValue(rules.drawingAlertLevel({ type: 'vline', points: [{ time: 77, price: 1 }] }, 0)), { kind: 'time', time: 77 });

  const rect = { type: 'rect', points: [{ time: 0, price: 200 }, { time: 100, price: 100 }] };
  assert.deepEqual(toHostValue(rules.drawingAlertLevel(rect, 50)), { kind: 'band', low: 100, high: 200 });
  assert.equal(rules.drawingAlertLevel(rect, 150), null);

  const channel = { type: 'pchannel', style: {}, points: [{ time: 0, price: 100 }, { time: 100, price: 200 }, { time: 50, price: 180 }] };
  assert.deepEqual(toHostValue(rules.drawingAlertLevel(channel, 50)), { kind: 'band', low: 150, high: 180 });
  assert.deepEqual(toHostValue(rules.drawingAlertLevel(channel, 100)), { kind: 'band', low: 200, high: 230 });
});

test('isDrawingAlertable requires enough anchor points for the drawing type', () => {
  const points = (count) => Array.from({ length: count }, (_, i) => ({ time: i, price: i }));
  assert.equal(rules.isDrawingAlertable({ type: 'hline', points: points(1) }), true);
  assert.equal(rules.isDrawingAlertable({ type: 'trend', points: points(1) }), false);
  assert.equal(rules.isDrawingAlertable({ type: 'pchannel', points: points(2) }), false);
  assert.equal(rules.isDrawingAlertable({ type: 'pchannel', points: points(3) }), true);
  assert.equal(rules.isDrawingAlertable({ type: 'fib', points: points(5) }), false, 'not an alertable tool');
  assert.equal(rules.isDrawingAlertable(null), false);
});

test('drawing conditions offered per type', () => {
  assert.deepEqual(toHostValue(rules.drawingAlertConditions('vline').map(c => c.id)), ['crossing']);
  assert.deepEqual(toHostValue(rules.drawingAlertConditions('rect').map(c => c.id)), ['entering', 'exiting', 'inside', 'outside']);
  assert.deepEqual(toHostValue(rules.drawingAlertConditions('hline').map(c => c.id)), ['crossing', 'crossing_up', 'crossing_down']);
  assert.deepEqual(toHostValue(rules.drawingAlertConditions('fib')), []);
  assert.equal(rules.isValidDrawingCondition('rect', 'crossing'), false);
});

test('evaluateDrawingTick: a sloping trend line is crossed relative to its value at each tick time', () => {
  const tick = (price, time) => ({ price, time });
  // The line rises 1 per second: at t=50 it is 150, at t=51 it is 151. Price 149 -> 151 crosses it upward.
  assert.equal(rules.evaluateDrawingTick(trendLine(), 'crossing_up', tick(149, 50), tick(151, 51)).crossed, true);
  assert.equal(rules.evaluateDrawingTick(trendLine(), 'crossing_down', tick(149, 50), tick(151, 51)).crossed, false);
  // Price constant at 150 while the line rises through it: the line crossed the price, which counts as a cross.
  assert.equal(rules.evaluateDrawingTick(trendLine(), 'crossing_down', tick(150.5, 50), tick(150.5, 51)).crossed, true);
});

test('evaluateDrawingTick: vertical line fires once when time passes it; missing geometry never fires', () => {
  const vline = { type: 'vline', points: [{ time: 100, price: 0 }] };
  assert.equal(rules.evaluateDrawingTick(vline, 'crossing', { price: 1, time: 99 }, { price: 1, time: 100 }).crossed, true);
  assert.equal(rules.evaluateDrawingTick(vline, 'crossing', { price: 1, time: 100 }, { price: 1, time: 101 }).crossed, false);
  assert.deepEqual(toHostValue(rules.evaluateDrawingTick(trendLine(), 'crossing', { price: 1, time: 500 }, { price: 2, time: 501 })), { state: false, crossed: false });
});

test('evaluateDrawingTick: rectangle entering / inside / outside', () => {
  const rect = { type: 'rect', style: {}, points: [{ time: 0, price: 100 }, { time: 100, price: 200 }] };
  const tick = (price, time) => ({ price, time });
  assert.equal(rules.evaluateDrawingTick(rect, 'entering', tick(90, 10), tick(150, 11)).crossed, true);
  assert.equal(rules.evaluateDrawingTick(rect, 'exiting', tick(150, 10), tick(250, 11)).crossed, true);
  assert.deepEqual(toHostValue(rules.evaluateDrawingTick(rect, 'inside', tick(90, 10), tick(150, 11))), { state: true, crossed: true });
  assert.deepEqual(toHostValue(rules.evaluateDrawingTick(rect, 'inside', tick(150, 10), tick(160, 11))), { state: true, crossed: false });
  assert.deepEqual(toHostValue(rules.evaluateDrawingTick(rect, 'outside', tick(150, 10), tick(250, 11))), { state: true, crossed: true });
});

/* ---------- Labels and message text ---------- */

test('formatAlertMessage substitutes known placeholders, tolerates spaces and leaves unknown ones visible', () => {
  const values = { ticker: 'BTCUSDT', price: '100.00' };
  assert.equal(rules.formatAlertMessage('{{ticker}} @ {{ price }}', values), 'BTCUSDT @ 100.00');
  assert.equal(rules.formatAlertMessage('{{nope}}', values), '{{nope}}');
});

test('formatAlertMessage never resolves inherited object keys such as {{constructor}}', () => {
  assert.equal(rules.formatAlertMessage('{{constructor}} {{toString}}', {}), '{{constructor}} {{toString}}');
});

test('alertConditionSummary describes every price-alert input shape', () => {
  const summarise = (alert) => rules.alertConditionSummary({ s: 'ETHUSDT', ...alert }, formatPrice);
  assert.equal(summarise({ condition: 'crossing', price: 3250.4 }), 'Crossing 3250.40');
  assert.equal(summarise({ condition: 'moving_up_pct', amount: 5 }), 'Moving up % 5%');
  assert.equal(summarise({ condition: 'moving_down_pct', amount: 12.5, moveInterval: '15m' }), 'Moving down % 12.5% within 15m');
  assert.equal(summarise({ price: 10, dir: 'up' }), '≥ 10.00', 'alert saved before conditions existed');
  assert.equal(summarise({ kind: 'drawing', drawingType: 'rect', condition: 'entering' }), 'Entering · Rectangle');
  assert.equal(summarise({ kind: 'indicator', name: 'RSI cross' }), 'RSI cross');
});

test('conditionLabel and alertDisplayTitle fall back sensibly', () => {
  assert.equal(rules.conditionLabel({ dir: 'down' }), 'Crossing down');
  assert.equal(rules.conditionLabel({ kind: 'drawing', drawingType: 'vline', condition: 'crossing' }), 'Time reached');
  assert.equal(rules.alertDisplayTitle({ title: 'My alert', s: 'X' }, formatPrice), 'My alert');
  assert.equal(rules.alertDisplayTitle({ s: 'X', condition: 'crossing', price: 5 }, formatPrice), 'X · Crossing 5.00');
});

test('alertNotificationText renders the retired {{price2}} placeholder empty and leaves unknown ones as written', () => {
  const alert = { s: 'BTCUSDT', condition: 'crossing', price: 100, message: '{{ticker}} {{price}}-{{price2}} {{nonsense}}' };
  assert.equal(rules.alertNotificationText(alert, formatPrice, 0), 'BTCUSDT 100.00- {{nonsense}}');
  assert.ok(!rules.ALERT_MESSAGE_PLACEHOLDERS.includes('price2'), 'price2 must not be offered for new messages');
});

test('alertNotificationText is deterministic: time values come from the injected clock', () => {
  const alert = { s: 'BTCUSDT', condition: 'crossing', price: 100, hit: 101.234, interval: '1h', lastTriggered: 1_700_000_000_000 };
  const now = 1_700_000_100_000;
  assert.equal(rules.alertNotificationText(alert, formatPrice, now), 'BTCUSDT Crossing 100.00');

  const custom = { ...alert, message: '{{exchange}}:{{ticker}} hit {{close}} on {{interval}} at {{time}} / {{timenow}}' };
  assert.equal(
    rules.alertNotificationText(custom, formatPrice, now),
    'BINANCE:BTCUSDT hit 101.23 on 1h at 2023-11-14T22:13:20.000Z / 2023-11-14T22:15:00.000Z',
  );
});

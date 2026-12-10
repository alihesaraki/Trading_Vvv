/*
 * Unit tests — indicators/shared/rsi-core.js (global `RSI_CORE`)
 *
 * Module under test: the pure RSI calculation core (Wilder RMA, identical to TradingView's ta.rsi), its
 * O(1) live-candle `tail()` update, the smoothing-line family (SMA/EMA/RMA/WMA/VWMA/Bollinger) and the
 * regular-divergence detector.
 * Expected behaviour: values match a published reference series; `tail()` agrees with a full recalculation
 * for the still-forming candle; malformed input degrades to "no value" rather than throwing.
 * Dependencies: none at load time. No mocks are used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../../tests/helpers/load-fragments.mjs';
import { candlesFromCloses, assertAllClose } from '../../../tests/helpers/candle-factory.mjs';

const { context } = loadFragments({ bundle: 'indicators', files: ['shared/rsi-core.js'] });
const { RSI_CORE } = context;

/* Worked example from the StockCharts RSI article. Its printed 70.53 uses rounded intermediate averages; the exact
   first value follows directly from the definition (see exactFirstRsi) and is what ta.rsi produces. */
const REFERENCE_CLOSES = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.00, 46.03, 46.41, 46.22, 45.64];
const RSI_LENGTH = 14;

/** Independent derivation from the definition: seed averages are the plain means of the first 14 gains / losses. */
function exactFirstRsi(closes, length) {
  const changes = closes.slice(1, length + 1).map((close, index) => close - closes[index]);
  const averageGain = changes.filter(change => change > 0).reduce((sum, change) => sum + change, 0) / length;
  const averageLoss = -changes.filter(change => change < 0).reduce((sum, change) => sum + change, 0) / length;
  return 100 - 100 / (1 + averageGain / averageLoss);
}

test('calculate matches the closed-form first RSI and needs `length` price changes to warm up', () => {
  const bars = candlesFromCloses(REFERENCE_CLOSES);
  const points = RSI_CORE.calculate(bars, RSI_LENGTH);
  assert.equal(points.length, REFERENCE_CLOSES.length - RSI_LENGTH);
  assert.equal(points[0].time, bars[RSI_LENGTH].time);
  assert.ok(Math.abs(points[0].value - exactFirstRsi(REFERENCE_CLOSES, RSI_LENGTH)) < 1e-9, `first RSI ${points[0].value}`);
  assert.ok(Math.abs(points[0].value - 70.53) < 0.1, 'agrees with the published figure up to its rounding');
  assert.ok(points.every(p => p.value >= 0 && p.value <= 100));
});

test('calculate saturates at 100 for a pure up-trend, 0 for a pure down-trend and 100 when flat', () => {
  const up = RSI_CORE.calculate(candlesFromCloses(Array.from({ length: 20 }, (_, i) => 100 + i)), RSI_LENGTH);
  const down = RSI_CORE.calculate(candlesFromCloses(Array.from({ length: 20 }, (_, i) => 100 - i)), RSI_LENGTH);
  const flat = RSI_CORE.calculate(candlesFromCloses(Array(20).fill(100)), RSI_LENGTH);
  assert.ok(up.every(p => p.value === 100));
  assert.ok(down.every(p => p.value === 0));
  assert.ok(flat.every(p => p.value === 100), 'avgLoss == 0 is reported as 100, as in ta.rsi');
});

test('calculate sorts bars by time and drops duplicate timestamps before computing', () => {
  const ordered = candlesFromCloses(REFERENCE_CLOSES);
  const scrambled = [...ordered].reverse().concat([{ ...ordered[3] }]); // reversed + one duplicate time
  assert.deepEqual(toHostValue(RSI_CORE.calculate(scrambled, RSI_LENGTH)), toHostValue(RSI_CORE.calculate(ordered, RSI_LENGTH)));
});

test('calculate returns [] for fewer than two usable bars and normalises a bad length', () => {
  assert.deepEqual(toHostValue(RSI_CORE.calculate([], 14)), []);
  assert.deepEqual(toHostValue(RSI_CORE.calculate(candlesFromCloses([1]), 14)), []);
  assert.deepEqual(toHostValue(RSI_CORE.calculate('not bars', 14)), []);
  // length NaN falls back to 14, so the output matches the explicit length
  const bars = candlesFromCloses(REFERENCE_CLOSES);
  assert.equal(RSI_CORE.calculate(bars, NaN).length, RSI_CORE.calculate(bars, 14).length);
});

test('a bar with a non-finite price resets the warm-up instead of poisoning later values', () => {
  const bars = candlesFromCloses(REFERENCE_CLOSES);
  bars[10] = { ...bars[10], close: NaN };
  const points = RSI_CORE.calculate(bars, RSI_LENGTH);
  assert.ok(points.every(p => Number.isFinite(p.value)));
  assert.equal(points.length, 0, 'fewer than 14 clean changes remain after the reset');
});

test('tail() equals a full recalculation for a live candle that changes the last close', () => {
  const settled = candlesFromCloses(REFERENCE_CLOSES);
  const snapshot = {};
  RSI_CORE.calculate(settled, RSI_LENGTH, 'close', snapshot);
  const live = { ...settled[settled.length - 1], close: 47.5, high: 48 };

  const viaTail = RSI_CORE.tail(snapshot, live, RSI_LENGTH);
  const viaFull = RSI_CORE.calculate([...settled.slice(0, -1), live], RSI_LENGTH).at(-1);
  assert.equal(viaTail.time, viaFull.time);
  assert.ok(Math.abs(viaTail.value - viaFull.value) < 1e-9);
});

test('tail() returns null without a snapshot or when the bar belongs to a different candle', () => {
  const bars = candlesFromCloses(REFERENCE_CLOSES);
  const snapshot = {};
  RSI_CORE.calculate(bars, RSI_LENGTH, 'close', snapshot);
  assert.equal(RSI_CORE.tail(null, bars.at(-1), RSI_LENGTH), null);
  assert.equal(RSI_CORE.tail(snapshot, { ...bars.at(-1), time: bars.at(-1).time + 1 }, RSI_LENGTH), null);
});

test('sourceValue implements every price source and rejects incomplete bars', () => {
  const bar = { open: 10, high: 14, low: 6, close: 12 };
  const expected = { open: 10, high: 14, low: 6, close: 12, hl2: 10, hlc3: 32 / 3, ohlc4: 10.5, hlcc4: 11 };
  for (const [source, value] of Object.entries(expected)) assert.equal(RSI_CORE.sourceValue(bar, source), value, source);
  assert.equal(RSI_CORE.sourceValue(bar, 'unknown'), 12, 'unknown source falls back to close');
  assert.equal(RSI_CORE.sourceValue({ open: 1, high: 2, low: 0 }, 'close'), null);
  assert.equal(RSI_CORE.sourceValue(null, 'close'), null);
});

test('smooth: SMA, EMA, RMA and WMA follow the Pine definitions (NaN where Pine returns na)', () => {
  const smaResult = RSI_CORE.smooth('SMA', [1, 2, 3, 4, 5], null, 3);
  assert.deepEqual(toHostValue(smaResult.ma), [NaN, NaN, 2, 3, 4]);

  assert.deepEqual(toHostValue(RSI_CORE.smooth('EMA', [10, 20, 30], null, 3).ma), [10, 15, 22.5]); // alpha 0.5, seeded with first value
  assert.deepEqual(toHostValue(RSI_CORE.smooth('SMMA (RMA)', [3, 6, 9, 12], null, 3).ma), [NaN, NaN, 6, 8]);
  assertAllClose(assert, RSI_CORE.smooth('WMA', [1, 2, 3, 4], null, 3).ma.slice(2), [14 / 6, 20 / 6]);
});

test('smooth: Bollinger variant adds a biased standard deviation scaled by the multiplier', () => {
  const { ma, sd } = RSI_CORE.smooth('SMA + Bollinger Bands', [1, 2, 3], null, 3, 2);
  assert.equal(ma[2], 2);
  assertAllClose(assert, [sd[2]], [Math.sqrt(2 / 3) * 2]);
  assert.ok(Number.isNaN(sd[0]) && Number.isNaN(sd[1]));
});

test('smooth: VWMA weights by volume and stays NaN while the volume window is empty', () => {
  const { ma } = RSI_CORE.smooth('VWMA', [10, 20, 30], [1, 1, 2], 3);
  assert.equal(ma[2], (10 + 20 + 60) / 4);
  assert.ok(Number.isNaN(RSI_CORE.smooth('VWMA', [10, 20, 30], [0, 0, 0], 3).ma[2]));
});

test('smooth: "None" and unknown types return all-NaN output of the right length', () => {
  for (const type of ['None', 'Nonsense']) {
    const { ma, sd } = RSI_CORE.smooth(type, [1, 2, 3], null, 2);
    assert.equal(ma.length, 3);
    assert.ok(ma.every(Number.isNaN) && sd.every(Number.isNaN), type);
  }
});

/* Flat RSI of 50 with one low pivot at index 10 and a second at index 25 — no other pivots exist, so the
   divergence verdict depends only on the two pivots under test. */
function rsiWithTwoLows(secondLow) {
  const values = Array(40).fill(50);
  values[10] = 20;
  values[25] = secondLow;
  return values.map((value, index) => ({ time: 1000 + index, value }));
}

test('divergence flags a regular bullish divergence: higher RSI low while price makes a lower low', () => {
  const lows = Array(40).fill(100);
  lows[10] = 100;
  lows[25] = 90; // price lower low, RSI low 30 > 20
  const { bull, bear } = RSI_CORE.divergence(rsiWithTwoLows(30), lows, Array(40).fill(110));
  assert.equal(bear.length, 0);
  assert.deepEqual(toHostValue(bull.map(p => p.cond)), [false, true]);
  assert.deepEqual(toHostValue(bull.map(p => p.time)), [1010, 1025], 'each pivot is reported at its own bar');
});

test('divergence does not flag when price fails to make a lower low', () => {
  const lows = Array(40).fill(100);
  lows[25] = 105;
  const { bull } = RSI_CORE.divergence(rsiWithTwoLows(30), lows, Array(40).fill(110));
  assert.deepEqual(toHostValue(bull.map(p => p.cond)), [false, false]);
});

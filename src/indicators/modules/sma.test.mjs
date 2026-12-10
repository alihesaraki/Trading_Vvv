/*
 * Unit tests — indicators/modules/sma.js (built by indicators/shared/ma-base.js)
 *
 * Module under test: the Simple Moving Average indicator module and the behaviour it inherits from the shared
 * moving-average factory: calculation, O(1) live update, offset, smoothing-line dependence, legend label,
 * history requirement and alert definitions.
 * Expected behaviour: SMA of the last N sources per candle; the live update equals a recalculation; the offset
 * moves only the plotted line (never what an alert sees); alert predicates fire on the tick that crosses.
 * Dependencies: indicators/core/kit.js, shared/ma-base.js and shared/rsi-core.js (real, production order).
 * Mocks: host globals `tf`/`TFMS`/`map`/`sym` (the chart timeframe grid and symbol table that app/ owns) are
 * plain values; no chart object is needed because these tests never call create()/style().
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../../tests/helpers/load-fragments.mjs';
import { movingAverageFiles, movingAverageGlobals } from '../../../tests/helpers/fragment-sets.mjs';
import { candlesFromCloses, ONE_HOUR_SECONDS } from '../../../tests/helpers/candle-factory.mjs';

const { context } = loadFragments({ bundle: 'indicators', files: movingAverageFiles('sma'), globals: movingAverageGlobals() });
const sma = context.INDREG.get('sma');
const settings = (overrides = {}) => ({ ...sma.defaults, len: 3, ...overrides });
const closes = [1, 2, 3, 4, 5];
const candles = candlesFromCloses(closes);

test('is registered under "sma" with a Length input and sensible defaults', () => {
  assert.ok(context.INDREG.types().includes('sma'));
  assert.equal(sma.name, 'SMA');
  assert.equal(sma.defaults.src, 'close');
  assert.ok(sma.fields.some(field => field.k === 'len'));
});

test('calc returns the mean of the last N sources, starting at the N-th candle', () => {
  const [line, smoothing, upper, lower] = sma.calc(candles, settings(), {});
  assert.deepEqual(toHostValue(line.map(p => p.value)), [2, 3, 4]);
  assert.deepEqual(toHostValue(line.map(p => p.time)), candles.slice(2).map(c => c.time));
  assert.equal(smoothing.length + upper.length + lower.length, 0, 'smoothing plots stay empty when smoothing is None');
});

test('calc honours the price source', () => {
  const [line] = sma.calc(candles, settings({ src: 'hl2' }), {});
  // hl2 = (high + low) / 2; the candle factory brackets open/close symmetrically, so compare with a manual mean.
  const manual = [2, 3, 4].map(i => (candles[i].high + candles[i].low + candles[i - 1].high + candles[i - 1].low + candles[i - 2].high + candles[i - 2].low) / 6);
  assert.deepEqual(toHostValue(line.map(p => Math.round(p.value * 1e9) / 1e9)), manual.map(v => Math.round(v * 1e9) / 1e9));
});

test('tail (live candle) equals the last calc point and is skipped when offset or smoothing is on', () => {
  const live = candles.map(c => ({ ...c }));
  live[4].close = 9;
  const viaTail = sma.tail(live, settings(), {});
  const viaCalc = sma.calc(live, settings(), {})[0].at(-1);
  assert.deepEqual(toHostValue(viaTail), toHostValue([viaCalc]));

  assert.equal(sma.tail(live, settings({ off: 1 }), {}), null);
  assert.equal(sma.tail(live, settings({ smType: 'EMA' }), {}), null);
  assert.equal(sma.tail(candles.slice(0, 2), settings(), {}), null, 'not enough candles for one value yet');
});

test('offset shifts the line by whole candles, extrapolating on the timeframe grid past the last candle', () => {
  const [line] = sma.calc(candles, settings({ off: 2 }), {});
  const lastTime = candles.at(-1).time;
  assert.deepEqual(toHostValue(line.map(p => p.time)), [lastTime, lastTime + ONE_HOUR_SECONDS, lastTime + 2 * ONE_HOUR_SECONDS]);
  assert.deepEqual(toHostValue(line.map(p => p.value)), [2, 3, 4], 'values are unchanged, only their time moves');
});

test('smoothing adds a second line computed from the UNSHIFTED SMA', () => {
  const [line, smoothing] = sma.calc(candles, settings({ smType: 'SMA', smLen: 2, off: 1 }), {});
  assert.deepEqual(toHostValue(smoothing.map(p => p.value)), [2.5, 3.5], 'SMA(2) of [2,3,4]');
  assert.equal(line.at(-1).time, candles.at(-1).time + ONE_HOUR_SECONDS, 'only the main line is offset');
});

test('Bollinger smoothing produces symmetric bands around the smoothing line', () => {
  const [, smoothing, upper, lower] = sma.calc(candles, settings({ smType: 'SMA + Bollinger Bands', smLen: 3, bbMult: 2 }), {});
  assert.equal(upper.length, smoothing.length);
  assert.equal(lower.length, smoothing.length);
  upper.forEach((point, index) => {
    const centre = smoothing[index].value;
    assert.ok(Math.abs((point.value - centre) - (centre - lower[index].value)) < 1e-12);
    assert.ok(point.value >= centre);
  });
});

test('alertPrep removes the visual offset so alerts see the real indicator', () => {
  assert.equal(sma.alertPrep({ len: 9, off: 5 }).off, 0);
  assert.equal(sma.alertPrep({ len: 9, off: 5 }).len, 9);
});

test('need() reports the history required before the last value is stable', () => {
  assert.equal(sma.need(settings({ len: 20 })), 20);
  assert.equal(sma.need(settings({ len: 20, smType: 'SMA', smLen: 10 })), 30);
  assert.equal(sma.need(settings({ len: 20, smType: 'EMA', smLen: 10 })), 20 + 10 * 12, 'recursive smoothing needs a long warm-up');
});

test('label summarises length, source, offset and smoothing', () => {
  assert.equal(sma.label({ p: settings({ len: 9 }) }), 'SMA 9 close');
  assert.equal(sma.label({ p: settings({ len: 9, off: 2, smType: 'SMMA (RMA)', smLen: 5 }) }), 'SMA 9 close 2 SMMA 5');
});

test('Price crosses is the only MA alert and fires for either direction', () => {
  assert.deepEqual(toHostValue(sma.alerts.map(a => [a.id, a.label])), [['priceCross', 'Price crosses']]);
  for (const direction of ['up', 'down', 'none']) {
    assert.equal(sma.alerts[0].test({ crossPrice: (line, dir) => line === 0 && dir === direction }), direction !== 'none');
  }
});

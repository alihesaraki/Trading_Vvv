/*
 * Unit tests — indicators/modules/smma.js (built by indicators/shared/ma-base.js with `plain: true`)
 *
 * Module under test: the Smoothed Moving Average (RMA) module, the plain variant of the factory: only Length
 * and Source inputs, SMA-seeded recursion, O(1) live update.
 * Expected behaviour: first value is the SMA of the first N sources, then SMMA(i) = (SMMA(i-1)*(N-1) + src)/N;
 * `plain` modules expose a single line and no offset/smoothing settings.
 * Dependencies: kit.js, ma-base.js, rsi-core.js (real). Mocks: host globals only (see sma.test.mjs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../../tests/helpers/load-fragments.mjs';
import { movingAverageFiles, movingAverageGlobals } from '../../../tests/helpers/fragment-sets.mjs';
import { candlesFromCloses, assertAllClose } from '../../../tests/helpers/candle-factory.mjs';

const { context } = loadFragments({ bundle: 'indicators', files: movingAverageFiles('smma'), globals: movingAverageGlobals() });
const smma = context.INDREG.get('smma');
const settings = (overrides = {}) => ({ ...smma.defaults, ...overrides });

test('first value is the SMA of the first N sources, later values follow the Wilder recursion', () => {
  const [line] = smma.calc(candlesFromCloses([3, 6, 9, 12]), settings({ len: 3 }), {});
  assert.deepEqual(toHostValue(line.map(p => p.time)), candlesFromCloses([3, 6, 9, 12]).slice(2).map(c => c.time));
  assertAllClose(assert, line.map(p => p.value), [6, 8]); // (3+6+9)/3, then (6*2 + 12)/3
});

test('the plain variant has a single series and no offset or smoothing inputs', () => {
  const result = smma.calc(candlesFromCloses([3, 6, 9, 12]), settings({ len: 3 }), {});
  assert.equal(result.length, 1);
  const keys = smma.fields.map(field => field.k);
  assert.deepEqual(toHostValue(keys.filter(key => ['off', 'smType', 'smLen', 'bbMult'].includes(key))), []);
  assert.equal(smma.alerts.some(alert => /Smoothing|Band/.test(alert.id)), false);
});

test('tail equals a full recalculation for the forming candle', () => {
  const data = candlesFromCloses(Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i) * 5));
  const p = settings({ len: 7 });
  const ind = {};
  smma.calc(data, p, ind);
  const live = data.map(c => ({ ...c }));
  live.at(-1).close += 4;
  const [point] = smma.tail(live, p, ind);
  assert.ok(Math.abs(point.value - smma.calc(live, p, {})[0].at(-1).value) < 1e-9);
});

test('tail returns null until enough candles exist or when the candle count changed', () => {
  const data = candlesFromCloses([1, 2, 3, 4, 5, 6, 7, 8]);
  const ind = {};
  smma.calc(data, settings({ len: 3 }), ind);
  assert.equal(smma.tail(data.slice(0, 2), settings({ len: 3 }), ind), null);
  assert.equal(smma.tail([...data, ...candlesFromCloses([9], { startTime: data.at(-1).time + 3600 })], settings({ len: 3 }), ind), null);
});

test('need() asks for ~12x the length (alpha = 1/len converges slower than EMA)', () => {
  assert.equal(smma.need(settings({ len: 7 })), 84);
});

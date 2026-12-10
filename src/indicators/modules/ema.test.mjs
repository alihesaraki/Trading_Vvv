/*
 * Unit tests — indicators/modules/ema.js (built by indicators/shared/ma-base.js)
 *
 * Module under test: the Exponential Moving Average module: seeded recursion, the O(1) live-candle update and
 * the "anchor" mechanism that freezes one historical value so loading older candles can never change the
 * current EMA.
 * Expected behaviour: EMA(i) = a*src(i) + (1-a)*EMA(i-1), a = 2/(len+1), seeded with the first source; tail()
 * equals a recalculation for the forming candle; with an anchor, prepending older history leaves the latest
 * value unchanged (without one it drifts slightly, which is the bug the anchor exists to prevent).
 * Dependencies: kit.js, ma-base.js, rsi-core.js (real). Mocks: host globals only (see sma.test.mjs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../../tests/helpers/load-fragments.mjs';
import { movingAverageFiles, movingAverageGlobals } from '../../../tests/helpers/fragment-sets.mjs';
import { candlesFromCloses, assertAllClose } from '../../../tests/helpers/candle-factory.mjs';

const { context } = loadFragments({ bundle: 'indicators', files: movingAverageFiles('ema'), globals: movingAverageGlobals() });
const ema = context.INDREG.get('ema');
const settings = (overrides = {}) => ({ ...ema.defaults, ...overrides });
const lastValue = (data, p, ind) => ema.calc(data, p, ind)[0].at(-1).value;

/** Deterministic pseudo-random walk so the series is irregular but reproducible. */
function priceWalk(count, start) {
  let state = 12345, price = start;
  return Array.from({ length: count }, () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    price += (state / 2147483648 - 0.5) * 4;
    return price;
  });
}

test('EMA is seeded with the first source value and emits one point per candle (no warm-up gap)', () => {
  const [line] = ema.calc(candlesFromCloses([10, 20, 30]), settings({ len: 3 }), {});
  assertAllClose(assert, line.map(p => p.value), [10, 15, 22.5]); // alpha = 2 / (3 + 1) = 0.5
});

test('calc stores the previous value so the next live tick can be O(1)', () => {
  const ind = {};
  ema.calc(candlesFromCloses([10, 20, 30]), settings({ len: 3 }), ind);
  assert.deepEqual(toHostValue(ind.st), { n: 3, prev: 15 });
});

test('tail equals a full recalculation when only the forming candle changes', () => {
  const data = candlesFromCloses(priceWalk(120, 100));
  const p = settings({ len: 14 });
  const ind = {};
  ema.calc(data, p, ind);

  const live = data.map(c => ({ ...c }));
  live.at(-1).close = data.at(-1).close + 3.5;
  const [tailPoint] = ema.tail(live, p, ind);
  assert.ok(Math.abs(tailPoint.value - lastValue(live, p, {})) < 1e-9);
  assert.equal(tailPoint.time, live.at(-1).time);
});

test('tail declines (returns null) when a new candle arrived, so the engine falls back to a full calc', () => {
  const data = candlesFromCloses(priceWalk(50, 100));
  const ind = {};
  ema.calc(data, settings(), ind);
  const longer = [...data, ...candlesFromCloses([101], { startTime: data.at(-1).time + 3600 })];
  assert.equal(ema.tail(longer, settings(), ind), null);
  assert.equal(ema.tail(data, settings(), {}), null, 'nothing computed yet');
});

test('anchor: prepending older candles never changes the current EMA once the indicator is settled', () => {
  const p = settings({ len: 50 });
  const recent = candlesFromCloses(priceWalk(400, 100), { startTime: 1_700_000_000 });
  const older = candlesFromCloses(priceWalk(60, 5000), { startTime: 1_700_000_000 - 60 * 3600 }); // very different price level

  const anchored = { settled: true };
  const before = lastValue(recent, p, anchored);
  assert.ok(anchored.anchor, 'a settled indicator freezes an anchor once enough candles are loaded');

  const after = lastValue([...older, ...recent], p, anchored);
  assert.ok(Math.abs(after - before) < 1e-12, `anchored EMA moved by ${after - before}`);

  // Sensitivity check: the same prepend WITHOUT an anchor does change the value. This proves the assertion above
  // would catch a broken anchor, rather than passing because the effect is too small to see.
  const unanchored = lastValue([...older, ...recent], p, {});
  assert.ok(Math.abs(unanchored - before) > 1e-9, 'without an anchor the seed leaks into the latest value');
});

test('anchor is dropped when its candle disappears from the data (e.g. after a symbol switch)', () => {
  const p = settings({ len: 10 });
  const ind = { settled: true };
  ema.calc(candlesFromCloses(priceWalk(200, 100)), p, ind);
  assert.ok(ind.anchor);
  ema.calc(candlesFromCloses(priceWalk(200, 100), { startTime: 5_000_000_000 }), p, ind);
  assert.notEqual(ind.anchor && ind.anchor.time, 1_700_000_000 + 59 * 3600, 'stale anchor must not be reused');
});

test('need() asks for ~6x the length of history because the seed must fade out', () => {
  assert.equal(ema.need(settings({ len: 20 })), 120);
});

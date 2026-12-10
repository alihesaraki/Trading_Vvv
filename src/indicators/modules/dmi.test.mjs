/* Unit tests — indicators/modules/dmi.js: Wilder +DI / -DI / ADX maths, lengths, alerts, label. Pure maths only (no chart). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../../tests/helpers/load-fragments.mjs';
import { candlesFromCloses } from '../../../tests/helpers/candle-factory.mjs';

const { context } = loadFragments({ bundle: 'indicators', files: ['core/kit.js', 'modules/dmi.js'], globals: {} });
const dmi = context.INDREG.get('dmi');
const run = (candles, len = 3, adx = 3) => toHostValue(dmi.calc(candles, { len, adx }));

test('registered with three series and defaults', () => {
  assert.equal(dmi.name, 'DMI');
  assert.equal(dmi.defaults.len, 14);
  assert.equal(dmi.defaults.adx, 14);
});

test('output lengths: DI starts after len candles, ADX after a further adx-1', () => {
  const candles = candlesFromCloses(Array.from({ length: 20 }, (_, i) => 10 + i));
  const [p, m, x] = run(candles, 3, 4);
  assert.equal(p.length, 20 - 3);
  assert.equal(m.length, p.length);
  assert.equal(x.length, p.length - 4 + 1);
});

test('too little history gives empty series, never NaN or throws', () => {
  assert.deepEqual(run([], 3, 3), [[], [], []]);
  assert.deepEqual(run(candlesFromCloses([1, 2, 3]), 3, 3), [[], [], []]);
});

test('steady uptrend: +DI dominates, -DI is 0, ADX is 100', () => {
  const [p, m, x] = run(candlesFromCloses(Array.from({ length: 20 }, (_, i) => 10 + i * 2)));
  for (const point of p) assert.ok(point.value > 0);
  for (const point of m) assert.equal(point.value, 0);
  for (const point of x) assert.ok(Math.abs(point.value - 100) < 1e-9);
});

test('steady downtrend mirrors it', () => {
  const [p, m] = run(candlesFromCloses(Array.from({ length: 20 }, (_, i) => 100 - i * 2)));
  for (const point of p) assert.equal(point.value, 0);
  for (const point of m) assert.ok(point.value > 0);
});

test('flat market: all values 0 and finite', () => {
  const flat = Array.from({ length: 12 }, (_, i) => ({ time: 1000 + i * 60, open: 5, high: 5, low: 5, close: 5, v: 1 }));
  for (const series of run(flat)) for (const point of series) assert.equal(point.value, 0);
});

test('values stay within 0..100 on noisy data and times are strictly increasing', () => {
  const closes = Array.from({ length: 60 }, (_, i) => 50 + 10 * Math.sin(i / 3) + (i % 7));
  for (const series of run(candlesFromCloses(closes), 5, 5)) {
    series.forEach((point, i) => {
      assert.ok(point.value >= 0 && point.value <= 100 && Number.isFinite(point.value));
      if (i) assert.ok(point.time > series[i - 1].time);
    });
  }
});

test('first +DI matches a hand computation', () => {
  // highs/lows: bar1 up move 2, bar2 up move 3; TR = high-low = 2 (spread 1 around open/close handled by explicit bars)
  const bars = [
    { time: 1, open: 10, high: 11, low: 9, close: 10, v: 1 },
    { time: 2, open: 10, high: 13, low: 11, close: 12, v: 1 },
    { time: 3, open: 12, high: 16, low: 12, close: 15, v: 1 },
  ];
  const [p, m] = run(bars, 2, 1);
  // TR1=max(2,3,1)=3 TR2=max(4,4,0)=4 -> 3.5 ; +DM1=2 +DM2=3 -> 2.5
  assert.ok(Math.abs(p[0].value - 100 * 2.5 / 3.5) < 1e-9);
  assert.equal(m[0].value, 0);
});

test('alert ids unique; level alerts carry a level parameter', () => {
  const ids = dmi.alerts.map(a => a.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(dmi.alerts.find(a => a.id === 'adxCrossAbove').params[0].def > 0);
});

test('strongUptrend fires only on the bar it starts', () => {
  const t = dmi.alerts.find(a => a.id === 'strongUptrend').test;
  const ctx = (now, before) => ({ now: k => now[k], before: k => before[k] });
  assert.equal(t(ctx([30, 10, 30], [10, 30, 30]), { level: 25 }), true);
  assert.equal(t(ctx([30, 10, 30], [30, 10, 30]), { level: 25 }), false);
  assert.equal(t(ctx([30, 10, 20], [10, 30, 10]), { level: 25 }), false);
});

test('label and need', () => {
  assert.equal(dmi.label({ p: { adx: 14, len: 10 } }), 'DMI 14 10');
  assert.equal(dmi.need({ len: 14, adx: 14 }), 112);
});

/* Unit tests — indicators/modules/halftrend.js: trend line, ATR channel, Buy/Sell markers (ind.mk), alerts. Maths only; no chart. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../../tests/helpers/load-fragments.mjs';
import { candlesFromCloses } from '../../../tests/helpers/candle-factory.mjs';

const { context } = loadFragments({ bundle: 'indicators', files: ['core/kit.js', 'modules/halftrend.js'], globals: { TFMS: { '1m': 6e4 }, tf: '1m' } });
const ht = context.INDREG.get('halftrend');
const P = (o = {}) => ({ ...ht.defaults, ...o });
const wave = (n) => candlesFromCloses(Array.from({ length: n }, (_, i) => 100 + 20 * Math.sin(i / 12)), { spread: 0.5 });
const run = (candles, p = P()) => { const ind = {}; const out = toHostValue(ht.calc(candles, p, ind)); return { out, ind: toHostValue(ind) }; };

test('empty input returns three empty series and no markers', () => {
  const { out, ind } = run([]);
  assert.deepEqual(out, [[], [], []]);
  assert.deepEqual(ind.mk, []);
});

test('one trend value per candle; every value finite; times match the candles', () => {
  const c = wave(300);
  const { out: [L] } = run(c);
  assert.equal(L.length, c.length);
  L.forEach((pt, i) => { assert.ok(Number.isFinite(pt.value), 'index ' + i); assert.equal(pt.time, c[i].time); });
});

test('channel bands exist only once ATR is known (after 100 candles) and straddle the line', () => {
  const c = wave(300);
  const { out: [L, H, Lo] } = run(c);
  assert.equal(H.length, Lo.length);
  assert.equal(H.length, c.length - 99);
  H.forEach((pt, i) => {
    const line = L.find(x => x.time === pt.time).value;
    assert.ok(pt.value >= line && Lo[i].value <= line);
  });
});

test('no NaN points leak into any series for short data (< 100 candles)', () => {
  const { out } = run(wave(40));
  for (const s of out) for (const pt of s) assert.ok(Number.isFinite(pt.value));
  assert.equal(out[1].length, 0);
});

test('a rise then a fall produces markers alternating Buy/Sell; arrows can be switched off', () => {
  const c = wave(400);
  const { ind } = run(c, P({ ar: true }));
  assert.ok(ind.mk.length >= 2, 'a sine wave must flip trend');
  ind.mk.forEach((m, i) => { if (i) assert.notEqual(m.text, ind.mk[i - 1].text); });
  ind.mk.forEach(m => assert.equal(m.shape, m.text === 'Buy' ? 'arrowUp' : 'arrowDown'));
  assert.deepEqual(run(c, P({ ar: false })).ind.mk, []);
});

test('alertPrep forces markers on; results are deterministic', () => {
  assert.equal(ht.alertPrep(P({ ar: false })).ar, true);
  const c = wave(250);
  assert.deepEqual(run(c).out, run(c).out);
});

test('larger amplitude gives no more trend flips than smaller amplitude', () => {
  const c = wave(400);
  const flips = amp => run(c, P({ amp, ar: true })).ind.mk.length;
  assert.ok(flips(1) > 0, 'the comparison needs markers to be meaningful');
  assert.ok(flips(10) <= flips(1));
});

test('Show arrows and Show channels are off by default', () => {
  assert.equal(ht.defaults.ar, false);
  assert.equal(ht.defaults.ch, false);
});

test('only Buy, Sell and direction change are offered; the other conditions stay as hidden ids for saved alerts', () => {
  const offered = toHostValue(ht.alerts.filter(a => !a.hidden).map(a => a.id));
  assert.deepEqual(offered, ['Buy', 'Sell', 'anySignal']);
  const hidden = toHostValue(ht.alerts.filter(a => a.hidden).map(a => a.id));
  assert.deepEqual(hidden, ['priceCrossAboveLine', 'priceCrossBelowLine', 'priceAboveUpperChannel', 'priceBelowLowerChannel']);
  ht.alerts.forEach(a => assert.equal(typeof a.test, 'function', a.id));
});

test('Buy/Sell alerts only match a marker on the current bar', () => {
  const by = Object.fromEntries(ht.alerts.map(a => [a.id, a]));
  const ctx = (mk) => ({ bar: { time: 5 }, temp: { mk } });
  assert.equal(by.Buy.test(ctx([{ time: 5, text: 'Buy' }])), true);
  assert.equal(by.Buy.test(ctx([{ time: 4, text: 'Buy' }])), false);
  assert.equal(by.Sell.test(ctx([{ time: 5, text: 'Buy' }])), false);
  assert.equal(by.anySignal.test(ctx([{ time: 5, text: 'Sell' }])), true);
  assert.equal(by.anySignal.test({ bar: { time: 5 }, temp: {} }), false);
});

test('label and need', () => {
  assert.equal(ht.label({ p: P() }), 'HalfTrend 2 2');
  assert.equal(ht.need(), 150);
});

/* ---------- Signals come from CLOSED candles ---------- */

/* the candles up to and including the one that carries the `which`-th arrow, with that last candle marked forming or closed */
const upToArrow = (which, forming) => {
  const all = wave(400), { ind } = run(all, P({ ar: true }));
  const arrowTime = ind.mk[which].time, end = all.findIndex(c => c.time === arrowTime) + 1;
  const candles = all.slice(0, end).map(c => ({ ...c }));
  candles[end - 1].T = Date.now() + (forming ? 60_000 : -60_000);
  return { candles, arrowTime };
};

test('chart: the arrow of a candle that is still forming is withheld, and appears once the candle has closed', () => {
  const forming = upToArrow(1, true), closed = upToArrow(1, false);
  assert.ok(!run(forming.candles, P({ ar: true })).ind.mk.some(m => m.time === forming.arrowTime), 'a forming candle must not show an arrow');
  assert.ok(run(closed.candles, P({ ar: true })).ind.mk.some(m => m.time === closed.arrowTime), 'the same candle, closed, shows it');
});

test('chart: withholding the forming candle leaves every earlier arrow unchanged', () => {
  const { candles, arrowTime } = upToArrow(2, true);
  const shown = run(candles, P({ ar: true })).ind.mk.filter(m => m.time !== arrowTime);
  const settled = run(candles.map(c => ({ ...c, T: Date.now() - 60_000 })), P({ ar: true })).ind.mk.filter(m => m.time !== arrowTime);
  assert.deepEqual(shown, settled);
});

test('candles loaded from REST (no close time) are judged by their timeframe', () => {
  const { candles, arrowTime } = upToArrow(1, true);
  const restCandles = candles.map(({ T, ...rest }) => rest);
  restCandles[restCandles.length - 1].time = Math.floor(Date.now() / 6e4) * 60; /* opened this minute: still forming */
  const last = restCandles[restCandles.length - 1];
  assert.ok(!run(restCandles, P({ ar: true })).ind.mk.some(m => m.time === last.time));
  assert.ok(run(candles.map(({ T, ...rest }) => rest), P({ ar: true })).ind.mk.some(m => m.time === arrowTime), 'an old REST candle is closed, so its arrow shows');
});

test('alerts: the alert calculation keeps the newest arrow (the closing kline already gated it) and HalfTrend declares closeOnly', () => {
  assert.equal(ht.closeOnly, true);
  const { candles, arrowTime } = upToArrow(1, true);
  const ind = {};
  ht.alertCalc(candles, ht.alertPrep(P()), ind);
  assert.ok(toHostValue(ind.mk).some(m => m.time === arrowTime));
});

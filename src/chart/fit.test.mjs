/* Reset viewport with a shared logical axis and a deferred history API. Tests control
 * completion to exercise repeated clicks and a symbol switch during the request. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../tests/helpers/load-fragments.mjs';

function setup(count) {
  const ranges = [], requests = [], applied = [], batches = [];
  let reply;
  const ts = { timeToIndex: time => time + 7, setVisibleLogicalRange: range => ranges.push(toHostValue(range)) };
  const { context: c } = loadFragments({ bundle: 'app', files: ['chart/fit.js'], globals: {
    chart: { timeScale: () => ts, priceScale: () => ({ applyOptions: opt => applied.push(toHostValue(opt)) }) },
    data: Array.from({ length: count }, (_, i) => ({ time: 500 + i })),
    window: {}, log: { warn() {} }, tok: 1, tf: '1m', sym: 'A', ctl: null, noMore: false, resettingViewport: false,
    EXCHANGE: { klinesUrl: args => (requests.push(toHostValue(args)), 'mock') },
    getJ: () => new Promise(resolve => { reply = resolve; }), candle: row => ({ time: row }),
    validatePriceScaleForData() {}, setBars: bars => batches.push(bars.length),
  } });
  return { c, ranges, requests, applied, batches, finish: rows => reply(rows) };
}

test('reset targets the latest 250 candles on the shared axis, with right padding and autoscale', async () => {
  const t = setup(350);
  await t.c.resetChartView();
  assert.deepEqual(t.ranges, [{ from: 607, to: 872 }]);
  assert.ok(t.applied.some(opt => opt.autoScale === true));
  assert.equal(t.requests.length, 0);
});

test('short history resets immediately, coalesces clicks and prepends just older bars', async () => {
  const t = setup(248);
  const job = t.c.resetChartView();
  assert.deepEqual(t.ranges, [{ from: 507, to: 770 }]);
  await t.c.resetChartView();
  assert.deepEqual(t.requests, [{ symbol: 'A', interval: '1m', limit: 2, endTime: 499999 }]);
  t.finish([498, 499]);
  await job;
  assert.deepEqual(t.batches, [250]);
  assert.equal(t.c.data[0].time, 498);
  assert.deepEqual(t.ranges.at(-1), { from: 505, to: 770 });
});

test('a late reset response never prepends bars to the newly selected chart', async () => {
  const t = setup(249);
  const job = t.c.resetChartView();
  t.c.sym = 'B'; t.c.tok++;
  t.finish([499]);
  await job;
  assert.equal(t.c.data.length, 249);
  assert.deepEqual(t.batches, []);
  assert.equal(t.ranges.length, 1);
});

test('empty history response is remembered, so resetting again does not refetch', async () => {
  const t = setup(12);
  const job = t.c.resetChartView();
  t.finish([]);
  await job;
  await t.c.resetChartView();
  assert.equal(t.requests.length, 1);
  assert.deepEqual(t.batches, []);
});

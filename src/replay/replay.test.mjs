/*
 * Unit tests — app/ui/replay.js (bar replay state machine)
 *
 * Expected behaviour: picking a start bar hides every later candle from the global `data`; each update reveals the
 * forming candle in 4 steps (open -> first extreme -> second extreme -> close); stepping/back are symmetric; live
 * WebSocket candles are parked and never reach the chart; leaving restores every real candle exactly once; a replay
 * survives a symbol/timeframe switch (beforeSwitch + afterData).
 * Mocks: a fake DOM/chart/host (no real rendering). Timers are not used (play() is only checked for state).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';
import { candlesFromCloses } from '../../tests/helpers/candle-factory.mjs';

function setup(count = 10) {
  const real = candlesFromCloses(Array.from({ length: count }, (_, i) => 100 + i));
  const applied = [];
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) {
      const e = { id, hidden: false, disabled: false, style: { setProperty() {} }, classList: { toggle() {}, add() {}, remove() {} },
        setAttribute() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20, bottom: 20 }),
        firstElementChild: { textContent: '' }, querySelector: () => ({ textContent: '' }), addEventListener() {}, focus() {}, value: '' };
      els.set(id, e);
    }
    return els.get(id);
  };
  const timeScale = { getVisibleLogicalRange: () => null, setVisibleLogicalRange() {}, subscribeVisibleLogicalRangeChange() {},
    coordinateToLogical: () => 0, logicalToCoordinate: () => 0, height: () => 28 };
  const globals = {
    bindReplayToolbarPosition: () => {},
    createReplayDatePicker: () => ({openDate(){},closeDate(){},goDate(){}}),
    data: real.slice(), tf: '1h', TFMS: { '1h': 3_600_000 }, noMore: true, tok: 1, loadingOld: false, closeAt: 0, lastClose: 0, lastUp: false,
    store: { get: (_k, d) => d, set() {} }, KEYS: { rpSpeed: 'rpSpeed' },
    $: el, chart: { timeScale: () => timeScale, subscribeCrosshairMove() {}, subscribeClick() {}, priceScale: () => ({ width: () => 50 }) },
    validatePriceScaleForData() {}, setBars() {}, syncFut() {}, fitSoon() {}, catchUp() {}, showMenu() {},
    IND: { full() {}, tick() {} }, isTypingTarget: () => false, clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
    tzf: () => ({ formatToParts: () => [] }), document: { addEventListener() {} }, addEventListener() {}, removeEventListener() {},
    applyBar: (b) => { applied.push(b); const d = globals.data; const l = d[d.length - 1]; if (l && l.time === b.time) d[d.length - 1] = b; else d.push(b); },
    setTimeout: () => 1, clearTimeout() {},
    log: { warn() {} },
    console,
  };
  const { context } = loadFragments({ bundle: 'app', files: ['replay/replay.js'], globals, expose: ['RP'] });
  // toast() text is written to the #rpToast element
  const toastText = () => el('rpToast').textContent;
  return { RP: context.RP, ctx: context, real, applied, el, toastText };
}
// Start through the public click path is DOM-bound, so drive it by simulating a pending replay + data load.
function start(env, cutIndex) {
  const cutT = env.real[cutIndex + 1].time; // first hidden candle opens here
  env.RP.beforeSwitch(); // no-op while off
  env.ctx.eval = undefined;
  // pending is private; the supported entry is afterData after a switch, so emulate: activate via Select-bar API
  env.el('btnReplay').onclick(); // enter pick mode
  return cutT;
}

test('intercept passes live candles through while no replay runs', () => {
  const env = setup();
  assert.equal(env.RP.on(), false);
  assert.equal(env.RP.intercept(env.real[0]), false);
});

test('entering pick mode keeps all candles visible and does not intercept', () => {
  const env = setup();
  start(env, 4);
  assert.equal(env.RP.on(), false);
  assert.equal(env.ctx.data.length, 10);
});

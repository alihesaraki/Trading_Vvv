/*
 * Unit tests — app/chart/header.js (status line: symbol name, OHLC values, bar change)
 *
 * Expected behaviour: the status line shows O/H/L/C of the candle under the crosshair (latest candle otherwise);
 * line-like chart types show only the close; each part (name / values / change) toggles independently and the
 * choice is persisted; the bar change is signed and in percent; the whole row hides when every part is off.
 * Mocks: element stubs, fake chart, in-memory store.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../tests/helpers/load-fragments.mjs';
import { candlesFromCloses } from '../../tests/helpers/candle-factory.mjs';

function setup({ chartType = 'candles', saved, closes = [100, 101, 99, 103] } = {}) {
  const els = {}, saves = [];
  const el = (id) => (els[id] ??= { id, hidden: false, innerHTML: '', textContent: '', offsetTop: 0, offsetHeight: 20,
    style: { setProperty() {} }, classList: { toggle(n, on) { this.last = [n, on]; } } });
  let crosshair;
  const globals = {
    KEYS: { hdr: 'hdr' },
    store: { get: () => saved, set: (k, v) => saves.push([k, { ...v }]) },
    $: el, data: candlesFromCloses(closes), haArr: [], chartType, map: {}, sym: 'BTCUSDT', tf: '1h', TFS: { '1h': '1h' },
    typeKind: () => 'candle', lineCfg: { color: '#fff' }, cUp: '#0f0', cDn: '#f00',
    esc: (s) => String(s), window: { candleCfg: { prevClose: false } },
    chart: { subscribeCrosshairMove: (fn) => { crosshair = fn; } },
    addEventListener() {}, requestAnimationFrame: (fn) => { fn(); return 1; },
    document: { title: '' }, fmt: () => '1',
    appEvents: { emit() {} }, APP_EVENTS: { HEADER_UPDATED: 'header' },
  };
  const { context, exposed } = loadFragments({ bundle: 'app', files: ['chart/header.js'], globals, expose: ['headerCfg'] });
  return { c: context, els, saves, crosshair, headerCfg: exposed.headerCfg };
}

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('defaults: name and values on, change off', () => {
  const t = setup();
  assert.deepEqual(toHostValue(t.headerCfg), { name: true, values: true, change: false });
});

test('saved booleans override defaults; junk is ignored', () => {
  const t = setup({ saved: { name: false, values: 'x', change: true } });
  assert.deepEqual(toHostValue(t.headerCfg), { name: false, values: true, change: true });
});

test('shows O H L C of the latest candle when the crosshair is off', () => {
  const t = setup();
  t.c.headerValues();
  assert.equal(text(t.els.hv.innerHTML), 'O 99 H 104 L 98 C 103');
  assert.equal(t.els.hv.hidden, false);
});

test('crosshair over a candle shows that candle', () => {
  const t = setup();
  t.crosshair({ point: {}, time: t.c.data[1].time });
  assert.equal(text(t.els.hv.innerHTML), 'O 100 H 102 L 99 C 101');
});

test('line-like chart types show only the close', () => {
  const t = setup({ chartType: 'line' });
  t.c.headerValues();
  assert.equal(text(t.els.hv.innerHTML), 'C 103');
});

test('hilo shows high and low only', () => {
  const t = setup({ chartType: 'hilo' });
  t.c.headerValues();
  assert.equal(text(t.els.hv.innerHTML), 'H 104 L 98');
});

test('bar change is signed and shown in percent when enabled', () => {
  const t = setup();
  t.c.setHeaderOpt('change', true);
  assert.match(text(t.els.hv.innerHTML), /\+4 \(\+4\.04%\)$/);
  t.c.setHeaderOpt('values', false);
  assert.equal(text(t.els.hv.innerHTML), '+4 (+4.04%)');
});

test('negative change uses the minus sign', () => {
  const t = setup({ closes: [100, 99] });
  t.c.setHeaderOpt('change', true);
  assert.match(text(t.els.hv.innerHTML), /−1 \(−1\.00%\)$/);
});

test('setHeaderOpt persists and ignores unknown keys', () => {
  const t = setup();
  t.c.setHeaderOpt('bogus', true);
  assert.equal(t.saves.length, 0);
  t.c.setHeaderOpt('name', false);
  assert.equal(t.saves.at(-1)[1].name, false);
  assert.equal(t.els.ttl.hidden, true);
});

test('row hides when every part is off; resetHeaderCfg restores defaults', () => {
  const t = setup();
  t.c.setHeaderOpt('name', false);
  t.c.setHeaderOpt('values', false);
  assert.equal(t.els.tl.hidden, true);
  assert.deepEqual(t.els.cw.classList.last, ['hdr-off', true]);
  t.c.resetHeaderCfg();
  assert.equal(t.els.tl.hidden, false);
  assert.deepEqual(toHostValue(t.headerCfg), { name: true, values: true, change: false });
});

test('header() writes the symbol title', () => {
  const t = setup();
  t.c.header();
  assert.match(t.els.ttl.textContent, /^BTC \/ TetherUS PERPETUAL CONTRACT · 1h · Binance$/);
});

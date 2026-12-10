/* Unit tests — indicators/modules/volume.js: bar colouring, volume MA, live tail, alerts. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../../tests/helpers/load-fragments.mjs';

const { context } = loadFragments({ bundle: 'indicators', files: ['core/kit.js', 'modules/volume.js'], globals: { cUp: '#00ff00', cDn: '#ff0000' } });
const vol = context.INDREG.get('volume');
const P = (o = {}) => ({ ...vol.defaults, ...o });
const bars = [
  { time: 1, open: 10, high: 12, low: 9, close: 11, v: 100 },
  { time: 2, open: 11, high: 12, low: 9, close: 10, v: 200 },
  { time: 3, open: 10, high: 13, low: 9, close: 12, v: 300 },
  { time: 4, open: 12, high: 13, low: 9, close: 9, v: 400 },
];

test('one histogram point per candle with its volume; missing volume becomes 0', () => {
  const [h] = toHostValue(vol.calc([...bars, { time: 5, open: 1, high: 1, low: 1, close: 1 }], P()));
  assert.deepEqual(h.map(x => x.value), [100, 200, 300, 400, 0]);
  assert.deepEqual(h.map(x => x.time), [1, 2, 3, 4, 5]);
});

test('colour follows candle direction by default and previous close when pc is on', () => {
  const colours = (p) => toHostValue(vol.calc(bars, P(p))[0]).map(x => x.color);
  const byBody = colours({});
  assert.equal(byBody[0], byBody[2]);
  assert.notEqual(byBody[0], byBody[1]);
  // bar 2: close 10 < open 11 (down by body) ; vs previous close 11 -> down as well; bar 3 close 12 >= 10 up
  const byPrev = colours({ pc: true });
  assert.equal(byPrev[2], byBody[0]);
  assert.equal(byPrev[3], byBody[1]);
});

test('custom colours replace candle colours; edited() switches custom on', () => {
  const ind = { p: P() };
  vol.edited(ind, 'upColor');
  assert.equal(ind.p.custom, true);
  const ind2 = { p: P() };
  vol.edited(ind2, 'op');
  assert.equal(ind2.p.custom, false);
  const [h] = toHostValue(vol.calc(bars, P({ custom: true, upColor: '#0000ff', dnColor: '#ffff00', op: 100 })));
  assert.match(h[0].color, /0,\s*0,\s*255/);
  assert.match(h[1].color, /255,\s*255,\s*0/);
});

test('volume MA appears only when enabled, starts after maLen-1 candles and is the plain mean', () => {
  assert.deepEqual(toHostValue(vol.calc(bars, P())[1]), []);
  const ma = toHostValue(vol.calc(bars, P({ showMA: true, maLen: 2 }))[1]);
  assert.deepEqual(ma.map(x => x.value), [150, 250, 350]);
  assert.deepEqual(ma.map(x => x.time), [2, 3, 4]);
});

test('alertPrep always enables the MA without mutating the input', () => {
  const p = P();
  assert.equal(vol.alertPrep(p).showMA, true);
  assert.equal(p.showMA, false);
});

test('tail equals the last calc point; null for no data', () => {
  const p = P({ showMA: true, maLen: 2 });
  const full = toHostValue(vol.calc(bars, p));
  assert.deepEqual(toHostValue(vol.tail(bars, p)), [full[0].at(-1), full[1].at(-1)]);
  assert.equal(vol.tail([], p), null);
  assert.equal(vol.tail(bars, P())[1], null);
});

test('label, need', () => {
  assert.equal(vol.label({ p: P() }), 'Volume');
  assert.equal(vol.label({ p: P({ showMA: true, maLen: 20 }) }), 'Volume MA 20');
  assert.equal(vol.need(P()), 1);
  assert.equal(vol.need(P({ showMA: true, maLen: 20 })), 20);
});

test('alerts: crossing above/below the MA and spike fire only on the crossing bar', () => {
  const by = Object.fromEntries(vol.alerts.map(a => [a.id, a]));
  const c = (prevV, barV, before, now) => ({ prev: { v: prevV }, bar: { v: barV }, before: () => before, now: () => now });
  assert.equal(by.volumeAboveMA.test(c(90, 110, 100, 100)), true);
  assert.equal(by.volumeAboveMA.test(c(110, 120, 100, 100)), false);
  assert.equal(by.volumeBelowMA.test(c(110, 90, 100, 100)), true);
  assert.equal(by.volumeBelowMA.test(c(90, 80, 100, 100)), false);
  assert.equal(by.volumeSpike.test(c(100, 200, 100, 100), { mult: 2 }), true);
  assert.equal(by.volumeSpike.test(c(200, 300, 100, 100), { mult: 2 }), false, 'already spiking');
  assert.equal(by.volumeSpike.test(c(0, 5, 0, 0), { mult: 2 }), false, 'zero average never spikes');
});

/*
 * Unit tests — app/chart/price-scale.js (linear / logarithmic price scale)
 *
 * Expected behaviour: log mode is accepted only for datasets with strictly positive OHLC; otherwise linear stays
 * active and a warning is shown; a valid switch applies the native mode, updates the Canvas selector and persists the choice;
 * validatePriceScaleForData falls back to linear when data later becomes invalid; unknown modes are rejected.
 * Mocks: fake chart.priceScale, in-memory store, element stubs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';

function setup({ saved = 'linear', data = [{ open: 1, high: 2, low: 1, close: 2 }], hasApply = true } = {}) {
  const applied = [], saves = {}, els = {};
  const el = (id) => (els[id] ??= { id, hidden: true, textContent: '', addEventListener() {}, querySelectorAll: () => [] });
  const globals = {
    KEYS: { priceScaleMode: 'psm' },
    LightweightCharts: { PriceScaleMode: { Normal: 0, Logarithmic: 1 } },
    store: { get: () => saved, set: (k, v) => { saves[k] = v; } },
    $: el, data,
    chart: { priceScale: () => (hasApply ? { applyOptions: (o) => applied.push(o) } : {}) },
    document: { addEventListener() {} },
    setTimeout: () => 1, clearTimeout() {},
  };
  const { context } = loadFragments({ bundle: 'app', files: ['chart/price-scale.js'], globals });
  applied.length = 0;
  return { c: context, applied, saves, els };
}

test('accepts log mode for positive data, applies it and persists it', () => {
  const t = setup();
  assert.equal(t.c.setPriceScaleMode('log'), true);
  assert.deepEqual(t.applied.at(-1).mode, 1);
  assert.equal(t.els['scale-log'].checked, true);
  assert.equal(t.saves.psm, 'log');
});

test('rejects log mode when data has non-positive prices and warns', () => {
  const t = setup({ data: [{ open: 0, high: 1, low: 0, close: 1 }] });
  assert.equal(t.c.setPriceScaleMode('log'), false);
  assert.equal(t.applied.length, 0);
  assert.match(t.els.scaleWarning.textContent, /positive OHLC/);
  assert.equal(t.els.scaleWarning.hidden, false);
});

test('warn:false suppresses the warning', () => {
  const t = setup({ data: [{ open: -1, high: 1, low: -1, close: 1 }] });
  assert.equal(t.c.setPriceScaleMode('log', { warn: false }), false);
  assert.equal(t.els.scaleWarning, undefined);
});

test('persist:false does not write to the store', () => {
  const t = setup();
  assert.equal(t.c.setPriceScaleMode('log', { persist: false }), true);
  assert.equal(t.saves.psm, undefined);
});

test('unknown modes are rejected', () => {
  assert.equal(setup().c.setPriceScaleMode('sqrt'), false);
});

test('fails gracefully when the chart cannot apply options', () => {
  const t = setup({ hasApply: false });
  assert.equal(t.c.setPriceScaleMode('log'), false);
  assert.match(t.els.scaleWarning.textContent, /does not expose/);
});

test('validatePriceScaleForData falls back to linear for invalid data', () => {
  const t = setup({ saved: 'log' });
  t.c.data.push({ open: NaN, high: 1, low: 1, close: 1 });
  t.c.validatePriceScaleForData();
  assert.equal(t.els['scale-linear'].checked, true);
  assert.equal(t.saves.psm, 'linear');
  assert.match(t.els.scaleWarning.textContent, /log scale off/i);
});

test('validatePriceScaleForData leaves valid data alone', () => {
  const t = setup({ saved: 'log' });
  t.c.validatePriceScaleForData();
  assert.equal(t.saves.psm, undefined);
});

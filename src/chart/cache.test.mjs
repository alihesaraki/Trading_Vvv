/* In-memory chart cache: isolate chart generations with a tiny shared-state stub. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';

function setup() {
  return loadFragments({ bundle: 'app', files: ['chart/cache.js'], globals: { curKey: '', data: [], noMore: false } }).context;
}

test('stash ignores missing keys and empty batches instead of replacing good history', () => {
  const c = setup();
  c.data = [{ time: 1 }]; c.stash();
  assert.equal(c.cache.size, 0);
  c.curKey = 'A|1m'; c.noMore = true; c.stash();
  c.data = []; c.stash();
  assert.equal(c.cache.get(c.curKey).d[0].time, 1);
  assert.equal(c.cache.get(c.curKey).nm, true);
});

test('refreshing a key protects it from eviction at the 32-chart limit', () => {
  const c = setup();
  c.data = [{ time: 1 }];
  for (let i = 0; i < 32; ++i) { c.curKey = `S${i}|1m`; c.stash(); }
  c.curKey = 'S0|1m'; c.stash();
  c.curKey = 'S32|1m'; c.stash();
  assert.equal(c.cache.size, 32);
  assert.equal(c.cache.has('S0|1m'), true);
  assert.equal(c.cache.has('S1|1m'), false);
});

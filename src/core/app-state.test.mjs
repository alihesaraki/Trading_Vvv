/*
 * Unit tests — app/core/app-state.js
 * Expected: set notifies only on change with (value, previous); notify re-fires in-place mutations; unsubscribe works;
 * a throwing subscriber does not block others; batch defers and coalesces notifications.
 * Dependencies: none.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';
import { createAppGlobals } from '../../tests/helpers/browser-stubs.mjs';

const fresh = () => loadFragments({ bundle: 'app', files: ['core/app-state.js'], globals: { ...createAppGlobals().globals, console: { warn() {} } }, expose: ['appState'] }).exposed.appState;

test('set notifies only on change', () => {
  const s = fresh(), seen = [];
  s.subscribe('a', (v, p) => seen.push([v, p]));
  assert.equal(s.set('a', 1), true);
  assert.equal(s.set('a', 1), false);
  s.set('a', 2);
  assert.deepEqual(seen, [[1, undefined], [2, 1]]);
});
test('notify re-fires, unsubscribe stops', () => {
  const s = fresh(); let n = 0;
  const off = s.subscribe('t', () => n++);
  s.notify('t'); off(); s.notify('t');
  assert.equal(n, 1);
});
test('throwing subscriber does not block others', () => {
  const s = fresh(); let ok = 0;
  s.subscribe('x', () => { throw new Error('boom'); });
  s.subscribe('x', () => ok++);
  s.set('x', 1);
  assert.equal(ok, 1);
});
test('batch coalesces and defers', () => {
  const s = fresh(), seen = [];
  s.subscribe('k', v => seen.push(v));
  s.batch(() => { s.set('k', 1); s.set('k', 2); assert.equal(seen.length, 0); });
  assert.deepEqual(seen, [2]);
});

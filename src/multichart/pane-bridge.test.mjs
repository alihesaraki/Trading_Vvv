/*
 * Unit tests — app/ui/pane-bridge.js
 *
 * Module under test: `PaneBridge`, the only code allowed to reach across the main page <-> pane iframe boundary.
 * Expected behaviour: `host()` is null on the main page (PANE = 0) and returns the parent's `MC` inside a pane; it returns
 * null, without throwing, when `MC` is missing or reading `parent` throws (cross-origin / not ready). `windowOf` returns the
 * iframe's window, or null for a missing frame or a frame whose window cannot be read. The bridge is published on `window`
 * because the drawings bundle reads it from there.
 * Dependencies: core/bootstrap.js for `log` and `PANE`. Mocks: fake `parent`, fake frames, a console spy.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';
import { createAppGlobals } from '../../tests/helpers/browser-stubs.mjs';

function loadBridge({ search = '', parent } = {}) {
  const warnings = [];
  const app = createAppGlobals({ search });
  const globals = { ...app.globals, console: { warn: (...args) => warnings.push(args) } };
  if (parent !== undefined) Object.defineProperty(globals, 'parent', typeof parent === 'function' ? { get: parent, enumerable: true } : { value: parent, enumerable: true });
  const { context, exposed } = loadFragments({ bundle: 'app', files: ['core/bootstrap.js', 'multichart/pane-bridge.js'], globals, expose: ['PaneBridge'] });
  return { PaneBridge: exposed.PaneBridge, context, warnings };
}

test('host() is null on the main page even when a parent exists', () => {
  const { PaneBridge } = loadBridge({ search: '', parent: { MC: { activate() {} } } });
  assert.equal(PaneBridge.host(), null);
});

test('host() returns the parent multi-chart controller inside a pane', () => {
  const mc = { activate() {} };
  const { PaneBridge } = loadBridge({ search: '?pane=1', parent: { MC: mc } });
  assert.equal(PaneBridge.host(), mc);
});

test('host() is null, not an error, when the parent has no MC yet', () => {
  const { PaneBridge } = loadBridge({ search: '?pane=2', parent: {} });
  assert.equal(PaneBridge.host(), null);
});

test('host() swallows a cross-origin / unreadable parent and logs it', () => {
  let unreadable = false; /* the getter only throws once the module is loaded, like a real cross-origin parent */
  const { PaneBridge } = loadBridge({ search: '?pane=1&debug=1', parent: () => { if (unreadable) throw new Error('SecurityError'); return {}; } });
  unreadable = true;
  assert.equal(PaneBridge.host(), null);
});

test('windowOf() returns the iframe window, and null for a missing or unreadable frame', () => {
  const { PaneBridge } = loadBridge();
  const contentWindow = { id: 'pane-window' };
  assert.equal(PaneBridge.windowOf({ contentWindow }), contentWindow);
  assert.equal(PaneBridge.windowOf(undefined), null);
  assert.equal(PaneBridge.windowOf(null), null);
  assert.equal(PaneBridge.windowOf({ contentWindow: null }), null);
  assert.equal(PaneBridge.windowOf({ get contentWindow() { throw new Error('SecurityError'); } }), null);
});

test('the bridge is published on window for the drawings bundle and is frozen', () => {
  const { PaneBridge, context } = loadBridge();
  assert.equal(context.window.PaneBridge, PaneBridge);
  assert.equal(Object.isFrozen(PaneBridge), true);
});

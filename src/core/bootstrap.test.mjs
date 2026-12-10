/*
 * Unit tests — app/core/bootstrap.js
 *
 * Module under test: the app foundation every other app fragment relies on — the never-throwing `store`
 * wrapper around localStorage, the opt-in `log`, `clamp`, and the multi-chart `PANE` number parsed from the URL.
 * Expected behaviour: storage failures (blocked, full, corrupt JSON) degrade to defaults / `false` instead of
 * exceptions; saving a drawing list announces itself to the alert engine; only ?pane=1..3 selects a pane.
 * Dependencies: none beyond browser globals. Mocks: in-memory localStorage, a location object, and a console
 * spy; the real module code runs unchanged.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';
import { createAppGlobals, createFakeLocalStorage } from '../../tests/helpers/browser-stubs.mjs';

function loadBootstrap({ storage = createFakeLocalStorage(), search = '' } = {}) {
  const warnings = [];
  const app = createAppGlobals({ storage, search });
  const { context, exposed } = loadFragments({
    bundle: 'app',
    files: ['core/bootstrap.js'],
    globals: { ...app.globals, console: { warn: (...args) => warnings.push(args) } },
    expose: ['PANE', 'store', 'log', 'clamp'],
  });
  return { api: { ...context, ...exposed }, storage, warnings, dispatched: app.dispatched };
}

test('store.get returns the stored JSON value, or the default when missing, null or corrupt', () => {
  const { api, storage } = loadBootstrap();
  storage.setItem('number', '42');
  storage.setItem('nothing', 'null');
  storage.setItem('broken', '{not json');
  assert.equal(api.store.get('number', 0), 42);
  assert.equal(api.store.get('missing', 'fallback'), 'fallback');
  assert.equal(api.store.get('nothing', 'fallback'), 'fallback');
  assert.equal(api.store.get('broken', 'fallback'), 'fallback');
});

test('store.get survives a localStorage that throws on read (blocked storage)', () => {
  const { api } = loadBootstrap({ storage: { getItem() { throw new Error('SecurityError'); } } });
  assert.equal(api.store.get('anything', 'fallback'), 'fallback');
});

test('store.get returns the default when the alert record reader throws, and reports it', () => {
  const { api, storage, warnings } = loadBootstrap();
  storage.setItem('debug', '1');
  api.window.browserAlertRecords = { get() { throw new SyntaxError('corrupt alert record'); } };
  assert.deepEqual(api.store.get('alerts', []), []);
  assert.equal(warnings.length, 1);
});

test('store.set persists JSON and reports success; a full or blocked storage returns false instead of throwing', () => {
  const { api, storage } = loadBootstrap();
  assert.equal(api.store.set('key', { a: 1 }), true);
  assert.equal(storage.getItem('key'), '{"a":1}');

  const { api: blocked } = loadBootstrap({ storage: createFakeLocalStorage({ failWrites: true }) });
  assert.equal(blocked.store.set('key', 1), false);
});

test('saving a drawing list announces it at once (storage events only reach OTHER tabs)', () => {
  const { api, dispatched } = loadBootstrap();
  api.store.set('dr:v1:BTCUSDT', []);
  api.store.set('alerts', []);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].type, 'tv-drawings-saved');
  assert.equal(dispatched[0].detail.symbol, 'BTCUSDT');
});

test('log.warn is silent unless the debug flag is set, and never throws', () => {
  const { api, storage, warnings } = loadBootstrap();
  api.log.warn('scope', new Error('x'));
  assert.equal(warnings.length, 0);
  storage.setItem('debug', '1');
  api.log.warn('scope', new Error('x'));
  assert.equal(warnings.length, 1);

  const { api: blocked } = loadBootstrap({ storage: { getItem() { throw new Error('blocked'); } } });
  assert.doesNotThrow(() => blocked.log.warn('scope', new Error('x')));
});

test('PANE is 1..3 only when ?pane= says so; everything else is the main chart (0)', () => {
  const paneFor = (search) => loadBootstrap({ search }).api.PANE;
  assert.equal(paneFor(''), 0);
  assert.equal(paneFor('?pane=1'), 1);
  assert.equal(paneFor('?x=1&pane=3&y=2'), 3);
  for (const search of ['?pane=0', '?pane=4', '?pane=12', '?panel=2', '?pane=']) assert.equal(paneFor(search), 0, search);
});

test('clamp bounds a value to [min, max]', () => {
  const { api } = loadBootstrap();
  assert.equal(api.clamp(5, 0, 10), 5);
  assert.equal(api.clamp(-5, 0, 10), 0);
  assert.equal(api.clamp(50, 0, 10), 10);
});

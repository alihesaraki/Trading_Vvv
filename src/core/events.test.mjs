/*
 * Unit tests — app/core/events.js
 *
 * Module under test: the synchronous application event hub (`appEvents`, `APP_EVENTS`) that lets the market-data layer
 * tell the alert engine about prices without calling it.
 * Expected behaviour: handlers run synchronously in subscription order; `on` returns an unsubscribe function;
 * a throwing handler is logged and never stops the other handlers or the publisher; `collect` concatenates the arrays
 * the handlers return and ignores other answers; the event-name table is frozen and its names are unique.
 * Dependencies: core/bootstrap.js for `log`. Mocks: a console spy only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';
import { createAppGlobals } from '../../tests/helpers/browser-stubs.mjs';

function loadHub() {
  const warnings = [];
  const app = createAppGlobals({ search: '?debug=1' });
  const { exposed } = loadFragments({
    bundle: 'app',
    files: ['core/bootstrap.js', 'core/events.js'],
    globals: { ...app.globals, console: { warn: (...args) => warnings.push(args) } },
    expose: ['appEvents', 'APP_EVENTS'],
  });
  return { appEvents: exposed.appEvents, APP_EVENTS: exposed.APP_EVENTS, warnings };
}

test('emit runs every subscriber synchronously, in subscription order, with the payload', () => {
  const { appEvents } = loadHub();
  const calls = [];
  appEvents.on('x', (payload) => calls.push(['first', payload]));
  appEvents.on('x', (payload) => calls.push(['second', payload]));
  appEvents.emit('x', 7);
  assert.deepEqual(calls, [['first', 7], ['second', 7]]);
});

test('on returns an unsubscribe function that stops further deliveries', () => {
  const { appEvents } = loadHub();
  let count = 0;
  const off = appEvents.on('x', () => { count++; });
  appEvents.emit('x');
  off();
  appEvents.emit('x');
  assert.equal(count, 1);
});

test('a throwing subscriber is isolated: the others still run, the publisher does not throw', () => {
  const { appEvents } = loadHub();
  const calls = [];
  appEvents.on('x', () => { throw new Error('boom'); });
  appEvents.on('x', () => calls.push('after'));
  assert.doesNotThrow(() => appEvents.emit('x'));
  assert.deepEqual(calls, ['after']);
});

test('emit with no subscribers is a no-op', () => {
  const { appEvents } = loadHub();
  assert.doesNotThrow(() => appEvents.emit('nobody-listens', { a: 1 }));
});

test('collect concatenates the arrays subscribers return and ignores every other answer', () => {
  const { appEvents } = loadHub();
  appEvents.on('streams', () => ['a', 'b']);
  appEvents.on('streams', () => undefined);
  appEvents.on('streams', () => 'not-an-array');
  appEvents.on('streams', () => { throw new Error('boom'); });
  appEvents.on('streams', ({ idle }) => (idle ? ['idle'] : []));
  assert.deepEqual(JSON.parse(JSON.stringify(appEvents.collect('streams', { idle: true }))), ['a', 'b', 'idle']);
  assert.deepEqual(JSON.parse(JSON.stringify(appEvents.collect('nobody'))), []);
});

test('a subscriber added or removed while an event is being delivered does not disturb that delivery', () => {
  const { appEvents } = loadHub();
  const calls = [];
  let off;
  appEvents.on('x', () => { calls.push('one'); off(); appEvents.on('x', () => calls.push('late')); });
  off = appEvents.on('x', () => calls.push('two'));
  appEvents.emit('x');
  assert.deepEqual(calls, ['one', 'two']);
  appEvents.emit('x');
  assert.deepEqual(calls, ['one', 'two', 'one', 'late']);
});

test('APP_EVENTS is frozen and every event name is unique', () => {
  const { APP_EVENTS } = loadHub();
  assert.equal(Object.isFrozen(APP_EVENTS), true);
  const names = Object.values(APP_EVENTS);
  assert.equal(new Set(names).size, names.length);
});

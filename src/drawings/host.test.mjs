/*
 * Unit tests — drawings/host.js
 *
 * Module under test: the single adapter through which the drawings bundle reaches app services published on window.
 * Expected behaviour: every accessor looks the service up at call time (late-bound), forwards its arguments and result,
 * and degrades to false / [] / null / no-op when the service is missing, so the drawings UI never throws at load or click time.
 * Dependencies: none. A plain object stands in for `window`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';

const make = (globals = {}) => loadFragments({ bundle: 'drawings', files: ['drawings/host.js'], globals, expose: ['hostAlerts', 'hostIndicators', 'hostMenu'] }).context;

test('without any app service every accessor returns a harmless default', () => {
  const h = make();
  assert.equal(h.hostAlerts.canAlertOnDrawing({}), false);
  assert.equal(h.hostAlerts.hasDrawingAlert({}), false);
  assert.equal(h.hostAlerts.canOpenForDrawing(), false);
  assert.deepEqual([...h.hostAlerts.summariesForDrawing('x')], []);
  assert.doesNotThrow(() => { h.hostAlerts.openForDrawing({}); h.hostAlerts.openById(1); h.hostAlerts.openManager(); h.hostAlerts.toggleDrawingAlert({}); });
  assert.doesNotThrow(() => { h.hostIndicators.removeAll(); h.hostIndicators.setVisible(true); });
  assert.equal(h.hostIndicators.api(), undefined);
  assert.equal(h.hostMenu(), undefined);
});

test('services are forwarded with their arguments and results', () => {
  const calls = [];
  const h = make({
    canAlertOnDrawing: (d) => d.ok,
    openAlertForDrawing: (d) => calls.push(['open', d.id]),
    getDrawingAlertSummaries: (id) => [{ id }],
    showMenu: () => 'menu',
  });
  assert.equal(h.hostAlerts.canAlertOnDrawing({ ok: true }), true);
  assert.equal(h.hostAlerts.canOpenForDrawing(), true);
  h.hostAlerts.openForDrawing({ id: 7 });
  assert.deepEqual(calls, [['open', 7]]);
  assert.equal(h.hostAlerts.summariesForDrawing(3)[0].id, 3);
  assert.equal(h.hostMenu()(), 'menu');
});

test('lookups are late-bound: a service published after load is picked up', () => {
  const h = make();
  assert.equal(h.hostAlerts.canAlertOnDrawing({}), false);
  h.canAlertOnDrawing = () => true;
  assert.equal(h.hostAlerts.canAlertOnDrawing({}), true);
  let hidden;
  h.features.indicators = { setVisible: (v) => { hidden = v; } };
  h.hostIndicators.setVisible(false);
  assert.equal(hidden, false);
});

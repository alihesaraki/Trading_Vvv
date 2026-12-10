/*
 * Integration test — dependency direction between src/<feature>/ folders
 *
 * Why: features share one global scope, so nothing stops chart code from calling alerts code. Rule (see LAYERS in
 * tests/helpers/feature-deps.mjs): core < ui < chart < data < {watchlist, alerts, indicators, drawings, replay,
 * multichart}. A file may only use names from a strictly lower layer; peers in the top layer must not know each other.
 * Expected behaviour: every cross-feature use is either allowed by the rule or listed in
 * feature-boundaries.baseline.json (known debt). The baseline is a ratchet: new violations fail, and fixed ones
 * must be deleted from the file (npm run test:boundaries:write regenerates it).
 * Limits: name-based static scan, blind to string lookups like window['x'].
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAllowed, scanFeatureDeps } from '../helpers/feature-deps.mjs';

const root = new URL('../../', import.meta.url);
const baselineUrl = new URL('tests/integration/feature-boundaries.baseline.json', root);
const violations = scanFeatureDeps(new URL('src/', root).pathname).filter((e) => !isAllowed(e));

if (process.env.WRITE_BOUNDARY_BASELINE) {
  writeFileSync(baselineUrl, JSON.stringify(violations, null, 2) + '\n');
}
const baseline = JSON.parse(readFileSync(baselineUrl, 'utf8'));

test('no new feature dependency violates the layer rule', () => {
  const fresh = violations.filter((v) => !baseline.includes(v));
  assert.deepEqual(fresh, [], `New upward/peer dependencies:\n${fresh.join('\n')}`);
});

test('baseline lists only violations that still exist (remove fixed ones)', () => {
  const stale = baseline.filter((b) => !violations.includes(b));
  assert.deepEqual(stale, [], `Fixed — delete from baseline:\n${stale.join('\n')}`);
});

test('scanner pins: a lower-to-higher edge is rejected, higher-to-lower is allowed', () => {
  assert.equal(isAllowed('core/a.js -> chart'), false);
  assert.equal(isAllowed('alerts/a.js -> indicators'), false);
  assert.equal(isAllowed('alerts/a.js -> core'), true);
});

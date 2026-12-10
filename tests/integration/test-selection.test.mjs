/*
 * Integration test — changed-file test selection (scripts/test-selection.mjs) against the real registry
 *
 * Why: an AI agent or developer relies on this to run the right tests after an edit. The documented promises are:
 * a change selects its own tests and its dependents' tests, never unrelated ones; shared/build configuration
 * requires the full suite; unknown source files are reported instead of ignored.
 * Dependencies: the real tests/test-registry.json; file existence is faked as "true" so the test does not depend
 * on the working tree.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRegistry, selectTests, globToRegExp } from '../../scripts/test-selection.mjs';

const registry = loadRegistry();
const select = (changedFiles, extra = {}) => selectTests({ registry, changedFiles, ...extra });

test('a utility change selects only its own test (authentication-style isolation)', () => {
  const plan = select(['src/drawings/core/math.js']);
  assert.ok(plan.tests.includes('src/drawings/core/math.test.mjs'));
  assert.ok(!plan.tests.some((file) => /alert|indicators|rsi/.test(file)), `unrelated tests selected: ${plan.tests}`);
});

test('a change expands to the tests of modules that load it, and only those', () => {
  const plan = select(['src/alerts/alert-conditions.js']);
  assert.deepEqual(plan.tests, ['src/alerts/alert-conditions.test.mjs', 'src/alerts/alert-eval.test.mjs', 'src/alerts/alert-indicator.test.mjs', 'src/alerts/alert-panel-state.test.mjs', 'src/alerts/alert-storage.test.mjs', 'src/data/market-caps.test.mjs']);
  assert.deepEqual(plan.untestedImpacted, ['app-multichart'], 'only untested dependents are reported');
});

test('changing one moving-average module does not select its siblings', () => {
  assert.deepEqual(select(['src/indicators/modules/ema.js']).tests, ['src/indicators/modules/ema.test.mjs']);
  assert.equal(select(['src/indicators/shared/ma-base.js']).tests.length, 3, 'the shared factory affects all three');
});

test('editing a test file runs just that test', () => {
  assert.deepEqual(select(['src/drawings/runtime/store.test.mjs']).tests, ['src/drawings/runtime/store.test.mjs']);
});

test('build, CI and shared test infrastructure changes require the full suite', () => {
  for (const file of ['scripts/manifest.mjs', 'package.json', 'tests/helpers/load-fragments.mjs', '.github/workflows/ci.yml']) {
    assert.equal(select([file]).fullSuite, true, file);
  }
});

test('an untested module falls back to the build safety net and says so', () => {
  const plan = select(['src/multichart/multichart.js']);
  assert.deepEqual(plan.tests, ['tests/integration/build-reproducible.test.mjs']);
  assert.deepEqual(plan.untestedImpacted, ['app-multichart']);
});

test('documentation selects nothing; index.html asks for a manual check; dist/ selects the build test', () => {
  assert.deepEqual(select(['README.md', 'docs/ARCHITECTURE.md']).tests, []);
  assert.equal(select(['index.html']).manual.length, 1);
  assert.deepEqual(select(['dist/app.js']).tests, ['tests/integration/build-reproducible.test.mjs']);
});

test('an unregistered source file is reported as unmapped rather than ignored', () => {
  assert.deepEqual(select(['src/core/brand-new.js']).unmapped, ['src/core/brand-new.js']);
});

test('--module expands like a changed source file and --integration adds the integration tests', () => {
  assert.ok(select([], { moduleIds: ['app-alert-conditions'] }).tests.includes('src/alerts/alert-storage.test.mjs'));
  const withIntegration = select(['src/drawings/core/math.js'], { withIntegration: true }).tests;
  assert.ok(withIntegration.includes('tests/integration/manifest-completeness.test.mjs'));
  assert.deepEqual(select([], { moduleIds: ['nope'] }).unmapped, ['unknown module "nope"']);
});

test('glob patterns: ** crosses directories, * does not', () => {
  assert.ok(globToRegExp('.github/**').test('.github/workflows/ci.yml'));
  assert.ok(globToRegExp('**/*.md').test('README.md'));
  assert.ok(globToRegExp('**/*.md').test('docs/deep/x.md'));
  assert.ok(globToRegExp('scripts/test-*.mjs').test('scripts/test-select.mjs'));
  assert.equal(globToRegExp('scripts/*.mjs').test('scripts/a/b.mjs'), false);
});

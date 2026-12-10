/*
 * Integration test — tests/test-registry.json is consistent with the project
 *
 * Why: targeted test selection is only as good as the registry. A stale path, an unowned source file or a
 * missing dependency would make the selector skip tests that matter.
 * Expected behaviour: ids unique; every referenced file exists; every manifest file is owned by exactly one
 * module (in the right bundle); every src/**\/*.test.mjs and tests/integration file is registered; dependsOn
 * references real modules and has no cycles; docs/TEST_REGISTRY.md equals the rendered registry.
 * Dependencies: file system, scripts/manifest.mjs, scripts/test-registry.mjs (all real, read-only).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { bundles } from '../../scripts/manifest.mjs';
import { loadRegistry } from '../../scripts/test-selection.mjs';
import { renderRegistryMarkdown } from '../../scripts/test-registry.mjs';

const root = new URL('../../', import.meta.url);
const registry = loadRegistry();
const exists = (path) => existsSync(new URL(path, root));
const walk = (directory, suffix) => readdirSync(new URL(directory, root), { withFileTypes: true, recursive: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
  .map((entry) => `${(entry.parentPath ?? entry.path).replace(new URL(directory, root).pathname, directory)}/${entry.name}`.replace(/\/\//g, '/'))
  .sort();

test('module ids are unique and dependsOn references existing modules', () => {
  const ids = registry.modules.map((module) => module.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const module of registry.modules) {
    for (const dependency of module.dependsOn) {
      assert.ok(ids.includes(dependency), `${module.id} depends on unknown module "${dependency}"`);
      assert.notEqual(dependency, module.id, `${module.id} depends on itself`);
    }
  }
});

test('dependsOn has no cycles (selection would still terminate, but the map would be meaningless)', () => {
  const byId = new Map(registry.modules.map((module) => [module.id, module]));
  const state = new Map();
  const visit = (id, trail) => {
    if (state.get(id) === 'done') return;
    assert.notEqual(state.get(id), 'active', `cycle: ${[...trail, id].join(' -> ')}`);
    state.set(id, 'active');
    byId.get(id).dependsOn.forEach((next) => visit(next, [...trail, id]));
    state.set(id, 'done');
  };
  registry.modules.forEach((module) => visit(module.id, []));
});

test('every source and test path in the registry exists', () => {
  const missing = registry.modules.flatMap((module) => [...module.sources, ...module.tests].filter((path) => !exists(path)).map((path) => `${module.id}: ${path}`));
  assert.deepEqual(missing, []);
  const missingIntegration = [...registry.integrationTests.map((entry) => entry.file), ...registry.safetyNetTests].filter((path) => !exists(path));
  assert.deepEqual(missingIntegration, []);
});

test('every manifest file is owned by exactly one module of the same bundle', () => {
  const owners = new Map();
  for (const module of registry.modules) {
    for (const source of module.sources) {
      assert.equal(owners.has(source), false, `${source} is owned by both ${owners.get(source)} and ${module.id}`);
      owners.set(source, module.id);
    }
  }
  const scripts = walk('src', '.js');
  for (const path of scripts) assert.ok(owners.has(path), `unowned source: ${path}`);
  for (const [bundleName, bundle] of [['styles', bundles.styles]]) {
    for (const file of bundle.files) {
      const path = bundle.dir + file;
      assert.ok(owners.has(path), `${path} is in the manifest but owned by no registry module`);
      assert.equal(registry.modules.find((module) => module.id === owners.get(path)).bundle, bundleName, `${path}: module bundle mismatch`);
    }
  }
  const manifestPaths = new Set([...scripts, ...bundles.styles.files.map(file => bundles.styles.dir + file)]);
  const stray = [...owners.keys()].filter((path) => !manifestPaths.has(path));
  assert.deepEqual(stray, [], 'registry owns files that are not in the manifest');
});

test('every unit test file under src/ and every integration test is registered exactly once', () => {
  const registeredUnit = registry.modules.flatMap((module) => module.tests);
  assert.equal(new Set(registeredUnit).size, registeredUnit.length, 'a test is listed under two modules');
  assert.deepEqual(walk('src/', '.test.mjs').filter((path) => !registeredUnit.includes(path)), [], 'unregistered unit tests');
  const registeredIntegration = registry.integrationTests.map((entry) => entry.file);
  assert.deepEqual(walk('tests/integration/', '.test.mjs').filter((path) => !registeredIntegration.includes(path)), [], 'unregistered integration tests');
});

test('docs/TEST_REGISTRY.md is up to date (run `npm run test:registry:write`)', () => {
  assert.equal(readFileSync(new URL('docs/TEST_REGISTRY.md', root), 'utf8'), renderRegistryMarkdown(registry));
});

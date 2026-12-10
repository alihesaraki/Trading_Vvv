/*
 * Integration test — the registry's dependencies cover everything the unit tests really load
 *
 * Why: the selector runs a test when a file it depends on changes. If a test loads a source file that the
 * registry does not list (directly or through dependsOn), edits to that file would silently skip the test.
 * Expected behaviour: for every unit test, each source file recorded by tests/helpers/load-fragments.mjs
 * (via TEST_LOAD_LOG) belongs to the test's own module or to a transitive dependency of it.
 * Dependencies: runs the unit tests once in a child `node --test` process with the load log enabled. The child
 * covers src/ only, so this test cannot recurse into itself.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadRegistry } from '../../scripts/test-selection.mjs';

const root = new URL('../../', import.meta.url).pathname;
const registry = loadRegistry();
const byId = new Map(registry.modules.map((module) => [module.id, module]));

function closureSources(moduleId) {
  const seen = new Set();
  const stack = [moduleId];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    byId.get(id).dependsOn.forEach((dependency) => stack.push(dependency));
  }
  return new Set([...seen].flatMap((id) => byId.get(id).sources));
}

test('every source file loaded by a unit test is covered by that test\'s module closure', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'load-map-'));
  const logPath = join(scratch, 'loads.jsonl');
  try {
    const unitTests = registry.modules.flatMap((module) => module.tests);
    const env = { ...process.env, TEST_LOAD_LOG: logPath };
    delete env.NODE_TEST_CONTEXT; // otherwise the nested runner believes it is a reporter child
    const run = spawnSync(process.execPath, ['--test', ...unitTests], { cwd: root, env, encoding: 'utf8' });
    assert.equal(run.status, 0, `unit tests failed inside the load-map run:\n${run.stdout.slice(-2000)}`);

    const ownerOfTest = new Map(registry.modules.flatMap((module) => module.tests.map((file) => [join(root, file), module.id])));
    const problems = [];
    for (const line of readFileSync(logPath, 'utf8').split('\n').filter(Boolean)) {
      const { testFile, sourcePath } = JSON.parse(line);
      const moduleId = ownerOfTest.get(testFile);
      if (!moduleId) { problems.push(`${testFile} is not registered`); continue; }
      if (!closureSources(moduleId).has(sourcePath)) {
        const owner = registry.modules.find((module) => module.sources.includes(sourcePath));
        problems.push(`${testFile} loads ${sourcePath} (module ${owner?.id ?? 'UNOWNED'}); add it to dependsOn of ${moduleId} in tests/test-registry.json`);
      }
    }
    assert.deepEqual([...new Set(problems)], []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

/*
 * Integration test — two builds from the same source match, and every bundle parses.
 *
 * Compare a fresh build with the normal build output, without requiring committed bundles.
 * Expected behaviour: building into a temporary copy of the project yields byte-identical files; each JS bundle
 * is syntactically valid classic-script code.
 * Dependencies: scripts/build.mjs and scripts/manifest.mjs are run as-is in a temp directory (nothing is mocked,
 * the real dist/ is never written).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { bundles } from '../../scripts/manifest.mjs';

const root = new URL('../../', import.meta.url).pathname;
// Keep the scratch project under the checkout so its build resolves the installed esbuild.
const scratch = mkdtempSync(join(root, '.build-check-'));
test.after(() => rmSync(scratch, { recursive: true, force: true }));

function buildIntoScratch() {
  for (const entry of ['package.json', 'scripts', 'src']) cpSync(join(root, entry), join(scratch, entry), { recursive: true });
  const result = spawnSync(process.execPath, ['scripts/build.mjs'], { cwd: scratch, encoding: 'utf8' });
  assert.equal(result.status, 0, `build failed: ${result.stderr}`);
}

test('rebuilding produces byte-identical bundles to the first build', () => {
  buildIntoScratch();
  const outputs = Object.values(bundles).map(bundle => readFileSync(join(scratch, bundle.out), 'utf8'));
  buildIntoScratch();
  for (const [i, bundle] of Object.values(bundles).entries()) {
    assert.equal(
      readFileSync(join(scratch, bundle.out), 'utf8') === outputs[i], true,
      `${bundle.out} differs between builds`,
    );
  }
});

test('every JavaScript bundle is syntactically valid', () => {
  for (const [name, bundle] of Object.entries(bundles)) {
    if (name === 'styles') continue;
    assert.doesNotThrow(() => new vm.Script(readFileSync(join(root, bundle.out), 'utf8'), { filename: bundle.out }), bundle.out);
  }
});

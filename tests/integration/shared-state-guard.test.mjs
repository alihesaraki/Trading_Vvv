/*
 * Integration test — guard for the shared global state (src/core/state.js)
 *
 * Why: every field of `state` is published on globalThis, so the whole app shares one namespace and nothing but the
 * author's care stops a field from being defined twice (the `resettingViewport` bug) or being shadowed by a module-level
 * declaration of the same name (a module would then silently read its own copy instead of the shared value).
 * Expected behaviour: no object literal in src/ has a duplicate key, and no module declares at top level a name that is
 * also a field of `state`.
 * Dependencies: file system only (read-only), esbuild (already a dev dependency) to report duplicate keys.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

const sourceRoot = new URL('../../src/', import.meta.url);
const sourceFiles = [];
const walk = (relative) => {
  for (const entry of readdirSync(new URL(relative, sourceRoot), { withFileTypes: true })) {
    if (entry.isDirectory()) walk(`${relative}${entry.name}/`);
    else if (entry.name.endsWith('.js')) sourceFiles.push(relative + entry.name);
  }
};
walk('');
const read = (file) => readFileSync(new URL(file, sourceRoot), 'utf8');

test('no object literal in src/ repeats a key', () => {
  const found = [];
  for (const file of sourceFiles) {
    const { warnings } = transformSync(read(file), { loader: 'js', sourcefile: file, logLevel: 'silent' });
    for (const w of warnings) if (/Duplicate key/.test(w.text)) found.push(`${file}:${w.location?.line} ${w.text}`);
  }
  assert.deepEqual(found, []);
});

test('the state literal has no duplicate field and no module shadows a field at top level', () => {
  const literal = /const state = \{([\s\S]*?)\n\};/.exec(read('core/state.js'))[1];
  const fields = [...literal.matchAll(/(?:^|[,{]\s*)([A-Za-z_$][\w$]*)\s*:/gm)].map((m) => m[1]);
  assert.ok(fields.length > 40, 'state field list looks incomplete');
  assert.deepEqual(fields.filter((f, i) => fields.indexOf(f) !== i), []);
  const names = new Set(fields);
  const shadowed = [];
  for (const file of sourceFiles) {
    if (file === 'core/state.js') continue;
    for (const m of read(file).matchAll(/^(?:export\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)) {
      if (names.has(m[1])) shadowed.push(`${file}: ${m[1]}`);
    }
  }
  assert.deepEqual(shadowed, []);
});

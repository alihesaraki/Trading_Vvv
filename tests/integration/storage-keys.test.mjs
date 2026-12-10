/*
 * Integration test — localStorage key registry (KEYS in src/core/bootstrap.js)
 *
 * Why: the stored key names are user data on disk; a typo or a silent rename loses settings, and a literal passed to
 * store.get/set is invisible to anyone looking for "what does this app persist?".
 * Expected behaviour: every `store.get/set` call in src/ names its key through KEYS (or a documented constant derived from
 * it), no two KEYS entries share a value, and every KEYS entry is used somewhere (no dead keys).
 * Dependencies: file system only (read-only), tests/helpers/load-fragments.mjs (loads bootstrap.js to read KEYS).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { loadFragments, toHostValue } from '../helpers/load-fragments.mjs';
import { createAppGlobals } from '../helpers/browser-stubs.mjs';

const sourceRoot = new URL('../../src/', import.meta.url);
const sourceFiles = [];
const walk = (relative) => {
  for (const entry of readdirSync(new URL(relative, sourceRoot), { withFileTypes: true })) {
    if (entry.isDirectory()) walk(`${relative}${entry.name}/`);
    else if (entry.name.endsWith('.js')) sourceFiles.push(relative + entry.name);
  }
};
walk('');
const readSourceFile = (file) => readFileSync(new URL(file, sourceRoot), 'utf8');

const { exposed } = loadFragments({ bundle: 'app', files: ['core/bootstrap.js'], globals: createAppGlobals().globals, expose: ['KEYS'] });
const KEYS = toHostValue(exposed.KEYS);

test('KEYS: values are unique and non-empty', () => {
  const values = Object.values(KEYS);
  assert.ok(values.length > 30, 'registry looks empty');
  assert.ok(values.every((value) => typeof value === 'string' && value.length > 0));
  const duplicated = values.filter((value, index) => values.indexOf(value) !== index);
  assert.deepEqual(duplicated, []);
});

test('KEYS: the registry is frozen so a feature cannot add or change a key at runtime', () => {
  const { exposed: frozen } = loadFragments({ bundle: 'app', files: ['core/bootstrap.js'], globals: createAppGlobals().globals, expose: ['KEYS'] });
  assert.equal(Object.isFrozen(frozen.KEYS), true);
});

test('store.get/set calls never pass a string literal key (they use KEYS or a constant derived from it)', () => {
  const offenders = [];
  for (const file of sourceFiles) {
    readSourceFile(file).split('\n').forEach((line, index) => {
      if (/^\s*(\/\/|\/?\*)/.test(line)) return;
      if (/(?<![.\w])store\.(get|set)\(\s*['"`]/.test(line)) offenders.push(`${file}:${index + 1}: ${line.trim().slice(0, 90)}`);
    });
  }
  assert.deepEqual(offenders, [], `Use KEYS.<name> instead of a literal key:\n${offenders.join('\n')}`);
});

test('every KEYS entry is referenced outside bootstrap.js (no dead keys)', () => {
  const allSource = sourceFiles.filter((file) => file !== 'app/core/bootstrap.js').map(readSourceFile).join('\n');
  const unused = Object.keys(KEYS).filter((name) => !new RegExp(`KEYS\\.${name}\\b`).test(allSource));
  assert.deepEqual(unused, [], `Unused keys: ${unused.join(', ')}`);
});

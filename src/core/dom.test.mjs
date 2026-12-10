/*
 * Unit tests — app/core/dom.js
 *
 * Module under test: `esc` HTML escaping helper.
 * Expected behaviour: & < > " ' ` are escaped; null/undefined become ''; non-strings are stringified.
 * Dependencies: none (`h` needs a real DOM and is covered by the browser smoke test).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';
import { createAppGlobals } from '../../tests/helpers/browser-stubs.mjs';

const { exposed } = loadFragments({
  bundle: 'app', files: ['core/dom.js'], globals: createAppGlobals().globals, expose: ['esc', 'dropSkeleton'],
});

test('esc escapes all HTML-significant characters', () => {
  assert.equal(exposed.esc(`<a href="x" t='y'>&\``), '&lt;a href=&quot;x&quot; t=&#39;y&#39;&gt;&amp;&#96;');
});
test('esc handles null and numbers', () => {
  assert.equal(exposed.esc(null), '');
  assert.equal(exposed.esc(undefined), '');
  assert.equal(exposed.esc(12), '12');
});

test('dropSkeleton works without a document and is repeatable', () => {
  assert.doesNotThrow(() => { exposed.dropSkeleton(); exposed.dropSkeleton(); });
});

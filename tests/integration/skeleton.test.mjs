/*
 * Integration test — loading skeleton in index.html.
 * Expected behaviour: #skel exists, is styled by inline CSS (so it shows even when dist/min/style.css is missing),
 * and the app removes it on the first successful or failed chart load.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const history = readFileSync(new URL('../../src/data/history.js', import.meta.url), 'utf8');

test('skeleton markup and inline style are present before the stylesheet link', () => {
  assert.ok(html.includes('id="skel"'));
  assert.ok(html.indexOf('#skel{') < html.indexOf('href="dist/min/style.css"'));
});
test('skeleton is hidden from assistive tech and never blocks input', () => {
  assert.match(html, /id="skel" aria-hidden="true"/);
  assert.match(html, /#skel\{[^}]*pointer-events:none/);
});
test('history.js removes the skeleton on success (cache and network) and on error', () => {
  assert.equal((history.match(/dropSkeleton\(\)/g) || []).length, 3);
});

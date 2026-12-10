/* APP_START is emitted at module evaluation. Inspect the resolved static import graph,
 * not the obsolete fragment list. Scanner fixtures below cover the legacy VM helper. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { appInputs } from '../helpers/app-inputs.mjs';
import { bundles } from '../../scripts/manifest.mjs';
import { findLoadOrderHazards, scanFragment } from '../helpers/script-scan.mjs';

function evaluationOrder(inputs) {
  const seen = new Set(), order = [];
  function visit(path) {
    if (seen.has(path)) return;
    seen.add(path);
    for (const dep of inputs[path].imports) if (!dep.external && dep.kind === 'import-statement') visit(dep.path);
    order.push(path);
  }
  visit(bundles.app.entry);
  return order;
}
const startup = 'src/core/startup.js';
test('startup emits APP_START after all static feature modules evaluate', async () => {
  assert.deepEqual(evaluationOrder(await appInputs()).slice(-2), [startup, bundles.app.entry]);
});

test('scanner: finds top-level declarations of every kind, including multi-declarators and destructuring', () => {
  const { declarations } = scanFragment('const a = 1, b = [2, 3];\nlet [c, d] = pair();\nvar e;\nfunction f() { const hidden = 1; }\nclass G {}\n');
  assert.deepEqual(declarations.map((entry) => `${entry.kind}:${entry.name}`).sort(), ['class:G', 'const:a', 'const:b', 'function:f', 'let:c', 'let:d', 'var:e']);
});

test('scanner: function and arrow bodies are deferred, call arguments and object literals run at load time', () => {
  const { loadTimeReads } = scanFragment([
    'function later() { return deferredInFunction; }',
    'const arrow = () => deferredInArrow;',
    'addEventListener("x", (event) => { deferredInHandler(event); });',
    'const config = { value: loadedInLiteral, other: 2 };',
    'setup(loadedInCall);',
  ].join('\n'));
  const names = new Set(loadTimeReads.map((read) => read.name));
  for (const expected of ['loadedInLiteral', 'loadedInCall']) assert.ok(names.has(expected), `${expected} must be a load-time read`);
  for (const ignored of ['deferredInFunction', 'deferredInArrow', 'deferredInHandler', 'event']) assert.ok(!names.has(ignored), `${ignored} must be deferred`);
});

test('scanner: strings, template text, comments and regex literals never count as code', () => {
  const { loadTimeReads, declarations } = scanFragment([
    '// const inComment = 1;',
    'const text = "const inString = 2; mention";',
    'const template = `value ${realRead} and const inTemplate`;',
    'const pattern = /const inRegex = [{(]/g;',
    '/* let inBlock = 3; */',
  ].join('\n'));
  assert.deepEqual(declarations.map((entry) => entry.name).sort(), ['pattern', 'template', 'text']);
  assert.deepEqual([...new Set(loadTimeReads.map((read) => read.name))], ['realRead']);
});

test('hazards: reading a const at load time before a later fragment declares it is reported', () => {
  const report = findLoadOrderHazards([
    { name: 'first.js', source: 'const early = lateValue + 1;\n' },
    { name: 'second.js', source: 'const lateValue = 2;\n' },
  ]);
  assert.equal(report.earlyReads.length, 1);
  assert.match(report.earlyReads[0], /first\.js reads "lateValue".*second\.js/);
});

test('hazards: reading a name only inside a function body is fine, whatever the order', () => {
  const report = findLoadOrderHazards([
    { name: 'first.js', source: 'function useLater() { return lateValue; }\nconst cb = () => lateValue;\n' },
    { name: 'second.js', source: 'const lateValue = 2;\n' },
  ]);
  assert.deepEqual(report, { duplicates: [], earlyReads: [] });
});

test('hazards: a name declared by two fragments is reported', () => {
  const report = findLoadOrderHazards([
    { name: 'first.js', source: 'const shared = 1;\n' },
    { name: 'second.js', source: 'var shared = 2;\n' },
  ]);
  assert.equal(report.duplicates.length, 1);
});

test('mutation: an early transitive import of startup violates the order contract', async () => {
  const inputs = await appInputs();
  inputs[inputs[bundles.app.entry].imports[0].path].imports.push({ kind: 'import-statement', path: startup });
  assert.notEqual(evaluationOrder(inputs).at(-2), startup);
});

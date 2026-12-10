/*
 * Integration test — static GitHub Pages build (scripts/build-pages.mjs, assets/js/static-session.js).
 * Expected behaviour: the published page has no sign-in gate and starts the app itself, every file it references exists,
 * nothing server-side or secret is published, and the storage shim namespaces keys per site path.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { buildPages, transformIndexHtml } from '../../scripts/build-pages.mjs';

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const sourceHtml = await readFile(join(projectRoot, 'index.html'), 'utf8');
const policyOf = html => html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];

async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries.filter(entry => entry.isFile()).map(entry => relative(directory, join(entry.parentPath, entry.name)).split('\\').join('/'));
}

test('published index.html has no sign-in gate and starts the app through the static session shim', () => {
  const html = transformIndexHtml(sourceHtml);
  assert.doesNotMatch(html, /authGate|authStatus|authCard|authEmail|authPassword|supabase/i);
  assert.match(html, /<body class="authenticated">/);
  assert.ok(html.includes('<script src="assets/js/static-session.js"></script>'));
  assert.ok(html.includes('#authLogout{display:none}'));
});

test('published index.html keeps the source Content-Security-Policy unchanged', () => {
  assert.ok(policyOf(sourceHtml));
  assert.equal(policyOf(transformIndexHtml(sourceHtml)), policyOf(sourceHtml));
});

test('the transform fails loudly when the source markup it depends on changes', () => {
  assert.throws(() => transformIndexHtml(sourceHtml.replace('<div id="authGate"', '<div id="renamedGate"')), /sign-in gate/);
  assert.throws(() => transformIndexHtml(sourceHtml.replace('<body>', '<body data-x="1">')), /<body> tag/);
});

test('build output contains the page and its assets, and no server-side or secret files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pages-build-'));
  try {
    const output = await buildPages({ projectRoot, outputDirectory: relative(projectRoot, join(root, 'out')) });
    const files = await listFiles(output);
    for (const required of ['index.html', '.nojekyll', 'dist/min/app.js', 'dist/min/style.css', 'assets/js/loader.js', 'assets/js/static-session.js', 'assets/js/alert-database.js', 'assets/vendor/lightweight-charts.standalone.production.js']) {
      assert.ok(files.includes(required), `missing ${required}`);
    }
    const forbidden = files.filter(file => /(^|\/)(scripts|config|tests|src|docs|node_modules)\//.test(file) || /\.env$|auth-service|session-store|supabase-auth|serve\.mjs/.test(file));
    assert.deepEqual(forbidden, []);
    assert.equal(((await stat(output)).mode & 0o055) === 0o055, true, 'output directory must be world-readable');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const staticSessionSource = await readFile(join(projectRoot, 'assets/js/static-session.js'), 'utf8');

/* Runs static-session.js against a minimal window/document double and returns what it did. */
function runStaticSession(pathname) {
  const appended = [], listeners = [], dispatched = [];
  class StorageEvent { constructor(type, init) { this.type = type; Object.assign(this, init); } }
  const window = {
    location: { pathname },
    document: { body: { appendChild: element => appended.push(element) }, createElement: () => ({}), getElementById: () => null },
    addEventListener: (type, listener, capture) => listeners.push({ type, listener, capture }),
    dispatchEvent: event => dispatched.push(event),
    StorageEvent,
  };
  window.window = window;
  vm.runInNewContext(staticSessionSource, window);
  return { window, appended, listeners, dispatched };
}

test('static session shim scopes storage by site path and loads the app loader', () => {
  const { window, appended } = runStaticSession('/my-repo/index.html');
  assert.equal(window.tradingScope, 'trading.static:%2Fmy-repo%2F:');
  assert.equal(appended.length, 1);
  assert.equal(appended[0].src, 'assets/js/loader.js');
  assert.equal(runStaticSession('/my-repo/').window.tradingScope, window.tradingScope);
  assert.notEqual(runStaticSession('/other-repo/').window.tradingScope, window.tradingScope);
});

test('static session shim re-announces only this site\'s storage keys, without the prefix', () => {
  const { window, listeners, dispatched } = runStaticSession('/my-repo/');
  const storage = listeners.find(entry => entry.type === 'storage');
  assert.ok(storage?.capture, 'storage listener must run in the capture phase to pre-empt the app listeners');
  const scope = window.tradingScope;
  const announce = init => {
    let stopped = false;
    storage.listener({ isTrusted: true, stopImmediatePropagation: () => { stopped = true; }, ...init });
    return stopped;
  };
  assert.equal(announce({ key: scope + 'tv.theme', oldValue: 'a', newValue: 'b' }), true);
  assert.deepEqual(dispatched.map(({ key, oldValue, newValue }) => ({ key, oldValue, newValue })), [{ key: 'tv.theme', oldValue: 'a', newValue: 'b' }]);
  assert.equal(announce({ key: 'another.site.key', oldValue: null, newValue: 'x' }), true);
  assert.equal(announce({ key: null }), true);
  assert.equal(dispatched.length, 1, 'foreign keys and clear() must not reach the app');
  let stopped = false;
  storage.listener({ isTrusted: false, stopImmediatePropagation: () => { stopped = true; } });
  assert.equal(stopped, false, 're-announced (untrusted) events must pass through');
});

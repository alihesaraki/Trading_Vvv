import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../assets/js/loader.js', import.meta.url), 'utf8');
function boot(openLocalAlertDB) {
  const scripts = [], window = { openLocalAlertDB };
  let timeout;
  runInNewContext(source, { window, AbortController, Promise,
    document: { createElement: () => ({ remove() {} }), head: { appendChild: s => scripts.push(s) } },
    setTimeout: cb => { timeout = cb; return 1; }, clearTimeout: () => { timeout = undefined; } });
  return { window, scripts, timeout: () => timeout };
}

test('pending optional download cannot block the ordered library/app queue; late load is ignored', () => {
  let opens = 0;
  const b = boot(() => { opens++; });
  assert.equal(b.scripts[0].async, true);
  b.timeout()();
  assert.equal(b.window.alertStorageStatus.reason, 'timeout');
  assert.match(b.scripts[1].src, /assets\/vendor\//);
  b.window.LightweightCharts = {};
  b.scripts[1].onload();
  b.scripts[0].onload();
  assert.equal(opens, 0);
  assert.deepEqual(b.scripts.slice(2).map(s => s.src), ['dist/min/app.js']);
});

test('pending database open is aborted and late completion cannot start twice', async () => {
  let signal, finish;
  const b = boot(opts => { signal = opts.signal; return new Promise(resolve => { finish = resolve; }); });
  b.scripts[0].onload(); b.timeout()(); finish(); await Promise.resolve();
  assert.equal(signal.aborted, true);
  assert.equal(b.window.alertStorageStatus.reason, 'timeout');
  assert.equal(b.scripts.length, 2);
});

test('normal storage startup clears the deadline without selecting fallback', async () => {
  const b = boot(() => Promise.resolve());
  b.scripts[0].onload(); await Promise.resolve();
  assert.equal(b.timeout(), undefined);
  assert.equal(b.window.alertStorageStatus, undefined);
  assert.equal(b.scripts.length, 2);
});

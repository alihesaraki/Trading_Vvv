/*
 * Integration test — cross-bundle coupling goes through ONE adapter per direction
 *
 * Why: the drawings and indicators bundles load after the app and reach it through `window.*`. When every file does
 * that on its own, renaming or removing a facade silently breaks a button somewhere (the call is guarded by typeof).
 * Expected behaviour: src/drawings/ reads the app only in src/drawings/host.js (and publishes DR/DRX in index.js);
 * every app facade the adapters read is published by the app (src/alerts, src/chart, src/replay ...);
 * src/indicators/ reads the alert facades only through `alertsHost` in engine.js.
 * Dependencies: file system only (read-only).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const root = new URL('../../src/', import.meta.url);
const files = (dir) => readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(`${dir}${e.name}/`) : e.name.endsWith('.js') && !e.name.endsWith('.test.mjs') ? [`${dir}${e.name}`] : []);
const read = (f) => readFileSync(new URL(f, root), 'utf8');
const DOM_ONLY = /window\.(addEventListener|removeEventListener|dispatchEvent|innerWidth|innerHeight)\b/g;
const appReads = (src) => (src.replace(DOM_ONLY, '').match(/\bwindow\.[A-Za-z_$][\w$]*/g) ?? []);

test('src/drawings/ reaches the app through window only in host.js and index.js', () => {
  const offenders = files('drawings/')
    .filter((f) => !['drawings/host.js', 'drawings/index.js'].includes(f))
    .filter((f) => appReads(read(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')).length)
    .map((f) => `${f}: ${appReads(read(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')).join(', ')}`);
  assert.deepEqual(offenders, [], 'import { hostAlerts, hostIndicators } from "../host.js" instead of reading window.*');
});

test('every app facade read by the adapters is published by the app', () => {
  const host = read('drawings/host.js') + read('indicators/core/engine.js');
  const wanted = new Set([...host.matchAll(/fn\("(\w+)"\)/g)].map((m) => m[1]));
  const alertsHostBlock = read('indicators/core/engine.js').match(/const alertsHost = \{[\s\S]*?\n {4}\};/)[0];
  for (const m of alertsHostBlock.matchAll(/window\.(\w+)/g)) wanted.add(m[1]);
  ['IND', 'showMenu'].forEach((n) => wanted.delete(n));
  assert.ok(wanted.has('canAlertOnDrawing') && wanted.has('openAlertForIndicator'), 'both adapters must be inspected');
  const appSource = [...files('alerts/'), ...files('chart/'), ...files('core/'), ...files('ui/')].map(read).join('\n');
  const missing = [...wanted].filter((name) => !new RegExp(`window\\.${name}\\s*=[^=]`).test(appSource)
    && !new RegExp(`(function|const|let|var)\\s+${name}\\b`).test(appSource));
  assert.deepEqual(missing, [], 'adapter reads a facade nobody publishes');
});

test('src/indicators/ reads the alert facades only through alertsHost', () => {
  const engine = read('indicators/core/engine.js');
  const outside = engine.replace(/const alertsHost = \{[\s\S]*?\n {4}\};/, '');
  assert.match(engine, /const alertsHost = \{/);
  assert.doesNotMatch(outside, /window\.(getIndicatorAlertSummaries|openAlertById|openAlertForIndicator)/);
  for (const f of files('indicators/').filter((f) => f !== 'indicators/core/engine.js'))
    assert.doesNotMatch(read(f), /window\.(getIndicatorAlertSummaries|openAlertById|openAlertForIndicator|openAlert\w*)/, f);
});

/*
 * Integration test — vendored chart library (assets/vendor/lightweight-charts.standalone.production.js)
 *
 * Why: updating the library means editing three things by hand (the file, the CDN URLs and the Subresource Integrity hash in the loader). A mismatch fails silently: the browser just refuses the script and the page shows
 * "The chart library could not be loaded". The source must also only use the API of the vendored major version.
 * Expected behaviour:
 *   - the version in the file header, the three CDN URLs and docs/VENDOR_LIBRARY.md is the same;
 *   - LIB_INTEGRITY in assets/js/loader.js is the sha384 of the vendored file;
 *   - every inline <script> has its sha256 in the CSP script-src, and the CSP lists no stale hash;
 *   - src/ does not call the Lightweight Charts 4 methods that version 5 removed.
 * Dependencies: file system only (read-only).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

const repositoryRoot = new URL('../../', import.meta.url);
const readText = (relativePath) => readFileSync(new URL(relativePath, repositoryRoot), 'utf8');

const vendorFile = readFileSync(new URL('assets/vendor/lightweight-charts.standalone.production.js', repositoryRoot));
const vendorText = vendorFile.toString('utf8');
const indexHtml = readText('index.html');
const loaderJs = readText('assets/js/loader.js');
const vendorDocumentation = readText('docs/VENDOR_LIBRARY.md');

const vendoredVersion = /Lightweight Charts[^\n]*?v(\d+\.\d+\.\d+)/.exec(vendorText.slice(0, 400))?.[1];

const inlineScripts = [...indexHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
const cspScriptSource = /script-src([^;]*);/.exec(indexHtml)?.[1] ?? '';
const cspHashes = [...cspScriptSource.matchAll(/'sha256-([^']+)'/g)].map((match) => match[1]);
const sha256Base64 = (text) => createHash('sha256').update(text, 'utf8').digest('base64');

test('the vendored file keeps its license header and declares a version', () => {
  assert.match(vendorText.slice(0, 400), /@license/);
  assert.match(vendorText.slice(0, 400), /Apache License 2\.0/);
  assert.ok(vendoredVersion, 'could not read the version from the file header');
  assert.ok(vendorText.includes(`"${vendoredVersion}"`), 'the version string inside the library differs from its header');
});

test('index.html CDN fallbacks and the docs name the vendored version', () => {
  const cdnVersions = [...(indexHtml + loaderJs).matchAll(/lightweight-charts(?:@|\/)(\d+\.\d+\.\d+)/g)].map((match) => match[1]);
  /* Each fallback appears twice: once in the loader's LIB array, once as an exact URL in the CSP script-src. */
  assert.equal(cdnVersions.length, 6, 'expected the jsDelivr, cdnjs and unpkg fallbacks in both the loader and the CSP');
  assert.deepEqual([...new Set(cdnVersions)], [vendoredVersion]);
  assert.ok(vendorDocumentation.includes(`**${vendoredVersion}**`), 'docs/VENDOR_LIBRARY.md names another version');
});

test('LIB_INTEGRITY is the sha384 of the vendored file', () => {
  const declared = /var LIB_INTEGRITY = '(sha384-[^']+)'/.exec(loaderJs)?.[1];
  const actual = `sha384-${createHash('sha384').update(vendorFile).digest('base64')}`;
  assert.equal(declared, actual, 'regenerate it as described in docs/VENDOR_LIBRARY.md');
});

test('every inline script is allowed by the CSP and the CSP lists no stale script hash', () => {
  assert.equal(inlineScripts.length, 0, 'keep executable scripts in external files');
  const inlineHashes = inlineScripts.map(sha256Base64);
  for (const hash of inlineHashes) assert.ok(cspHashes.includes(hash), `inline script hash sha256-${hash} is missing from the CSP`);
  for (const hash of cspHashes) assert.ok(inlineHashes.includes(hash), `CSP hash sha256-${hash} matches no inline script`);
});

test('src/ uses only the Lightweight Charts 5 API (no chart.addXSeries, no series.setMarkers)', () => {
  const offenders = [];
  const walk = (relativeDirectory) => {
    for (const entry of readdirSync(new URL(relativeDirectory, repositoryRoot), { withFileTypes: true })) {
      const relativePath = `${relativeDirectory}${entry.name}`;
      if (entry.isDirectory()) walk(`${relativePath}/`);
      else if (entry.name.endsWith('.js')) {
        const text = readText(relativePath);
        if (/\.add(?:Candlestick|Line|Area|Bar|Histogram|Baseline)Series\s*\(/.test(text)) offenders.push(`${relativePath}: chart.addXSeries(options)`);
        if (/\bseries\.setMarkers\s*\(/.test(text)) offenders.push(`${relativePath}: series.setMarkers(markers)`);
      }
    }
  };
  walk('src/');
  assert.deepEqual(offenders, []);
});

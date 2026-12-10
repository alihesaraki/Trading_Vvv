/*
 * Loads browser source fragments into an isolated node:vm context for unit tests.
 *
 * Why this exists: src/** are classic-script fragments that share ONE global scope and are
 * concatenated by scripts/build.mjs in the order declared in scripts/manifest.mjs. They are not
 * ES modules, so they cannot be `import`ed. This helper reproduces the production execution model
 * (same files, same order, same strictness) without a browser, a bundler or a build step.
 *
 * Guard rails that keep tests honest:
 *  - every requested file must be listed in the manifest bundle (a test cannot load code that
 *    production would never run);
 *  - files are always executed in manifest order, whatever order the test lists them in;
 *  - the drawings bundle runs in strict mode, exactly like its production IIFE.
 */
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { errorTypes, httpCode } from '../../src/core/error-definitions.js';
import { handleFailure, startTrace } from '../../src/core/error-handler.js';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { bundles } from './legacy-test-layout.mjs';
import { esmGraphToFragment, esmToFragment } from '../../scripts/esm.mjs';

const repositoryRoot = new URL('../../', import.meta.url);
const srcDir = new URL('src/', repositoryRoot);
const fixtureModules = readdirSync(srcDir, { recursive: true }).filter(f => f.endsWith('.js')).map(f => fileURLToPath(new URL(f, srcDir)));
const STRICT_BUNDLES = new Set(['drawings']);

/*
 * Opt-in recording of which source files each test file loads (set TEST_LOAD_LOG to a file path). Used only by
 * tests/integration/test-load-map.test.mjs to prove that tests/test-registry.json lists every dependency a test
 * really has, so targeted selection can never miss a test that would be affected by a change.
 */
const loadLogPath = process.env.TEST_LOAD_LOG;
const recordLoad = (sourcePath) => {
  if (loadLogPath) appendFileSync(loadLogPath, JSON.stringify({ testFile: process.argv[1], sourcePath }) + '\n');
};

function sortInManifestOrder(bundleName, files) {
  const manifestFiles = bundles[bundleName]?.files;
  if (!manifestFiles) throw new Error(`Unknown bundle "${bundleName}". Known: ${Object.keys(bundles).join(', ')}`);
  // Auto-prefix relative paths with the bundle's feature folder for indicators/drawings
  const prefix = (bundleName === 'indicators' || bundleName === 'drawings') ? `${bundleName}/` : '';
  const resolvedFiles = files.map((file) => file.includes('/') && !file.startsWith(bundleName + '/') ? prefix + file : file);
  for (const file of resolvedFiles) {
    if (!manifestFiles.includes(file)) {
      throw new Error(`"${file}" is not listed in the "${bundleName}" bundle of scripts/manifest.mjs.`);
    }
  }
  return [...new Set(resolvedFiles)].sort((a, b) => manifestFiles.indexOf(a) - manifestFiles.indexOf(b));
}

/**
 * @param {object}   options
 * @param {'app'|'indicators'|'drawings'} options.bundle  Manifest bundle the files belong to.
 * @param {string[]} options.files    Paths relative to the bundle directory (as written in the manifest).
 * @param {object}   [options.globals] Host-provided globals (stubs for DOM, storage, chart, ...).
 * @param {string[]} [options.expose]  Top-level `const`/`let`/`class` names to read back. `var` and
 *                                     function declarations are already properties of `context`.
 * @returns {{ context: object, exposed: object }}
 */
export function loadFragments({ bundle, files, globals = {}, expose = [] }) {
  const context = vm.createContext({ errorTypes, httpCode, handleFailure, startTrace, ...globals });
  // Older fixtures supply individual market fields. Modules now access those via state.
  context.state ??= context;
  context.features ??= { indicators: context.IND, replay: context.Replay };
  const { dir } = bundles[bundle] ?? {};
  const strictPrefix = STRICT_BUNDLES.has(bundle) ? '"use strict";' : '';

  const ordered = sortInManifestOrder(bundle, files);
  if (bundle === 'drawings' && ordered.length === 1 && /\/(host|wall-time)\.js$/.test(ordered[0])) {
    const name = dir + ordered[0]; recordLoad(name);
    new vm.Script(esmToFragment(fileURLToPath(new URL(name, repositoryRoot)), fixtureModules), {filename:name}).runInContext(context);
    return {context, exposed:context};
  }
  if (bundle === 'drawings') {
    /* drawings is a real module graph: bundle the requested files together so they share one copy of every module. */
    for (const file of ordered) recordLoad(dir + file);
    const abs = ordered.map((f) => fileURLToPath(new URL(dir + f, repositoryRoot)));
    new vm.Script(strictPrefix + esmGraphToFragment(abs, fileURLToPath(new URL(dir, repositoryRoot))), { filename: 'drawings/graph.js' }).runInContext(context);
    const exposedGraph = expose.length ? vm.runInContext(`({ ${expose.join(', ')} })`, context) : {};
    return { context, exposed: exposedGraph };
  }
  for (const file of ordered) {
    recordLoad(dir + file);
    const url = new URL(dir + file, repositoryRoot);
    const source = bundles[bundle].esm?.includes(file) ? esmToFragment(fileURLToPath(url), fixtureModules) : readFileSync(url, 'utf8');
    new vm.Script(strictPrefix + source, { filename: `${bundle}/${file}` }).runInContext(context);
  }

  const exposed = expose.length ? vm.runInContext(`({ ${expose.join(', ')} })`, context) : {};
  return { context, exposed };
}

/**
 * Objects created inside a vm context have that realm's prototypes, so assert.deepStrictEqual
 * rejects them even when they look identical. Convert results to host-realm values first.
 */
export const toHostValue = (value) => structuredClone(value);

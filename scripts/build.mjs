import { readdir, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { bundles } from './manifest.mjs';

const root = new URL('../', import.meta.url);
await mkdir(new URL('dist/', root), { recursive: true });
await build({
    absWorkingDir: fileURLToPath(root),
    entryPoints: [bundles.app.entry], outfile: bundles.app.out,
    bundle: true, format: 'iife', banner: { js: '"use strict";' },
});
const { dir, files, out } = bundles.styles;
// Discover omissions, but never sort build inputs: the manifest owns cascade order.
const cssFiles = (await readdir(new URL(dir, root), { recursive: true })).filter(f => f.endsWith('.css')).map(f => f.replaceAll('\\', '/'));
const missing = cssFiles.filter(f => !files.includes(f));
if (missing.length || new Set(files).size !== files.length) {
    throw new Error(`Styles manifest must list each stylesheet exactly once. Unlisted: ${missing.join(', ')}`);
}
const styles = await Promise.all(files.map(file => readFile(new URL(dir + file, root), 'utf8')));
await writeFile(new URL(out, root), styles.join(''));
await import('./build-min.mjs');

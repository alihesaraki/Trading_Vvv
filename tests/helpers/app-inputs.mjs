import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { bundles } from '../../scripts/manifest.mjs';

// Use the build resolver: transitive imports (including re-exports) count too.
export async function appInputs() {
  const { metafile } = await build({ absWorkingDir: fileURLToPath(new URL('../../', import.meta.url)),
    entryPoints: [bundles.app.entry], bundle: true, format: 'iife', write: false, metafile: true });
  return metafile.inputs;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { bundles } from '../../scripts/manifest.mjs';
import { appInputs } from '../helpers/app-inputs.mjs';

const root = new URL('../../', import.meta.url);
function sources(dir, ext) {
  return readdirSync(new URL(dir, root), { recursive: true })
    .filter(file => file.endsWith(ext)).map(file => file.replaceAll('\\', '/')).sort();
}

test('every source module is reachable from the production entry point', async () => {
  const inputs = Object.keys(await appInputs()).filter(file => file.startsWith('src/') && file.endsWith('.js'));
  assert.deepEqual(inputs.sort(), sources('src/', '.js').map(file => 'src/' + file));
});

test('the CSS manifest includes each existing stylesheet exactly once', () => {
  assert.deepEqual([...bundles.styles.files].sort(), sources(bundles.styles.dir, '.css'));
});

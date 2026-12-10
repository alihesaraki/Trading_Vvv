import { readdir, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';

/* A sorted mtime/size signature detects additions, removals and edits without requiring a git checkout. */
async function snapshot(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return Promise.all(entries.filter(e => e.isFile()).map(async e => {
    const path = `${e.parentPath}/${e.name}`;
    const s = await stat(path);
    return `${path}:${s.mtimeMs}:${s.size}`;
  }));
}
let previous;
/* Rebuild only after the watched source/manifest set changes; the browser preview serves the generated dist bundles. */
for (;;) {
  try {
    const current = (await Promise.all(['src', 'scripts'].map(snapshot))).flat().sort().join('\n');
    if (current !== previous) {
      previous = current;
      const child = spawn(process.execPath, ['scripts/build.mjs'], { stdio: 'inherit' });
      const code = await new Promise((resolve, reject) => child.once('error', reject).once('close', resolve));
      console.log(code === 0 ? 'dist ready — open index.html with Live Server.' : 'Build failed; fix and save to try again.');
    }
  } catch (error) { console.error(error.message); }
  await setTimeout(800);
}

// Run after the build; generated bundles are not tracked in Git.
import { statSync } from 'node:fs';
for (const file of ['app.js', 'style.css', 'min/app.js', 'min/style.css']) {
    const stat = statSync(new URL(`../dist/${file}`, import.meta.url));
    if (!stat.isFile() || !stat.size) throw new Error(`Invalid build output: dist/${file}`);
}
console.log('Build outputs verified');

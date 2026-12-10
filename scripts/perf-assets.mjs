import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
const root = new URL('../',import.meta.url), file = new URL('docs/perf-baseline.json',root);
const current = {};
for (const name of ['app.js','style.css']) {
    const data = await readFile(new URL(`dist/min/${name}`,root));
    current[name] = {bytes:data.length, gzipBytes:gzipSync(data,{level:9}).length};
}
if (process.argv.includes('--record')) await writeFile(file, JSON.stringify(current,null,2)+'\n');
const baseline = JSON.parse(await readFile(file));
for (const [name,m] of Object.entries(current)) console.log(name, m, 'gzip delta (bytes):',m.gzipBytes-baseline[name].gzipBytes);

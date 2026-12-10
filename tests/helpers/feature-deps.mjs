/*
 * Feature dependency scanner. The app is classic scripts in one global scope, so a "dependency" is a file reading a
 * top-level name (function/const/let/var/class) that is declared in a file of ANOTHER src/<feature>/ folder.
 * Static and name-based: it cannot see window['x'] string lookups. Comments are stripped first.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LAYERS = {
  core: 0,
  ui: 1,
  chart: 2,
  data: 3,
  watchlist: 4, alerts: 4, indicators: 4, drawings: 4, replay: 4, multichart: 4,
};

const walk = (dir, out = []) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (p.endsWith('.js')) out.push(p);
  }
  return out;
};

/** Blank the text of '..' and ".." strings and the literal parts of template strings (keeps ${expressions}). */
const stripLiterals = (src) =>
  src
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
    .replace(/`(?:\\.|[^`\\])*`/g, (t) => '`' + [...t.matchAll(/\$\{([^}]*)\}/g)].map((m) => ' ' + m[1] + ' ').join('') + '`');

export function scanFeatureDeps(srcDir) {
  const files = walk(srcDir).map((p) => ({ path: p.slice(srcDir.length).replace(/^[/\\]/, '').replaceAll('\\', '/') }));
  for (const f of files) f.source = readFileSync(join(srcDir, f.path), 'utf8');
  const feature = (p) => p.split('/')[0];
  const owner = new Map();
  for (const f of files) {
    for (const m of f.source.matchAll(/^(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) {
      if (m[1].length > 3) owner.set(m[1], feature(f.path));
    }
  }
  const edges = new Set();
  for (const f of files) {
    const own = feature(f.path);
    const code = stripLiterals(f.source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*/g, '$1'))
      // `typeof x === 'function' && x()` is a soft, optional use: it is how a feature already tolerates a missing neighbour
      .replace(/typeof\s+[A-Za-z_$][\w$]*\s*[!=]==?\s*(?:'function'|"function"|'undefined'|"undefined")/g, '');
    // Names this file declares itself anywhere (locals, parameters, destructuring) shadow the global: skip them.
    const shadow = new Set();
    for (const m of code.matchAll(/\b(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/g)) shadow.add(m[1]);
    for (const m of code.matchAll(/\(([^()]*)\)\s*(?:=>|\{)|\b([A-Za-z_$][\w$]*)\s*=>/g)) {
      for (const n of (m[1] ?? m[2]).match(/[A-Za-z_$][\w$]*/g) ?? []) shadow.add(n);
    }
    for (const m of code.matchAll(/(?:const|let|var)\s*[{[]([^}\]]*)[}\]]/g)) {
      for (const n of m[1].match(/[A-Za-z_$][\w$]*/g) ?? []) shadow.add(n);
    }
    for (const m of code.matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)) {
      const to = owner.get(m[0]);
      if (!to || to === own || shadow.has(m[0])) continue;
      if (/^\s*:(?!:)/.test(code.slice(m.index + m[0].length)) && /[{,]\s*$/.test(code.slice(0, m.index))) continue; // object key
      edges.add(`${f.path} -> ${to}`);
    }
  }
  return [...edges].sort();
}

/** An edge is allowed when it points to a strictly lower layer. Same-layer and upward edges are violations. */
export const isAllowed = (edge) => {
  const [from, to] = edge.split(' -> ');
  return LAYERS[from.split('/')[0]] > LAYERS[to];
};

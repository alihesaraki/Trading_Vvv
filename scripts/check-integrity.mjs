/* Verifies security metadata: index.html CSP hashes match its inline scripts; LIB_INTEGRITY in assets/js/loader.js matches the vendored library. */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const b64 = (alg, d) => `${alg}-${createHash(alg).update(d).digest('base64')}`;
export async function check(root = new URL('../', import.meta.url)) {
    const html = await readFile(new URL('index.html', root), 'utf8');
    const errors = [];
    /* Compare both directions: every inline script needs a hash, and stale hashes must not remain allowed by the policy. */
    const csp = (/Content-Security-Policy" content="([^"]*)"/.exec(html) || [])[1] || '';
    const allowed = new Set([...csp.matchAll(/'(sha256-[^']+)'/g)].map((m) => m[1]));
    const used = new Set();
    for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
        const h = b64('sha256', m[1]);
        used.add(h);
        if (!allowed.has(h)) errors.push(`inline script hash missing in CSP: ${h}`);
    }
    for (const h of allowed) if (!used.has(h)) errors.push(`stale CSP hash (no matching inline script): ${h}`);
    const loader = await readFile(new URL('assets/js/loader.js', root), 'utf8');
    const li = (/LIB_INTEGRITY = '([^']+)'/.exec(loader) || [])[1];
    const lib = await readFile(new URL('assets/vendor/lightweight-charts.standalone.production.js', root));
    if (!li) errors.push('LIB_INTEGRITY not found');
    else if (li !== b64('sha384', lib)) errors.push(`LIB_INTEGRITY mismatch: expected ${b64('sha384', lib)}`);
    return errors;
}
if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
    const e = await check();
    if (e.length) {
        console.error(e.join('\n'));
        process.exit(1);
    }
    console.log('integrity OK');
}

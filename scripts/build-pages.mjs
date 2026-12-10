/* Builds the static GitHub Pages site into _pages/.
 *
 * The normal deployment is a Node server that validates a Supabase session before it hands out dist/min/app.js (scripts/serve.mjs).
 * GitHub Pages can only serve public files, so this build produces a separate, deliberately ungated copy of the app:
 *   - index.html is derived from the source index.html with the sign-in gate removed (source index.html is never modified);
 *   - assets/js/static-session.js replaces supabase-auth.js and starts the app;
 *   - server-only files (scripts/, config/, .env, auth service, session store) are never copied.
 * Usage: npm run build:pages   (runs build:min first). */
import { chmod, cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUTPUT_DIRECTORY = '_pages';

/* Everything the browser may request. Files are listed explicitly so nothing server-side can leak into a public site. */
const PUBLISHED_PATHS = [
    'dist/min/app.js',
    'dist/min/app.js.map',
    'dist/min/style.css',
    'dist/min/style.css.map',
    'assets/images',
    'assets/vendor/lightweight-charts.standalone.production.js',
    'assets/js/alert-database.js',
    'assets/js/early-fetch.js',
    'assets/js/loader.js',
    'assets/js/pane-bootstrap.js',
    'assets/js/static-session.js',
];

/* Replaces `pattern` in `html` and fails unless it matched exactly once, so a changed source index.html breaks the build
   loudly instead of silently publishing a page that still contains (or lost) part of the sign-in gate. */
function replaceExactlyOnce(html, pattern, replacement, label) {
    const occurrences = html.match(new RegExp(pattern.source, 'g'))?.length ?? 0;
    if (occurrences !== 1) throw new Error(`index.html changed: expected exactly one ${label}, found ${occurrences}. Update scripts/build-pages.mjs.`);
    return html.replace(pattern, () => replacement);
}

/** Derives the public Pages index.html from the source index.html (no sign-in gate, static session shim instead). */
export function transformIndexHtml(sourceHtml) {
    let html = sourceHtml;
    html = replaceExactlyOnce(html, /<div id="authStatus"[^>]*>[^<]*<\/div>\n?/, '', 'session-status element (#authStatus)');
    html = replaceExactlyOnce(html, /<div id="authGate"[\s\S]*?<\/form>\s*<\/div>\n?/, '', 'sign-in gate (#authGate)');
    html = replaceExactlyOnce(html, /\/\* Supabase sign-in gate:[\s\S]*?#authMessage\{[^}]*\}\n/, '', 'sign-in gate styles');
    html = replaceExactlyOnce(html, /<script src="assets\/js\/supabase-auth\.js"><\/script>/,'<script src="assets/js/static-session.js"></script>', 'supabase-auth.js script tag');
    /* The source CSS keeps the workspace hidden until body.authenticated is set; with no gate it is set from the start. */
    html = replaceExactlyOnce(html, /<body>/, '<body class="authenticated">', '<body> tag');
    /* "Log out" is rendered by the settings panel; without a server session it would be a dead control. */
    html = replaceExactlyOnce(html, /<\/style>/, '#authLogout{display:none}\n</style>', '</style> tag');
    html = replaceExactlyOnce(html, /<!-- Protected scripts are fetched only after server-side session validation\. -->/, '<!-- Static GitHub Pages build (scripts/build-pages.mjs): public site, no sign-in gate. -->', 'protected-scripts comment');
    return html;
}

/* Every local file the published page or the loader asks for must exist in the output; a 404 on Pages only shows up at runtime. */
async function assertReferencesExist(outputRoot, indexHtml, loaderSource) {
    const references = new Set();
    for (const [, value] of indexHtml.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
        if (!/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(value)) references.add(value.split(/[?#]/)[0]);
    }
    for (const [, value] of loaderSource.matchAll(/'((?:assets|dist)\/[^']+)'/g)) references.add(value);
    const missing = [];
    for (const reference of references) {
        if (!(await stat(join(outputRoot, reference)).catch(() => null))) missing.push(reference);
    }
    if (missing.length) throw new Error(`Published page references files that are not in the output: ${missing.join(', ')}`);
}

/** Writes the static site to `<outputDirectory>` under `projectRoot` (replacing any previous output) and returns its path. */
export async function buildPages({ projectRoot = PROJECT_ROOT, outputDirectory = OUTPUT_DIRECTORY } = {}) {
    const stage = await mkdtemp(join(projectRoot, '.pages-stage-'));
    try {
        for (const path of PUBLISHED_PATHS) {
            const source = join(projectRoot, path);
            if (!(await stat(source).catch(() => null))) throw new Error(`Missing ${path}. Run "npm run build:pages" (it builds dist/min first).`);
            const destination = join(stage, path);
            await mkdir(dirname(destination), { recursive: true });
            await cp(source, destination, { recursive: true });
        }
        const indexHtml = transformIndexHtml(await readFile(join(projectRoot, 'index.html'), 'utf8'));
        await writeFile(join(stage, 'index.html'), indexHtml);
        /* Tells GitHub Pages to serve the files as they are instead of running them through Jekyll. */
        await writeFile(join(stage, '.nojekyll'), '');
        await assertReferencesExist(stage, indexHtml, await readFile(join(stage, 'assets/js/loader.js'), 'utf8'));

        /* mkdtemp creates the directory owner-only (0700); a web root must be readable by whoever serves or unpacks it. */
        await chmod(stage, 0o755);
        const output = join(projectRoot, outputDirectory);
        await rm(output, { recursive: true, force: true });
        await rename(stage, output);
        return output;
    } catch (error) {
        await rm(stage, { recursive: true, force: true });
        throw error;
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const output = await buildPages();
        console.log(`Static site written to ${output}. It is public: it has no sign-in gate (see docs/GITHUB_PAGES.md).`);
    } catch (error) {
        console.error(`build:pages failed: ${error.message}`);
        process.exitCode = 1;
    }
}

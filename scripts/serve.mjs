/* Local static server for the built site: serves the project folder with no caching and opens the browser.
   Usage: node scripts/serve.mjs [port]. Only files inside the project folder are served. */
import { createServer } from 'node:http';
import { readFile, stat, realpath } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { authService } from './auth-service.mjs';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
const compress=promisify(gzip);
// Only the small allowlisted text bundles enter this cache. Share in-flight gzip work.
const encodedFiles = new Map();
function encoded(file, tag) {
    const hit = encodedFiles.get(file);
    if (hit?.tag === tag) return hit.body;
    const body = readFile(file).then(compress);
    encodedFiles.set(file, {tag, body});
    body.catch(() => { if (encodedFiles.get(file)?.body === body) encodedFiles.delete(file); });
    return body;
}
if(!process.env.SUPABASE_URL || !process.env.SUPABASE_PUBLISHABLE_KEY) throw new Error('Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY before starting the server.');
const provider = new URL(process.env.SUPABASE_URL);
if (provider.protocol !== 'https:' || provider.href !== provider.origin + '/') throw Error('Expected an HTTPS Supabase origin');
if (process.env.PUBLIC_ORIGIN && !process.env.TRADING_SESSION_KEY) throw Error('Set TRADING_SESSION_KEY using a separate secret store');
import { spawn } from 'node:child_process';

const ROOT = await realpath(fileURLToPath(new URL('..', import.meta.url)));
const FIRST_PORT = Number(process.argv[2]) || 8080;
const MAX_PORT_ATTEMPTS = 20;
const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml',
    '.webp': 'image/webp', '.map': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
};

async function resolveFile(urlPath) {
    const relative = normalize(decodeURIComponent(urlPath.split('?')[0])).replace(/^([/\\])+/, '');
    const full = resolve(join(ROOT, relative || 'index.html'));
    if (full !== ROOT && !full.startsWith(ROOT + sep)) return null; /* blocks ../ traversal */
    const info = await stat(full).catch(() => null);
    if (!info) return null;
    const candidate = info.isDirectory() ? join(full, 'index.html') : full;
    const target = await realpath(candidate).catch(() => null);
    if (target !== candidate || !(await stat(target).catch(() => null))?.isFile()) return null;
    return target;
}

const page = await readFile(join(ROOT,'index.html'),'utf8');
const policy = page.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/i)?.[1];
if (!policy) throw new Error('Missing document CSP');
let auth;
const publicFiles = new Set(['index.html','assets/js/supabase-auth.js','assets/js/pane-bootstrap.js','assets/js/early-fetch.js','dist/min/style.css']);
const server = createServer(async (request, response) => {
    response.setHeader('Content-Security-Policy', policy + "; frame-ancestors 'self'");
    response.setHeader('X-Frame-Options','SAMEORIGIN');
    response.setHeader('X-Content-Type-Options','nosniff');
    response.setHeader('Referrer-Policy','no-referrer');
    response.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
    response.setHeader('Cache-Control','no-store');
    if (process.env.PUBLIC_ORIGIN) response.setHeader('Strict-Transport-Security','max-age=31536000');
    try {
        const path = new URL(request.url,'http://localhost').pathname;
        if(path.startsWith('/auth/')) return await auth.handle(request,response,path);
        if(!['GET','HEAD'].includes(request.method)) return response.writeHead(405,{Allow:'GET, HEAD'}).end();
        const file = await resolveFile(request.url || '/');
        const rel = file?.slice(ROOT.length+1).split(sep).join('/');
        if (file && !publicFiles.has(rel) && !rel.startsWith('assets/images/')) {
            if (!['dist/min/app.js','assets/js/loader.js','assets/js/alert-database.js','assets/vendor/lightweight-charts.standalone.production.js'].includes(rel)) return response.writeHead(404).end();
            if (!await auth.authorized(request)) return response.writeHead(401,{'Cache-Control':'no-store'}).end();
        }
        if (!file) { response.writeHead(404, {'Cache-Control':'no-store'}).end('Not found'); return; }
        const info=await stat(file), tag=`W/"${info.size}-${info.mtimeMs}"`;
        const shared=publicFiles.has(rel)||rel.startsWith('assets/images/');
        const headers={'Content-Type':MIME_TYPES[extname(file)]||'application/octet-stream','Cache-Control':/^assets\/images\/coin-logos-[a-f0-9]{12}\.webp$/.test(rel)?'public, max-age=31536000, immutable':`${shared?'public':'private'}, no-cache`, ETag:tag,Vary:'Accept-Encoding'};
        if(request.headers['if-none-match']===tag)return response.writeHead(304,headers).end();
        const zipped=info.size>1024 && !rel.startsWith('assets/images/') && /^(text\/|application\/json)/.test(headers['Content-Type']) && /(?:^|,)\s*gzip\s*(?:,|$)/i.test(request.headers['accept-encoding']||'');
        if(zipped) headers['Content-Encoding']='gzip';
        if(request.method==='HEAD') return response.writeHead(200,headers).end();
        const body=zipped ? await encoded(file,tag) : await readFile(file);
        response.writeHead(200,headers);response.end(body);
    } catch (error) {
        console.error(error);
        const status = error instanceof URIError ? 400 : error.status || (error.errcode === 5 ? 503 : 500);
        response.writeHead(status).end();
    }
});

function openBrowser(url) {
    const [command, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
        : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

function listen(port, attemptsLeft) {
    const onError = error => {
        server.removeListener('listening', onListening);
        if (error.code === 'EADDRINUSE' && attemptsLeft > 0) listen(port + 1, attemptsLeft - 1);
        else { console.error(error.message); process.exit(1); }
    };
    const onListening = () => {
        server.removeListener('error', onError);
        const url = process.env.PUBLIC_ORIGIN || `http://localhost:${port}`;
        if(process.env.PUBLIC_ORIGIN && !url.startsWith('https://')) throw new Error('PUBLIC_ORIGIN must use HTTPS');
        const scope=createHash('sha256').update(JSON.stringify([new URL(url).origin,process.env.SUPABASE_URL])).digest('hex');
        const storeRoot=resolve(process.env.TRADING_SESSION_DIR || join(homedir(),'.trading-chart','sessions'));
        if(storeRoot===ROOT || storeRoot.startsWith(ROOT+sep)) throw new Error('TRADING_SESSION_DIR must be outside the web root');
        const sessionDir=join(storeRoot,scope);
        const keyDir=join(homedir(),'.trading-chart-keys',scope);
        if (keyDir === storeRoot || keyDir.startsWith(storeRoot+sep) || keyDir === ROOT || keyDir.startsWith(ROOT+sep)) throw Error('Session keys must be outside the session and project roots');
        auth = authService({sessionDir,keyDir,origin:new URL(url).origin,trustProxy:process.env.TRUST_LOCAL_PROXY==='1',url:process.env.SUPABASE_URL.replace(/\/$/,''),key:process.env.SUPABASE_PUBLISHABLE_KEY});
        console.log(`Site is running at ${url}  (close this window to stop)`);
        if(!process.env.PUBLIC_ORIGIN) openBrowser(url);
    };
    server.once('error',onError);
    server.listen(port,'127.0.0.1',onListening);
}
listen(FIRST_PORT, MAX_PORT_ATTEMPTS);

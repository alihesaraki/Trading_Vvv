/*
 * Unit tests — app/core/http.js
 *
 * Module under test: shared JSON GET layer (`http`, `HttpError`, `getJ`).
 * Expected behaviour: non-OK responses reject with HttpError (status kept); 429/418 start a shared cool-down that honours
 * Retry-After and blocks further calls without touching the network; 5xx/network errors are retried with backoff when
 * `retries` is set, 4xx are not; an aborted signal is never retried.
 * Dependencies: none. Mocks: fetch.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';
import { createAppGlobals } from '../../tests/helpers/browser-stubs.mjs';

function load(fetchImpl, extraGlobals = {}) {
  const app = createAppGlobals();
  const { exposed } = loadFragments({
    bundle: 'app',
    files: ['core/http.js'],
    globals: { ...app.globals, fetch: fetchImpl, AbortController, DOMException, URL, setTimeout, clearTimeout, ...extraGlobals },
    expose: ['http', 'HttpError', 'getJ'],
  });
  return exposed;
}
const res = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
  headers: { get: k => headers[k] ?? null },
});

test('returns parsed JSON on success', async () => {
  const { http } = load(async () => res(200, [1, 2]));
  assert.deepEqual(await http.getJSON('u'), [1, 2]);
});

test('two tabs share the weight bucket and a 418 survives reload without Retry-After', async () => {
  const values=new Map(), shared={localStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)},navigator:{locks:{request:(_key,fn)=>Promise.resolve(fn())}},Date:class extends Date{static now(){return 10000;}}};
  const url='https://fapi.binance.com/fapi/v1/ticker/24hr';
  const a=load(async()=>res(200,[]),shared), b=load(async()=>res(418,{}),shared);
  await a.http.getJSON(url);
  await assert.rejects(b.http.getJSON(url),e=>e.status===418);
  assert.equal(JSON.parse(values.get('binance.market.budget.v1')).tokens,520);
  assert.equal(a.http.cooldownLeft(url),3*24*3600000);
  assert.equal(load(async()=>res(200,[]),shared).http.cooldownLeft(url),3*24*3600000);
});

test('non-OK status rejects with HttpError', async () => {
  const { http } = load(async () => res(500, {}));
  await assert.rejects(http.getJSON('u'), e => e.name === 'HttpError' && e.status === 500);
});

test('429 queues the next call until Retry-After expires', async () => {
  let now = 0;
  const calls = [];
  const { http } = load(async () => {
    calls.push(now);
    return calls.length === 1 ? res(429, {}, { 'Retry-After': '30' }) : res(200, 'ok');
  }, { Date: class extends Date { static now() { return now; } }, setTimeout: (fn, ms) => { now += ms; queueMicrotask(fn); } });
  await assert.rejects(http.getJSON('u'), e => e.status === 429);
  assert.equal(http.cooldownLeft(), 30000);
  assert.equal(await http.getJSON('u'), 'ok');
  assert.deepEqual(calls, [0, 30000]);
});

test('a long exchange cooldown is not shortened to five minutes', async () => {
  const { http } = load(async () => res(418, {}, { 'Retry-After': '3600' }));
  await assert.rejects(http.getJSON('u'), e => e.retryAfterMs === 3600000);
  assert.ok(http.cooldownLeft('u') > 3590000);
});

test('client errors preserve the permanent exchange error code', async () => {
  const { http } = load(async () => res(400, { code: -1121 }));
  await assert.rejects(http.getJSON('u'), e => e.status === 400 && e.exchangeCode === -1121);
});

test('5xx is retried, 4xx is not', async () => {
  let n = 0;
  const a = load(async () => (++n < 3 ? res(503, {}) : res(200, 'ok')));
  assert.equal(await a.http.getJSON('u', { retries: 3, backoff: 1 }), 'ok');
  assert.equal(n, 3);
  let m = 0;
  const b = load(async () => { m++; return res(400, {}); });
  await assert.rejects(b.http.getJSON('u', { retries: 3, backoff: 1 }));
  assert.equal(m, 1);
});

test('an aborted signal is not retried', async () => {
  let n = 0;
  const ctl = new AbortController();
  ctl.abort();
  const { http } = load(async () => { n++; throw new Error('aborted'); });
  await assert.rejects(http.getJSON('u', { signal: ctl.signal, retries: 3, backoff: 1 }), { name: 'AbortError' });
  assert.equal(n, 0, 'pre-aborted requests never reach fetch');
});

test('parseRetryAfter understands seconds, dates and junk', () => {
  const { http } = load(async () => res(200, 0));
  assert.equal(http.parseRetryAfter('5'), 5000);
  assert.equal(http.parseRetryAfter(null), 0);
  assert.equal(http.parseRetryAfter('nonsense'), 0);
});

test('cool-down is per host: a CoinGecko 429 does not block Binance', async () => {
  const { http } = load(async url => /coingecko/.test(url) ? res(429, {}, { 'Retry-After': '30' }) : res(200, { ok: 1 }));
  await assert.rejects(http.getJSON('https://api.coingecko.com/x'), e => e.status === 429);
  await assert.rejects(http.getJSON('https://api.coingecko.com/y'), e => e.status === 429);
  assert.ok(http.cooldownLeft('https://api.coingecko.com/z') > 25000);
  assert.equal(http.cooldownLeft('https://fapi.binance.com/z'), 0);
  assert.deepEqual({ ...(await http.getJSON('https://fapi.binance.com/z')) }, { ok: 1 });
});

test('own timeout is reported as kind "timeout", not as a silent AbortError', async () => {
  const { http, HttpError } = load((url, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' })))));
  await assert.rejects(http.getJSON('u', { timeout: 5 }), e => e instanceof HttpError && e.kind === 'timeout');
});

test('caller abort stays an AbortError and describeError ignores it', async () => {
  const ctl = new AbortController();
  const app = createAppGlobals();
  const { exposed } = loadFragments({ bundle: 'app', files: ['core/http.js'],
    globals: { ...app.globals, fetch: (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' })))), AbortController, DOMException, setTimeout, clearTimeout },
    expose: ['http', 'describeError'] });
  const p = exposed.http.getJSON('u', { signal: ctl.signal, timeout: 1000 });
  ctl.abort();
  await assert.rejects(p, e => e.name === 'AbortError' && exposed.describeError(e) === null);
});

test('describeError names the cause for each failure kind', async () => {
  const app = createAppGlobals();
  const mk = f => loadFragments({ bundle: 'app', files: ['core/http.js'], globals: { ...app.globals, fetch: f, AbortController, setTimeout, clearTimeout }, expose: ['http', 'describeError'] }).exposed;
  const grab = async (f, url = 'u') => { const x = mk(f); try { await x.http.getJSON(url); } catch (e) { return x.describeError(e, 'candles'); } };
  assert.equal((await grab(async () => res(503, {}))).kind, 'server');
  assert.equal((await grab(async () => res(400, {}))).kind, 'client');
  const rl = await grab(async () => res(429, {}));
  assert.ok(rl.kind === 'rate-limit' && rl.slow && /rate limited/i.test(rl.text));
  assert.equal((await grab(async () => { throw new TypeError('Failed to fetch'); })).kind, 'network');
  assert.equal((await grab(async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); }, headers: { get: () => null } }))).kind, 'parse');
});

/* ---------- Early download started by assets/js/early-fetch.js before the app was running ---------- */
const EARLY_URL = 'https://fapi.binance.com/fapi/v1/ticker/24hr';
const earlySlot = (request, age = 0) => ({ [EARLY_URL]: { startedAt: Date.now() - age, request } });

test('an early reply is handed out once; the next call downloads fresh data', async () => {
  let downloads = 0;
  const { http } = load(async () => { downloads++; return res(200, ['fresh']); }, { __earlyFetch: earlySlot(Promise.resolve(['early'])) });
  assert.deepEqual(await http.getJSON(EARLY_URL), ['early']);
  assert.equal(downloads, 0, 'the early reply replaces the first download');
  assert.deepEqual(await http.getJSON(EARLY_URL), ['fresh']);
  assert.equal(downloads, 1);
});

test('a failed early request falls back to a normal download', async () => {
  let downloads = 0;
  const { http } = load(async () => { downloads++; return res(200, ['fresh']); }, { __earlyFetch: earlySlot(Promise.reject(new Error('offline'))) });
  assert.deepEqual(await http.getJSON(EARLY_URL), ['fresh']);
  assert.equal(downloads, 1);
});

test('an early reply older than 30 s is ignored', async () => {
  const { http } = load(async () => res(200, ['fresh']), { __earlyFetch: earlySlot(Promise.resolve(['stale']), 31000) });
  assert.deepEqual(await http.getJSON(EARLY_URL), ['fresh']);
});

test('an early request that is still pending when the caller times out falls back to a normal download', async () => {
  const { http } = load(async () => res(200, ['fresh']), { __earlyFetch: earlySlot(new Promise(() => {})) });
  assert.deepEqual(await http.getJSON(EARLY_URL, { timeout: 20 }), ['fresh']);
});

test('an early reply is not used for a different URL', async () => {
  const { http } = load(async () => res(200, ['other']), { __earlyFetch: earlySlot(Promise.resolve(['early'])) });
  assert.deepEqual(await http.getJSON('https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT'), ['other']);
});

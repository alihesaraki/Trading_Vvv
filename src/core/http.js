import { errorTypes, httpCode } from './error-definitions.js';
import { handleFailure, startTrace } from './error-handler.js';
/* ---------- Shared HTTP layer ----------
   One place for every JSON GET: checks `r.ok`, optional timeout, optional retry with exponential backoff, and a per-host
   cool-down when the exchange answers 418/429 (honours Retry-After) so no module hammers a rate-limited API.
   - http.getJSON(url, { signal, timeout, retries, backoff }) -> Promise<any>   rejects with HttpError
   - http.cooldownLeft() -> ms until requests are allowed again (0 = free)
   - describeError(err) -> { kind, slow, text } | null (null = deliberate abort)
   - getJ(url, signal)  shorthand used by the data modules: 15s timeout, 2 retries (5xx/network only)
   ES module (exports HttpError, http, getJ). Depends on: nothing but the browser globals fetch / AbortController / setTimeout. */
/* Failure carrying the HTTP status, a Retry-After hint and a coarse `kind`, so callers choose retry / back-off / message from fields instead of parsing strings. */
class HttpError extends Error {
    constructor(message, status, retryAfterMs, kind) {
        super(message);
        this.name = 'HttpError';
        this.status = status || 0;
        this.retryAfterMs = retryAfterMs || 0;
        /* why it failed: 'rate-limit' | 'server' | 'client' | 'timeout' | 'network' | 'parse' */
        this.kind = kind || (this.status === 418 || this.status === 429 ? 'rate-limit' : this.status >= 500 ? 'server' : this.status ? 'client' : 'network');
    }
}
/* Turn any failure into { kind, slow, text }: `text` names the cause for the user, `slow` = wait longer before retrying.
   Returns null for a deliberate abort (symbol switch) so callers stay silent. */
function describeError(err) {
    if (err && err.name === 'AbortError')
        return null;
    const kind = err instanceof HttpError ? err.kind : 'network';
    const text = errorTypes[err instanceof HttpError ? (err.code || httpCode(kind, err.status)) : 'SYS_HANDLED'][2] + (err instanceof HttpError && err.traceId ? ` [${err.traceId}]` : '');
    return { kind, slow: kind === 'rate-limit', text };
}
const http = (() => {
    /* cool-down per host: a 429 from CoinGecko must not stall Binance requests (and vice versa) */
    const blocked = new Map();
    const pauseKey = 'binance.market.pause.v1';
    function sharedPause() { try { return Number(globalThis.localStorage?.getItem(pauseKey)) || 0; } catch { return 0; } }
    async function pause(host, until) {
        blocked.set(host, Math.max(blocked.get(host) || 0, until));
        if (host !== 'binance.com') return;
        const publish = () => globalThis.localStorage?.setItem(pauseKey, String(Math.max(sharedPause(), until)));
        try { if (globalThis.navigator?.locks) await navigator.locks.request('binance.market.budget.v1', publish); else publish(); } catch { /* blocked storage */ }
    }
    const hostOf = u => { const m = /^https?:\/\/([^/?#]+)/i.exec(String(u)); return m ? m[1].toLowerCase().split(':')[0].split('.').slice(-2).join('.') : ''; }; /* registrable domain: fapi/fstream.binance.com share one limit */
    const sleep = ms => new Promise(res => setTimeout(res, ms));
    const parseRetryAfter = v => {
        if (v == null || v === '')
            return 0;
        const sec = Number(v);
        if (isFinite(sec))
            return Math.max(0, sec) * 1000;
        const at = Date.parse(v);
        return isFinite(at) ? Math.max(0, at - Date.now()) : 0;
    };
    const cooldownLeft = url => {
        const now = Date.now();
        if (url !== undefined)
            return Math.max(0, (blocked.get(hostOf(url)) || 0) - now, hostOf(url) === 'binance.com' ? sharedPause() - now : 0);
        let m = Math.max(0, sharedPause() - now);
        for (const t of blocked.values())
            m = Math.max(m, t - now);
        return Math.max(0, m);
    };
    /* One attempt, no retry. Order: honour the host cool-down -> link the caller's abort signal to OUR controller (so a timeout can be told apart
       from a deliberate abort) -> fetch -> on 418/429 start the per-host cool-down -> parse JSON. All paths clear the timer and listener in `finally`.
    */
    async function once(url, { signal, timeout }) {
        const left = cooldownLeft(url);
        if (left > 0)
            throw new HttpError('rate-limited, retry in ' + Math.ceil(left / 1000) + 's', 429, left);
        const ctl = new AbortController();
        const onAbort = () => ctl.abort();
        if (signal) {
            if (signal.aborted)
                ctl.abort();
            else
                signal.addEventListener('abort', onAbort, { once: true });
        }
        let timedOut = false;
        const timer = timeout ? setTimeout(() => { timedOut = true; ctl.abort(); }, timeout) : 0;
        try {
            let r;
            try {
                r = await fetch(url, { signal: ctl.signal });
            }
            catch (e) {
                /* our own timeout looks like an AbortError; report it as a timeout so it is not mistaken for a deliberate abort */
                if (timedOut && !(signal && signal.aborted))
                    throw new HttpError('timeout after ' + timeout + 'ms', 0, 0, 'timeout');
                if (e?.name === 'AbortError') throw e;
                throw new HttpError('Network request failed', 0, 0, 'network');
            }
            if (!r.ok) {
                const ra = parseRetryAfter(r.headers && r.headers.get && r.headers.get('Retry-After'));
                if (r.status === 418 || r.status === 429) {
                    const wait = ra || (r.status === 418 ? 3 * 24 * 3600000 : 60000);
                    const h = hostOf(url);
                    await pause(h, Date.now() + wait);
                    throw new HttpError('HTTP ' + r.status, r.status, wait);
                }
                const err = new HttpError('HTTP ' + r.status, r.status, ra);
                if (r.status >= 400 && r.status < 500) {
                    try {
                        const body = await r.json();
                        if (Number.isInteger(body?.code)) err.exchangeCode = body.code;
                    } catch (_) { /* non-JSON error pages still carry their HTTP status */ }
                }
                throw err;
            }
            try {
                return await r.json();
            }
            catch (e) {
                if (timedOut && !(signal && signal.aborted))
                    throw new HttpError('timeout after ' + timeout + 'ms', 0, 0, 'timeout');
                if (e && e.name === 'AbortError')
                    throw e;
                throw new HttpError('invalid JSON', r.status, 0, 'parse');
            }
        }
        finally {
            clearTimeout(timer);
            signal && signal.removeEventListener('abort', onAbort);
        }
    }
    /* Client-side pacing for Binance's request-weight limit (2400 per minute per IP). The bucket refills at 30 weight/s (1800/min) and
       holds one burst of 600, so a cold start of ~500 one-weight daily-open requests plus the 24h list goes out at once, while the worst
       case in any minute (burst + refill = 2400) never exceeds the limit. */
    const WEIGHT_BURST = 600, WEIGHT_PER_MS = 0.03;
    const budgets = new Map();
    async function reserve(url, host, signal) {
        if (host !== 'binance.com') return;
        const u = new URL(url), limit = Number(u.searchParams.get('limit') || 500);
        const weight = u.pathname.endsWith('/klines') ? (limit < 100 ? 1 : limit < 500 ? 2 : limit <= 1000 ? 5 : 10) : /\/ticker\//.test(u.pathname) && !u.searchParams.has('symbol') ? 40 : 5;
        const key = 'binance.market.budget.v1';
        function debit(shared) {
            const now = Date.now(), until = Math.max(sharedPause(), blocked.get(host) || 0);
            if (until > now) return Math.min(1000, until - now);
            if (until && limit === 1 && now < until + 500) return until + 500 - now;
            let b = budgets.get(host);
            if (shared) b = JSON.parse(localStorage.getItem(key) || 'null') || b;
            b ||= {time:now, tokens:WEIGHT_BURST};
            if (until && until > (b.recovered || 0)) { b.recovered = until; b.time = until; b.tokens = 0; }
            b.tokens = Math.min(WEIGHT_BURST, b.tokens + Math.max(0, now - b.time) * WEIGHT_PER_MS); b.time = now;
            const wait = Math.max(0, Math.ceil((weight - b.tokens) / WEIGHT_PER_MS));
            if (!wait) b.tokens -= weight;
            if (shared) localStorage.setItem(key, JSON.stringify(b));
            budgets.set(host,b); return wait;
        }
        while (!signal?.aborted) {
            let wait;
            try { wait = globalThis.navigator?.locks ? await navigator.locks.request(key, () => debit(true)) : debit(false); }
            catch { wait = debit(false); }
            if (!wait) return;
            await sleep(wait);
        }
    }
    /* Parallel requests per host. HTTP/2 multiplexes them on one connection. Callers that fan out (daily opens) must stay below this
       number so a chart-history or alert request never waits in the queue behind them. */
    const MAX_PARALLEL_REQUESTS = 64;
    const lanes = new Map();
    /* Per-host gate. A request passes four checks in order: free slot (MAX_PARALLEL_REQUESTS) -> weight budget (reserve) -> no active cool-down -> fetch.
       The next waiter is released in `finally`, so an error or abort can never leak a slot and stall the queue.
    */
    async function queued(url, opts) {
        const host = hostOf(url);
        let lane = lanes.get(host);
        if (!lane) lanes.set(host, lane = { active: 0, waiting: [] });
        if (lane.active >= MAX_PARALLEL_REQUESTS) await new Promise(resolve => lane.waiting.push(resolve));
        else lane.active++;
        try {
            while (cooldownLeft(url) > 0 && !opts.signal?.aborted) await sleep(Math.min(1000, cooldownLeft(url)));
            await reserve(url, host, opts.signal);
            if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            return await once(url, opts);
        } finally {
            if (lane.waiting.length) lane.waiting.shift()();
            else if (!--lane.active) lanes.delete(host);
        }
    }
    /* The page may already have started this exact request before the app was running (assets/js/early-fetch.js). The reply is handed out once,
       and only while it is fresh; any problem (failure, timeout, abort, cool-down) returns undefined so the caller downloads normally with its retries.
       The weight is still charged to the budget above, so early requests count against Binance's limit like any other. */
    const EARLY_MAX_AGE_MS = 30000;
    async function takeEarly(url, { signal, timeout = 15000 }) {
        const slots = globalThis.__earlyFetch, slot = slots && slots[url];
        if (!slot)
            return undefined;
        delete slots[url];
        if (signal?.aborted || Date.now() - slot.startedAt > EARLY_MAX_AGE_MS || cooldownLeft(url) > 0)
            return undefined;
        let timer;
        try {
            const rows = await Promise.race([slot.request, new Promise((_, reject) => { timer = setTimeout(reject, timeout, new Error('early request timed out')); })]);
            await reserve(url, hostOf(url), signal);
            return rows;
        }
        catch (_) {
            return undefined;
        }
        finally {
            clearTimeout(timer);
        }
    }
    /* Public entry. 1) reuse a request the page already started (takeEarly), 2) otherwise go through the queue with exponential back-off + jitter.
       Never retried: deliberate aborts, and 4xx answers other than rate-limit (the same bad request cannot succeed the second time).
    */
    async function getJSON(url, opts = {}) {
        const { signal, retries = 0, backoff = 500 } = opts;
        const early = await takeEarly(url, opts);
        if (early !== undefined)
            return early;
        let trace;
        for (let attempt = 0;; attempt++) {
            try {
                return await queued(url, opts);
            }
            catch (err) {
                if (signal?.aborted || err?.name === 'AbortError') throw err;
                const code = err instanceof HttpError ? (err.exchangeCode === -1121 ? 'BIZ_DENIED' : httpCode(err.kind, err.status)) : 'SYS_HANDLED';
                const retryable = Boolean(errorTypes[code][3]) && attempt < Math.min(retries, 5);
                trace ??= startTrace();
                const record = handleFailure(err, code, {scope:'http', request: /\/klines(?:\?|$)/.test(url) ? 'klines' : /\/ticker\//.test(url) ? 'ticker' : 'other', trace, attempt:attempt + 1, retrying:retryable});
                if (err instanceof HttpError) Object.assign(err, {code, traceId:record.traceId});
                if (!retryable)
                    throw err;
                await sleep(backoff * 2 ** attempt + Math.random() * backoff);
            }
        }
    }
    return { getJSON, cooldownLeft, parseRetryAfter };
})();
function validKlines(rows) {
    const numeric = v => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v));
    return Array.isArray(rows) && rows.every((r, i) => Array.isArray(r) && r.length >= 7 &&
        r.slice(0, 7).every(numeric) && Number.isSafeInteger(+r[0]) && +r[0] >= 0 && (!i || +r[0] > +rows[i-1][0]) &&
        +r[3] > 0 && +r[3] <= Math.min(+r[1], +r[4]) && +r[2] >= Math.max(+r[1], +r[4]) && +r[5] >= 0 && Number.isSafeInteger(+r[6]) && +r[6] >= +r[0]);
}
const getJ = async (u, sig) => {
    const data = await http.getJSON(u, { signal: sig, timeout: 15000, retries: 2, backoff: 600 });
    if (/\/klines(?:\?|$)/.test(u) && !validKlines(data)) throw new HttpError('Invalid candle history', 200, 0, 'parse');
    return data;
};
export { validKlines };
export { HttpError, http, getJ, describeError };

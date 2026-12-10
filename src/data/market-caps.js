import { KEYS, PANE, store } from '../core/bootstrap.js';
import { state } from '../core/state.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
import { handleFailure } from '../core/error-handler.js';
import { http } from '../core/http.js';
/* ---------- Market caps (CoinGecko) ----------
   Fills s.mc (USD market cap) for coins in the watchlist. Only the top 100 coins by cap, one request (about a third of the former download), cached 24h in localStorage.
   Failure is harmless: coins without s.mc go after the ones that have a cap (then by 24h volume); failed pages are retried in the background. */
const MCAP_KEY = KEYS.mcaps, MCAP_TTL = 24 * 3600e3, MCAP_COIN_COUNT = 100, MCAP_PAGES = 1, MCAP_URL = p => `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${MCAP_COIN_COUNT}&page=${p}&sparkline=false`;
let mcapMap = {}; /* BASE -> market cap (highest wins when tickers collide) */
/* Binance multiplies tiny-price coins (1000PEPE, 1000SHIB): CoinGecko lists them as PEPE, SHIB */
export const mcapBase = b => { const m = /^1(0{3,6})(.+)$/.exec(b); return m ? m[2] : b; };
const mcapOf = s => s.mc || 0;
/* larger market cap first, coins without one after those with one, then bigger 24h volume */
export const byCapDesc = (x, y) => (mcapOf(y) - mcapOf(x)) || ((y.qv || 0) - (x.qv || 0));
/* Symbol column = market cap. Coins without a cap always go last (by volume) in both directions, so the ascending order
   never opens with a block of unknown-cap coins that looks like a volume sort. */
export const bySymbolCap = (x, y, d) => (!x.mc - !y.mc) || (x.mc && y.mc ? -d * byCapDesc(x, y) : byCapDesc(x, y));
export function mcapParse(pages) {
    const out = {};
    for (const arr of pages) {
        if (!Array.isArray(arr)) continue;
        for (const c of arr) {
            if (!c || typeof c.symbol !== 'string' || !(+c.market_cap > 0)) continue;
            const k = c.symbol.toUpperCase();
            if (!(out[k] >= +c.market_cap)) out[k] = +c.market_cap;
        }
    }
    return out;
}
export function mcapApply() {
    let changed = false;
    for (const s of state.all) {
        const v = mcapMap[mcapBase(s.b)] || mcapMap[s.b] || 0;
        if (s.mc !== v) { s.mc = v; changed = true; }
    }
    return changed;
}
/* Retry schedule after a failed / partial download (ms). The free CoinGecko tier rate-limits often, so one failure must not leave the
   Symbol sort without caps until the page is reloaded. */
const MCAP_RETRY = [20e3, 60e3, 180e3, 600e3];
let mcapTry = 0, mcapTimer = 0, loading = false, freshUntil = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const mcapNotify = () => { if (mcapApply()) appEvents.emit(APP_EVENTS.WATCHLIST_REFRESH); };
function mcapRetryLater() {
    if (mcapTimer || mcapTry >= MCAP_RETRY.length) return;
    mcapTimer = setTimeout(() => { mcapTimer = 0; loadMarketCaps(true); }, MCAP_RETRY[mcapTry++]);
}
export async function loadMarketCaps(retry) {
    if (PANE || loading || mcapTimer || Date.now() < freshUntil) return;
    loading = true;
    try { await refreshMarketCaps(retry); }
    finally { loading = false; }
}
async function refreshMarketCaps(retry) {
    const c = store.get(MCAP_KEY, null);
    if (c && c.m && Date.now() - c.t < MCAP_TTL) { mcapMap = c.m; freshUntil = c.t + MCAP_TTL; mcapNotify(); return; }
    if (c && c.m && !retry) { mcapMap = c.m; mcapNotify(); } /* stale cache is shown while the fresh one downloads */
    const pages = [];
    for (let p = 1; p <= MCAP_PAGES; p++) {
        try { pages.push(await http.getJSON(MCAP_URL(p), { timeout: 15000, retries: 1, backoff: 2000 })); }
        catch (e) { handleFailure(e, 'SYS_HANDLED', {scope:'market-caps'}); if (p < MCAP_PAGES) await sleep(1500); }
    }
    const m = mcapParse(pages);
    if (Object.keys(m).length) {
        mcapMap = pages.length === MCAP_PAGES ? m : { ...mcapMap, ...m }; /* keep earlier values when only some pages arrived */
        if (pages.length === MCAP_PAGES) { const t = Date.now(); freshUntil = t + MCAP_TTL; store.set(MCAP_KEY, { t, m }); mcapTry = 0; } /* partial result is used now but not cached for 24h */
        mcapNotify();
    }
    if (!Object.keys(m).length || pages.length < MCAP_PAGES) mcapRetryLater();
}

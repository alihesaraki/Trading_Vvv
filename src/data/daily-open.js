import { state } from '../core/state.js';
import { store, KEYS, PANE } from '../core/bootstrap.js';
import { getJ } from '../core/http.js';
import { EXCHANGE } from '../core/exchange.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
import { header } from '../chart/header.js';
/* ---------- Daily open prices: Chg% = change of the current daily candle (since 00:00 UTC open) ----------
   Binance has no bulk endpoint for this, so each coin's daily open is fetched once per day (tiny
   requests, busiest coins first), cached in localStorage and reused on reload. */
const dayStart = () => { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
let opBusy = false, opRetry = 0;
/* Parallel kline requests (HTTP/2). Kept below the HTTP layer's per-host limit (core/http.js, 64) so chart and alert requests always find a free slot. */
const OP_WORKERS = 56;
const PROGRESS_PAINT_MS = 250; /* how often the watchlist repaints (and progress is saved) while opens are loading */
state.dailyDayMs = dayStart();
state.dailyOpens = (() => { const o = store.get(KEYS.dopen, {}); return o.day === state.dailyDayMs ? o.m : {}; })();
/* A row restored from the directory cache has no price yet (p === null): it must show 0, not -100% */
export const calc = s => s.o && s.p != null ? (+s.p - s.o) / s.o * 100 : 0;
const lacksOpen = (s, day) => !s.o && s.nk !== day;
/* Worker pool: OP_WORKERS parallel workers pull coins from one shared queue (takeNext), so the rows on screen and the selected coin are served first.
   Only one run at a time (opBusy). On a rate limit / network error `stop` ends every worker and a retry is scheduled with exponential back-off;
   progress is saved while running, so a reload mid-way continues instead of restarting.
*/
export async function loadOpens() {
    if (PANE || opBusy)
        return;
    opBusy = true;
    const day = state.dailyDayMs, shown = new Set(state.vis.map(s => s.s)), todo = state.all.filter(s => lacksOpen(s, day)).sort((a, b) => (shown.has(b.s) - shown.has(a.s)) || b.qv - a.qv); /* rows on screen first, then busiest coins */
    const i = todo.findIndex(s => s.s === state.sym);
    if (i > 0)
        todo.unshift(todo.splice(i, 1)[0]); /* selected coin first */
    /* Next coin to ask for: a row that is on screen right now first (the user may have scrolled or filtered since this run began), then the
       order above (selected coin, busiest coins). `pending` keeps that order, so the fallback is just its first entry. */
    const pending = new Map(todo.map(s => [s.s, s]));
    const takeNext = () => {
        for (const row of state.vis) {
            const onScreen = row && pending.get(row.s);
            if (onScreen) {
                pending.delete(row.s);
                return onScreen;
            }
        }
        const first = pending.values().next();
        if (first.done)
            return undefined;
        pending.delete(first.value.s);
        return first.value;
    };
    let stop = false, t = 0;
    const worker = async () => {
        while (pending.size && !stop) {
            const s = takeNext();
            if (!s)
                break;
            try {
                const k = await getJ(EXCHANGE.klinesUrl({ symbol: s.s, interval: '1d', limit: 1 }));
                if (day !== state.dailyDayMs)
                    return;
                if (!Array.isArray(k)) {
                    stop = true;
                    return;
                } /* rate limit / error: retry on next refresh */
                const open = k[0] && k[0][0] >= day ? +k[0][1] : 0;
                if (open > 0) {
                    s.o = open;
                    state.dailyOpens[s.s] = s.o;
                    s.c = calc(s);
                }
                else
                    s.nk = day; /* no candle (or an unusable open) today: don't ask again until tomorrow */
            }
            catch (_) {
                stop = true;
            }
            if (Date.now() - t > PROGRESS_PAINT_MS) {
                t = Date.now();
                appEvents.emit(APP_EVENTS.WATCHLIST_REFRESH);
                if (day === state.dailyDayMs)
                    store.set(KEYS.dopen, { day, m: state.dailyOpens }); /* keep progress: a reload mid-way doesn't restart from zero */
            } /* update the list while loading */
        }
    };
    await Promise.all(Array.from({ length: OP_WORKERS }, worker));
    opBusy = false;
    appEvents.emit(APP_EVENTS.WATCHLIST_REFRESH);
    if (day !== state.dailyDayMs)
        return void loadOpens(); /* the UTC day rolled over mid-run (its own call was skipped while busy): start over for the new day */
    store.set(KEYS.dopen, { day, m: state.dailyOpens });
    if (stop)
        setTimeout(loadOpens, Math.min(60000, 6000 * 2 ** opRetry++)); /* rate limit / network error: retry soon, with back-off */
    else {
        opRetry = 0;
        /* coins that joined the list while this run was busy (the 24h list arriving after an early start) are not in its queue; every processed coin ends with an open or a no-candle mark, so this ends */
        if (state.all.some(s => lacksOpen(s, day)))
            loadOpens();
    }
}
/* New UTC day: drop yesterday's dailyOpens and fetch fresh ones */
export function checkDay() {
    if (PANE)
        return;
    const d = dayStart();
    if (d === state.dailyDayMs)
        return;
    state.dailyDayMs = d;
    state.dailyOpens = {};
    state.all.forEach(s => { s.o = 0; s.c = 0; });
    header();
    loadOpens();
}

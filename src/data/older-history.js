import { features } from '../core/features.js';
import { TFMS, $, log } from '../core/bootstrap.js';
import { getJ } from '../core/http.js';
import { EXCHANGE } from '../core/exchange.js';
import { state } from '../core/state.js';
import { chart, candle } from '../chart/chart.js';
import { validatePriceScaleForData } from '../chart/price-scale.js';
import { setBars } from '../chart/chart-type.js';
let _olderErrorBackoff = 0;
const OLDER_PAGE_LIMIT = 500; /* small pages answer much faster than 1500-candle ones (and cost less request weight); several run in parallel */
const OLDER_PARALLEL_PAGES = 4; /* pages requested at the same time for one load: 4 x 500 candles in about the time of one request */
const OLDER_LOAD_TRIGGER_BARS = 1000; /* start loading while at least this many candles are still off-screen to the left (more when zoomed out: see olderLead), so the batch is there before the user reaches the edge */
const OLDER_PREFETCH_DELAY_MS = 700; /* after a chart loads, wait this long before fetching its first older batch: rapid symbol switching must not fetch a batch per coin */
const OLDER_ERROR_BACKOFF_MS = 4000; /* the HTTP layer has already retried; this only stops a dead connection from being hammered */
/* The next batch of older candles, requested ahead of time. Keyed by symbol, timeframe and first loaded candle, so a reply for anything else is never used. */
let olderPrefetch = null;
/* One batch = several consecutive pages fetched in parallel. A page ends where the previous one is expected to begin (one page = LIMIT x interval),
   so they do not depend on each other. If a market had gaps, neighbouring pages overlap: rows are merged by open time, never duplicated and never skipped.
   The monthly interval has no fixed length, so it uses one page. Resolves to { rows (oldest first), exhausted }; rejects for an unusable reply. */
async function requestOlderBatch(symbol, interval, firstTimeMs, signal) {
    const stepMs = interval === '1M' ? 0 : TFMS[interval] || 0;
    const pageCount = stepMs ? OLDER_PARALLEL_PAGES : 1, newestEnd = firstTimeMs - 1;
    const settled = await Promise.allSettled(Array.from({ length: pageCount }, (_, page) =>
        getJ(EXCHANGE.klinesUrl({ symbol, interval, limit: OLDER_PAGE_LIMIT, endTime: newestEnd - page * OLDER_PAGE_LIMIT * stepMs }), signal)));
    /* Keep the unbroken run of good pages that starts next to the loaded candles. A failed or unusable page ends the run: pages after it are dropped
       (never applied across a hole), and the next batch starts from the new oldest candle, so one slow page no longer throws away the others. */
    const pages = [];
    for (const result of settled) {
        if (result.status !== 'fulfilled' || !Array.isArray(result.value))
            break;
        pages.push(result.value);
    }
    if (!pages.length) {
        const failure = settled[0];
        if (failure.status === 'rejected')
            throw failure.reason;
        throw new Error('Invalid older-history response: expected an array');
    }
    const seen = new Set(), rows = [];
    for (const reply of pages)
        for (const row of reply)
            if (row[0] < firstTimeMs && !seen.has(row[0])) {
                seen.add(row[0]);
                rows.push(row);
            }
    rows.sort((a, b) => a[0] - b[0]);
    return { rows, exhausted: pages.length === pageCount && pages[pageCount - 1].length < OLDER_PAGE_LIMIT }; /* the oldest page came back short: the coin's first candle is in it */
}
function fetchOlderBatch() {
    const key = `${state.sym}|${state.tf}|${state.data[0].time}`;
    if (olderPrefetch && olderPrefetch.key === key)
        return olderPrefetch.promise;
    const promise = requestOlderBatch(state.sym, state.tf, state.data[0].time * 1000, state.ctl && state.ctl.signal);
    olderPrefetch = { key, promise };
    promise.catch(() => { if (olderPrefetch && olderPrefetch.promise === promise) olderPrefetch = null; }); /* a failed or aborted request must not be reused; the caller handles the error itself */
    return promise;
}
const SLOW_CONNECTION_TYPES = new Set(['slow-2g', '2g', '3g']);
/* The speculative prefetch is about 2000 candles (4x the initial 250-candle load) and is wasted if the user never scrolls left.
   It is skipped where that waste matters: the data-saver setting, a slow link, or a background tab. Scrolling left still loads on demand. */
function prefetchWouldWasteData() {
    const connection = navigator.connection;
    return document.hidden || !!(connection && (connection.saveData || SLOW_CONNECTION_TYPES.has(connection.effectiveType)));
}
/* Fetch the first older batch shortly after a chart has loaded, without applying it: the chart is not touched until the user scrolls toward the
   left edge, and then the candles are already in memory. (The first range-change event does not do this: the initial fit is ignored on purpose.) */
export function prefetchOlder() {
    clearTimeout(olderPrefetchTimer);
    const my = state.tok;
    olderPrefetchTimer = setTimeout(() => {
        if (my !== state.tok || state.noMore || state.loadingOld || !state.data.length || prefetchWouldWasteData())
            return;
        fetchOlderBatch().catch(() => {}); /* an error is reported by loadOlder when (and if) the user needs this batch */
    }, OLDER_PREFETCH_DELAY_MS);
}
let olderPrefetchTimer = 0, olderRetryTimer = 0;
/* ---------- "Loading history…" badge ----------
   The badge must be visible whenever the left edge of the view is empty and older candles may still exist, whatever the loader is doing
   (fetching, waiting after an error, or waiting for the next range event). Its text is reset because load errors reuse the same element. */
const HISTORY_LOADING_TEXT = 'Loading history…';
const showHistoryBadge = () => { const badge = $('ld'); badge.textContent = HISTORY_LOADING_TEXT; badge.style.display = 'block'; };
const hideHistoryBadge = () => { $('ld').style.display = 'none'; };
const isLeftEdgeEmpty = () => {
    const range = chart.timeScale().getVisibleLogicalRange();
    return !!range && range.from < 0;
};
/* After a failed load nothing else would call loadOlder again if the user stops scrolling, so retry once the back-off is over. */
function scheduleOlderRetry() {
    clearTimeout(olderRetryTimer);
    const my = state.tok;
    olderRetryTimer = setTimeout(() => { if (my === state.tok && !state.noMore && nearLeftEdge()) loadOlder(); }, Math.max(0, _olderErrorBackoff - Date.now()) + 50);
}
/* How many candles must still be off-screen on the left: at least one trigger distance, and a whole screen when zoomed out. */
const olderLead = range => Math.max(OLDER_LOAD_TRIGGER_BARS, range.to - range.from);
const nearLeftEdge = () => {
    const range = chart.timeScale().getVisibleLogicalRange();
    return !!range && range.from < olderLead(range);
};
/* ---------- Load older history when scrolling left (down to the coin's first candle) ---------- */
export async function loadOlder() {
    if (state.loadingOld || state.noMore || !state.data.length)
        return;
    if (_olderErrorBackoff && Date.now() < _olderErrorBackoff) {
        if (isLeftEdgeEmpty()) showHistoryBadge();
        scheduleOlderRetry();
        return;
    }
    state.loadingOld = true;
    showHistoryBadge();
    const my = state.tok;
    try {
        const batch = await fetchOlderBatch();
        if (my !== state.tok || !batch)
            return;
        if (batch.exhausted)
            state.noMore = true;
        if (!batch.rows.length) { /* a good reply with nothing older than the first candle: the history has ended */
            state.noMore = true;
            return;
        }
        const add = batch.rows.map(candle), rg = chart.timeScale().getVisibleLogicalRange();
        state.data = add.concat(state.data);
        validatePriceScaleForData();
        setBars(state.data);
        features.indicators && features.indicators.full();
        if (rg)
            chart.timeScale().setVisibleLogicalRange({ from: rg.from + add.length, to: rg.to + add.length }); /* keep the view where it was */
        if (!state.noMore)
            fetchOlderBatch().catch(() => {}); /* the user is scrolling back in time: fetch the batch after this one now, while the chart renders */
    }
    catch (err) {
        if (my !== state.tok || err?.name === 'AbortError') return;
        log.warn('older-history', err);
        _olderErrorBackoff = Date.now() + OLDER_ERROR_BACKOFF_MS;
        scheduleOlderRetry();
    }
    finally {
        if (my === state.tok) {
            state.loadingOld = false;
            if (state.noMore || !isLeftEdgeEmpty() || !_olderErrorBackoff || Date.now() >= _olderErrorBackoff)
                hideHistoryBadge();
        }
    }
    /* The view may still be close to the new left edge (zoomed far out, or a short batch). The range event fired while this load was running was
       ignored, and no further event comes if the user stops moving, so look again now. Each pass adds candles or ends at noMore / an error. */
    if (my === state.tok && !state.noMore && Date.now() >= _olderErrorBackoff && nearLeftEdge())
        setTimeout(loadOlder, 0);
}
chart.timeScale().subscribeVisibleLogicalRangeChange(r => {
    if (!r || state.resettingViewport || !state.data.length)
        return;
    if (r.from < 0 && !state.noMore)
        showHistoryBadge(); /* empty area on the left: say so immediately, even while a load is already running or backing off */
    if (r.from < olderLead(r))
        loadOlder();
});

/* Drawings are stored in absolute time, so a drawing made on a lower timeframe (e.g. a position on 5m) may start before the
   candles loaded for the new timeframe. Load older candles until every drawing of this symbol is covered (capped). */
export async function ensureDrawingsCovered() {
    const my = state.tok;
    for (let i = 0; i < 20; i++) {
        const st = window.DR && window.DR.store;
        if (!st || !state.data.length || state.noMore || my !== state.tok)
            return;
        let min = Infinity;
        for (const d of st.items)
            for (const p of d.points)
                if (p.time < min)
                    min = p.time;
        if (!(min < state.data[0].time))
            return;
        if (state.loadingOld) {
            await new Promise(r => setTimeout(r, 150));
            continue;
        }
        await loadOlder();
    }
}

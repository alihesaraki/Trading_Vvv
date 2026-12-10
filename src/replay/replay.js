import { features } from '../core/features.js';
import { store, KEYS, TFMS, $, clamp, log } from '../core/bootstrap.js';
import { state } from '../core/state.js';
import { chart, syncFut, candle } from '../chart/chart.js';
import { validatePriceScaleForData } from '../chart/price-scale.js';
import { setBars } from '../chart/chart-type.js';
import { fitSoon } from '../chart/fit.js';
import { catchUp } from '../data/history-sync.js';
import { applyBar } from '../data/candle-updates.js';
import { getJ } from '../core/http.js';
import { EXCHANGE } from '../core/exchange.js';
import { createReplayDatePicker } from './date-picker.js';
import { showMenu } from '../ui/context-menu.js';
import { isTypingTarget } from '../core/dom.js';
import { bindReplayToolbarPosition } from './toolbar-position.js';
/* ---------- Bar Replay (TradingView style) ----------
   Pick a start bar -> every candle after it is hidden and is revealed again one update at a time.
   Model: `data` (the global the chart, indicators and drawings already read) holds only the revealed candles;
   `arr` holds the real candles after the cut and `ai` of them are already revealed. `ph` (0..3) counts the updates
   of the candle that is still forming: open -> first extreme -> second extreme -> close (a path built from the real OHLC).
   Live WebSocket candles are redirected into `arr` (see applyBar), so nothing real-time leaks into the replay. */
export const RP = (function () {
    const SPEEDS = [10, 7, 5, 3, 1, 0.5, 0.3, 0.1]; /* updates per second, same list as TradingView */
    const SUB = 4;                                  /* updates per candle */
    let mode = 'off';                               /* 'off' | 'pick' (choosing the start bar) | 'active' */
    let arr = [], ai = 0, ph = 0, cutT = 0;
    let pending = null;                             /* replay carried over a symbol / timeframe switch: { t } */
    let playing = false, timer = 0, feeding = false, rePickFrom = null, hoverIdx = -1, hoverY = 0, toastT = 0;
    let speed = +store.get(KEYS.rpSpeed, 3);
    if (!SPEEDS.includes(speed)) speed = 3;

    const ICON = {
        play: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4.2v11.6L16 10z"/></svg>',
        pause: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 4h3.2v12H5.5zM11.3 4h3.2v12h-3.2z"/></svg>',
    };
    const stepSec = () => (TFMS[state.tf] || 6e4) / 1000;
    const endOf = b => { if (state.tf === '1M') { const d = new Date(b.time * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000; } return b.time + stepSec(); };
    /* index of the last candle that opens before T (-1 if none) */
    function idxBefore(T) {
        let lo = 0, hi = state.data.length - 1, r = -1;
        while (lo <= hi) { const m = (lo + hi) >> 1; if (state.data[m].time < T) { r = m; lo = m + 1; } else hi = m - 1; }
        return r;
    }
    function toast(msg) {
        const t = $('rpToast');
        t.textContent = msg; t.hidden = false;
        clearTimeout(toastT);
        toastT = setTimeout(() => { t.hidden = true; }, 3200);
    }
    /* Rebind all consumers to the revealed prefix, then restore the viewport so replay does not jump on each rebuild. */
    function redraw() {
        const ts = chart.timeScale(), rg = ts.getVisibleLogicalRange();
        validatePriceScaleForData();
        setBars(state.data);
        syncFut();
        features.indicators && features.indicators.full();
        if (rg) ts.setVisibleLogicalRange(rg);
    }
    function showBar(idx) {
        const ts = chart.timeScale(), rg = ts.getVisibleLogicalRange(), span = rg ? Math.max(60, rg.to - rg.from) : 120;
        ts.setVisibleLogicalRange({ from: idx - span * 0.7, to: idx + span * 0.3 });
    }
    function setCut() {
        const l = state.data[state.data.length - 1];
        cutT = l ? (ph > 0 ? l.time : endOf(l)) : 0;
    }

    /* ---------- UI state ---------- */
    function ui() {
        const shown = mode !== 'off' || !!pending, act = mode === 'active';
        $('rpBar').hidden = !shown;
        const b = $('btnReplay');
        b.setAttribute('aria-pressed', String(shown));
        b.classList.toggle('on', shown);
        $('rpPlay').disabled = $('rpStep').disabled = !act;
        $('rpPlay').innerHTML = playing ? ICON.pause : ICON.play;
        $('rpPlay').title = playing ? 'Pause (Shift+↓)' : 'Play (Shift+↓)';
        $('rpPlay').setAttribute('aria-label', playing ? 'Pause' : 'Play');
        $('rpSpeed').value = String(speed);
        $('rpSel').classList.toggle('on', mode === 'pick');
        const selLabel = mode === 'pick' ? 'Click a bar on the chart…' : 'Select starting point';
        $('rpSel').title = selLabel; $('rpSel').setAttribute('aria-label', selLabel);
    }

    /* ---------- Start-bar picking (vertical cut line, the area to its right is dimmed) ---------- */
    function idxAtX(x) {
        const l = chart.timeScale().coordinateToLogical(x);
        return l == null ? -1 : clamp(Math.round(l), 0, Math.max(0, state.data.length - 2));
    }
    function placeCut() {
        const cut = $('rpCut'), dim = $('rpDim');
        const x = mode === 'pick' && hoverIdx >= 0 && state.data.length > 1 ? chart.timeScale().logicalToCoordinate(hoverIdx) : null;
        if (x == null) { cut.hidden = dim.hidden = true; return; }
        const cwRect = $('cw').getBoundingClientRect(), chartRect = $('chart').getBoundingClientRect();
        const left = Math.round(chartRect.left - cwRect.left + x);
        const chartBottomInset = Math.max(0, Math.round(cwRect.bottom - chartRect.bottom));
        const th = (chart.timeScale().height && chart.timeScale().height()) || 28;
        const bottom = th + chartBottomInset;
        cut.hidden = dim.hidden = false;
        cut.style.left = left + 'px'; cut.style.bottom = bottom + 'px';
        cut.style.setProperty('--y', Math.round(chartRect.top - cwRect.top + hoverY) + 'px');
        dim.style.left = left + 'px'; dim.style.right = chart.priceScale('right').width() + 'px'; dim.style.bottom = bottom + 'px';
    }
    function setPick(on) {
        $('cw').classList.toggle('rp-pick', on);
        if (!on) { hoverIdx = -1; placeCut(); }
    }
    function enterPick() {
        if (state.data.length < 2) { toast('Chart is still loading'); return; }
        stopPlay();
        if (mode === 'active') { rePickFrom = cutT; fullView(); }
        else rePickFrom = null;
        mode = 'pick';
        setPick(true);
        ui();
    }
    function cancelPick() {
        if (mode !== 'pick') return;
        setPick(false);
        const T = rePickFrom;
        rePickFrom = null;
        if (T != null && state.data.length > 1) { mode = 'off'; startAt(Math.max(0, idxBefore(T)), true); }
        else exit();
    }
    chart.subscribeCrosshairMove(p => {
        if (mode !== 'pick') return;
        if (!p.point) hoverIdx = -1;
        else { hoverIdx = idxAtX(p.point.x); hoverY = p.point.y; }
        placeCut();
    });
    /* Touch browsers can suppress crosshair notifications while selecting a replay bar.
       Track pointer coordinates directly as a fallback so the selected-bar guide remains visible. */
    const updatePickPointer = event => {
        if (mode !== 'pick') return;
        const rect = $('chart').getBoundingClientRect();
        const x = event.clientX - rect.left, y = event.clientY - rect.top;
        if (x < 0 || x > chart.timeScale().width() || y < 0 || y > rect.height - chart.timeScale().height()) {
            hoverIdx = -1;
        } else {
            hoverIdx = idxAtX(x);
            hoverY = y;
        }
        placeCut();
    };
    $('chart').addEventListener('pointermove', updatePickPointer, { passive: true });
    /* A tap may select a bar without producing a preceding touchmove event. */
    $('chart').addEventListener('pointerdown', updatePickPointer, { passive: true });
    $('chart').addEventListener('pointerleave', () => {
        if (mode === 'pick') { hoverIdx = -1; placeCut(); }
    }, { passive: true });
    chart.subscribeClick(p => {
        if (mode !== 'pick' || !p.point) return;
        const idx = idxAtX(p.point.x);
        if (idx < 0) return;
        rePickFrom = null;
        setPick(false);
        startAt(idx, true);
        const rg = chart.timeScale().getVisibleLogicalRange();
        if (!rg || idx < rg.from || idx > rg.to) showBar(idx);
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange(() => { if (mode === 'pick') placeCut(); });

    /* ---------- Starting / stopping ---------- */
    /* Split the real history at the selected candle: `data` becomes the visible prefix and `arr` owns everything after it. */
    function startAt(idx, draw) {
        idx = Math.min(idx, state.data.length - 2);
        if (idx < 0) { toast('Not enough candles to start a replay here'); return false; }
        stopPlay();
        arr = state.data.slice(idx + 1); ai = 0; ph = 0;
        state.data = state.data.slice(0, idx + 1);
        mode = 'active'; pending = null;
        setCut();
        setPick(false);
        ui();
        if (draw) redraw();
        return true;
    }
    /* put every real candle back into `data` (the caller redraws) */
    /* Rejoin only the unrevealed suffix after removing the partial live candle already present in `data`. */
    function restore() {
        stopPlay();
        if (mode !== 'active' || !arr.length) return false;
        const base = state.data.length - ai - (ph > 0 ? 1 : 0);
        state.data = state.data.slice(0, Math.max(0, base)).concat(arr);
        arr = []; ai = 0; ph = 0;
        return true;
    }
    function fullView() { if (restore()) redraw(); }
    /* On exit, restore live chart bookkeeping and request a catch-up so candles received during replay are not lost. */
    function exit() {
        const was = mode === 'active';
        stopPlay(); closeDate(); setPick(false);
        if (was) restore();
        pending = null; rePickFrom = null; mode = 'off';
        ui();
        if (was && state.data.length) {
            setBars(state.data);
            syncFut();
            const l = state.data[state.data.length - 1];
            state.lastClose = l.close; state.lastUp = l.close >= l.open;
            state.closeAt = l.T ? l.T + 1 : l.time * 1000 + (TFMS[state.tf] || 0);
            validatePriceScaleForData();
            features.indicators && features.indicators.full();
            fitSoon();
            catchUp(true);
        }
    }

    /* ---------- Playback ---------- */
    const path = t => t.close >= t.open ? [t.open, t.low, t.high, t.close] : [t.open, t.high, t.low, t.close];
    /* Reveal a deterministic four-stage OHLC path; the order of the two extremes depends on candle direction. */
    function partial(t, k) {
        const P = path(t).slice(0, k);
        return { time: t.time, open: t.open, high: Math.max(...P), low: Math.min(...P), close: P[k - 1], v: (t.v || 0) * k / SUB };
    }
    /* `feeding` prevents applyBar's replay interception from capturing the synthetic candle being fed back into the app. */
    function feed(b) { feeding = true; try { applyBar(b); } finally { feeding = false; } }
    /* Advance one intrabar stage; indicators receive a normal tick so their live-tail calculations follow replay time. */
    function tickOnce() {
        if (mode !== 'active') return false;
        if (ai >= arr.length) { toast('Reached the latest candle'); return false; }
        const t = arr[ai], k = ph + 1;
        feed(k >= SUB ? t : partial(t, k));
        if (k >= SUB) { ai++; ph = 0; } else ph = k;
        setCut();
        features.indicators && features.indicators.tick();
        return true;
    }
    function stepBar() { stopPlay(); if (mode !== 'active') return; ph = SUB - 1; tickOnce(); } /* finish the forming candle, or reveal the next one */
    function back() {
        if (mode !== 'active') return;
        stopPlay();
        if (ph > 0) { state.data.pop(); ph = 0; }
        else if (ai > 0) { state.data.pop(); ai--; }
        else { toast('This is where the replay started'); return; }
        setCut();
        redraw();
    }
    function schedule() {
        clearTimeout(timer);
        timer = setTimeout(() => {
            if (!playing) return;
            if (!tickOnce()) { stopPlay(); return; }
            schedule();
        }, 1000 / speed);
    }
    function play() {
        if (mode !== 'active' || playing) return;
        if (ai >= arr.length) { toast('Reached the latest candle'); return; }
        playing = true; ui(); schedule();
    }
    function stopPlay() { if (playing || timer) { playing = false; clearTimeout(timer); timer = 0; ui(); } }
    const togglePlay = () => playing ? stopPlay() : play();

    /* ---------- Real-time candles while replaying ---------- */
    function live(b) {
        const tail = arr[arr.length - 1];
        if (!tail) return;
        if (b.time === tail.time) arr[arr.length - 1] = b;
        else if (b.time > tail.time && b.time - tail.time <= stepSec() * 1.6) arr.push(b); /* ignore gaps: exit() catches up */
    }

    /* ---------- Loading older candles (Select date / First available date) ---------- */
    /* Each awaited history page is guarded by the request token so a symbol/timeframe switch cannot append stale candles. */
    async function ensureBack(T, cap) {
        if (!state.data.length || state.data[0].time <= T || state.noMore) return true;
        const my = state.tok;
        let first = state.data[0].time, add = [], n = 0, ok = true;
        state.loadingOld = true;
        $('ld').style.display = 'block';
        try {
            while (first > T && !state.noMore && n++ < (cap || 30)) {
                const k = await getJ(EXCHANGE.klinesUrl({ symbol: state.sym, interval: state.tf, limit: 1500, endTime: first * 1000 - 1 }), state.ctl && state.ctl.signal);
                if (my !== state.tok) return false;
                if (!Array.isArray(k)) throw new Error('Unexpected klines response');
                if (k.length < 1500) state.noMore = true;
                if (!k.length) break;
                add = k.map(candle).concat(add);
                first = add[0].time;
            }
        } catch (err) { ok = false; log.warn('replay-load-older', err); }
        finally { if (my === state.tok) { state.loadingOld = false; $('ld').style.display = 'none'; } }
        if (my !== state.tok) return false;
        if (add.length) state.data = add.concat(state.data);
        if (!ok) toast("Couldn't load older candles");
        return ok;
    }
    /* start the replay so that `T` (unix seconds) is the first candle to be revealed */
    async function startFromTime(T, cap) {
        if (state.data.length < 2) return;
        stopPlay();
        if (mode === 'active') { rePickFrom = null; fullView(); }
        mode = 'pick'; setPick(false); ui();
        if (T >= state.data[state.data.length - 1].time) { toast('Choose a date before the latest candle'); setPick(true); return; }
        if (T < state.data[0].time) {
            const my = state.tok;
            await ensureBack(T, cap);
            if (my !== state.tok) return;
            if (T !== 0 && state.data[0].time > T) { toast('History for the selected date is unavailable'); setPick(true); return; }
            if (!state.noMore && state.data[0].time > T && cap) toast(`Loaded the latest ${state.data.length.toLocaleString('en-US')} candles only`);
        }
        const idx = Math.max(0, idxBefore(T));
        if (startAt(idx, true)) showBar(idx);
        else { redraw(); }
    }

    /* ---------- Replay kept across a symbol / timeframe switch ---------- */
    /* Restore the full in-memory candle list before the app replaces its data, then remember the replay cut for the new history. */
    function beforeSwitch() {
        if (mode !== 'active') return;
        const t = cutT;
        restore();            /* so the in-memory cache stores the full candle list */
        mode = 'off';
        pending = { t };
    }
    function afterData() {
        if (mode === 'active' && !pending) { restore(); mode = 'off'; pending = { t: cutT }; } /* data was replaced under us */
        if (!pending || !state.data.length) return;
        const p = pending;
        if (p.t < state.data[0].time && !state.noMore) { loadBackThen(p); return; }
        pending = null;
        if (!startAt(Math.max(0, idxBefore(p.t)), false)) exit();
    }
    async function loadBackThen(p) {
        const my = state.tok;
        await ensureBack(p.t, 30);
        if (pending !== p || my !== state.tok) return;
        pending = null;
        const idx = Math.max(0, idxBefore(p.t));
        if (startAt(idx, true)) showBar(idx);
        else { redraw(); exit(); }
    }

    const { openDate, closeDate, goDate } = createReplayDatePicker(toast, startFromTime);

    /* ---------- Wiring ---------- */
    function menuAt(btn, items) { const r = btn.getBoundingClientRect(); showMenu(r.left, r.bottom + 4, items); }
    $('btnReplay').onclick = () => { if (mode === 'off' && !pending) { $('rpBar').style.cssText = ''; enterPick(); } else exit(); };
    $('rpSel').onclick = () => menuAt($('rpSel'), [
        ['Select bar', () => enterPick()],
        ['Select date…', openDate],
        ['First available date', () => startFromTime(0, 40)],
        ['Random bar', startAtRandom],
    ]);
    function startAtRandom() {
        if (state.data.length < 2) return;
        stopPlay();
        if (mode === 'active') { rePickFrom = null; fullView(); }
        mode = 'pick'; setPick(false);
        const lo = Math.min(50, state.data.length - 2), idx = lo + Math.floor(Math.random() * (state.data.length - 1 - lo));
        if (startAt(idx, true)) showBar(idx);
    }
    $('rpPlay').onclick = togglePlay;
    $('rpStep').onclick = stepBar;
    $('rpSpeed').innerHTML = SPEEDS.map(s => `<option value="${s}">${s}×</option>`).join('');
    $('rpSpeed').onchange = e => {
        speed = Number(e.target.value); store.set(KEYS.rpSpeed, speed); ui();
        if (playing) schedule();
    };
    $('rpExit').onclick = () => { exit(); $('btnReplay').focus(); };
    $('rpDateGo').onclick = goDate;
    document.addEventListener('pointerdown', e => {
        if (!$('rpDate').hidden && !$('rpDate').contains(e.target)) closeDate();
    }, true);
    $('rpDateX').onclick = closeDate;
    $('rpDate').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); goDate(); } else if (e.key === 'Escape') closeDate(); });
    document.addEventListener('keydown', e => {
        if (mode === 'off' || isTypingTarget(e.target)) return;
        if (e.key === 'Escape' && mode === 'pick') { cancelPick(); return; }
        if (!e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key === 'ArrowRight') { e.preventDefault(); stepBar(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); back(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); togglePlay(); }
    }, true);
    bindReplayToolbarPosition();
    ui();

    return {
        on: () => mode === 'active',
        /* applyBar hook: real-time candles are parked while a replay runs */
        intercept(b) { if (mode !== 'active' || feeding) return false; live(b); return true; },
        beforeSwitch, afterData,
    };
})();

features.replay = RP;

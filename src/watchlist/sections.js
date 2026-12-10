import { store, KEYS, $, ROW } from '../core/bootstrap.js';
import { state } from '../core/state.js';
import { bySymbolCap, byCapDesc } from '../data/market-caps.js';
import { esc } from '../core/dom.js';
import { selectSheet, loadSheet, pruneSheets, resetFailedSheets } from './logo-atlas.js';
import { cachedIndex, logoIndex } from './coin-logo-cache.js';
import { FLAG, fmtList } from './core.js';
import { header } from '../chart/header.js';
import { syncWS } from '../data/websocket.js';
import { bindWatchlistInteractions } from './interactions.js';
/* ---------- Sections (like TradingView watchlist sections) ----------
   A section is a collapsible header that spaces coins apart. Coins keep their own sort order inside each
   group. secs = ordered headers [{id,n:name,c:collapsed}], secOf = coin -> section id (no entry = top group).
   Sections are shown only when no search / flag filter is active. */
let editing = null;
export const saveSecs = () => { store.set(KEYS.secs, state.secs); store.set(KEYS.secOf, state.secOf); };
/* Section id a coin belongs to (0 = ungrouped top group) */
export const gidOf = sy => state.secs.some(x => x.id === state.secOf[sy]) ? state.secOf[sy] : 0;
/* Manual order (set by drag & drop): list of symbols, saved in localStorage. Empty = default order (market cap, then 24h volume). */
let ordIx = new Map();
if (!Array.isArray(state.ord))
    state.ord = [];
export const reIx = () => { ordIx = new Map(state.ord.map((x, i) => [x, i])); };
reIx();
/* Sort a coin array in place by the active column (default: manual order, else market cap) */
export function sortList(a) {
    if (state.sortKey) {
        const k = state.sortKey, d = state.sortDir;
        a.sort((x, y) => k === 's' ? bySymbolCap(x, y, d) : d * (x[k] - y[k]));
    }
    else if (state.ord.length) {
        const ix = z => ordIx.has(z) ? ordIx.get(z) : 1e9;
        a.sort((x, y) => ix(x.s) - ix(y.s) || byCapDesc(x, y));
    } /* coins not in the manual list go last */
    else
        a.sort(byCapDesc);
    return a;
}
function addSection(sx) {
    const id = 's' + Date.now().toString(36);
    if (sx) {
        const gid = gidOf(sx), grp = sortList(state.all.slice()).filter(s => gidOf(s.s) === gid), i = grp.findIndex(s => s.s === sx);
        state.secs.splice(gid === 0 ? 0 : state.secs.findIndex(x => x.id === gid) + 1, 0, { id, n: 'New section', c: false });
        for (const s of grp.slice(i))
            state.secOf[s.s] = id;
    }
    else
        state.secs.push({ id, n: 'New section', c: false }); /* right-click on empty space: add at the end */
    saveSecs();
    editing = id;
    buildView();
    sched();
}
function delSection(id) {
    const i = state.secs.findIndex(x => x.id === id);
    if (i < 0)
        return;
    const prev = i ? state.secs[i - 1].id : 0;
    for (const k in state.secOf)
        if (state.secOf[k] === id) {
            if (prev)
                state.secOf[k] = prev;
            else
                delete state.secOf[k];
        }
    state.secs.splice(i, 1);
    saveSecs();
    buildView();
    sched();
}
function toggleSec(id) {
    const x = state.secs.find(s => s.id === id);
    if (!x)
        return;
    x.c = !x.c;
    saveSecs();
    buildView();
    sched();
}
function renameSec(id) { editing = id; buildView(); sched(); }
function endEdit(inp, ok) {
    if (editing === null)
        return;
    const x = state.secs.find(s => s.id === editing);
    editing = null;
    if (x && ok) {
        x.n = inp.value.trim() || x.n;
        saveSecs();
    }
    buildView();
    sched();
}
const secHtml = x => `<div class="row sec" data-sec="${esc(x.sec)}"><span class="sc" role="button" tabindex="0" aria-label="${x.closed ? 'Expand' : 'Collapse'} section">${x.closed ? '▸' : '▾'}</span>${editing === x.sec ? `<input class="sni" maxlength="40" value="${esc(x.name)}">` : `<span class="sn">${esc(x.name)}</span>`}<span class="sk">${x.n}</span></div>`;
/* Shown name: the 1000 / 1000000 prefix of Binance's multiplied contracts is dropped (1000PEPE -> PEPE); long names get a smaller font. */
const coinName = b => b.replace(/^10{3,}(?=[A-Z])/, '');
/* Logo file names to try for a coin: its own ticker first, then the ticker without the 1000 prefix. */
const iconCandidates = base => [...new Set([base, coinName(base)])];
globalThis.coinLogoReport = () => {
    const index = cachedIndex();
    const missing = state.all.filter(s => index && index.tile(iconCandidates(s.b)) === undefined).map(s => s.b).sort();
    return { total: state.all.length, indexReady: !!index, missingCount: index ? missing.length : null, missing };
};
/* A badge shows the coin's first letter until its logo is cached; the logo then replaces the letter in place. */
function coinBadge(base) {
    return `<span class="coin-badge" data-logo="${esc(base)}" data-initial="${esc(Array.from(coinName(base))[0] || '')}" aria-hidden="true"></span>`;
}
let logoTimer, paintVersion = 0;
async function loadLogos() {
    if (document.hidden) return;
    const version = ++paintVersion;
    const badges = [...$('in').querySelectorAll('.coin-badge')];
    const width = badges[0]?.getBoundingClientRect().width;
    if (!logoTimer && badges.length) logoTimer = setInterval(loadLogos, 5000);
    if (!width) return;
    const index = await logoIndex();
    if (!index || version !== paintVersion) return;
    pruneSheets(index.sheets);
    const sheet = selectSheet(index.sheets, width * (globalThis.devicePixelRatio || 1), navigator.connection?.saveData);
    const tiles = badges.map(b => index.tile(iconCandidates(b.dataset.logo)));
    for (const [i,b] of badges.entries()) if (tiles[i] === undefined && b.firstChild) b.replaceChildren();
    if (tiles.every(i => i === undefined)) return;
    const image = await loadSheet(sheet.file);
    if (!image || version !== paintVersion) return;
    for (const [n,b] of badges.entries()) {
        const i = tiles[n], id = sheet.file + ':' + i;
        if (i === undefined || b.firstChild?.dataset.tile === id) continue;
        const canvas = document.createElement('canvas'), size = sheet.size;
        canvas.width = canvas.height = size; canvas.dataset.tile = id;
        // Copy only this tile at native resolution; browser zoom cannot sample a neighbour.
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;
        ctx.drawImage(image, (i % index.columns)*size, Math.floor(i/index.columns)*size, size,size,0,0,size,size);
        b.replaceChildren(canvas);
    }
}
document.addEventListener('visibilitychange', loadLogos);
globalThis.addEventListener('online', () => { resetFailedSheets(); loadLogos(); });

const nmCls = b => { const n = coinName(b).length; return n > 8 ? ' xlong' : n > 5 ? ' long' : ''; };
let ver = 0;
/* Filter + sort the list, build grouped rows, set the scroll height, mark the sorted column header.
   view = selectable coins only (keyboard navigation); rows = coins + section headers (rendering) */
export function buildView() {
    const q = state.query.trim().toUpperCase();
    const matches = state.all.filter(s => (!q || s.s.startsWith(q) || coinName(s.b).startsWith(q)) && (!state.flt || state.flags[s.s] === state.flt));
    // Search results prioritize the shortest matching ticker (e.g. S before SOL).
    const items = q
        ? matches.sort((a, b) => a.b.length - b.b.length || a.b.localeCompare(b.b) || a.s.localeCompare(b.s))
        : sortList(matches);
    if (state.secs.length && !q) { /* each tab has its own independent section groups */
        const g = { 0: [] };
        state.secs.forEach(x => g[x.id] = []);
        for (const s of items)
            g[gidOf(s.s)].push(s);
        state.view = [...g[0]];
        state.rows = [...g[0]];
        state.fullRows = [...g[0]];
        for (const x of state.secs) {
            const headerRow = { sec: x.id, name: x.n, closed: x.c, n: g[x.id].length };
            state.fullRows.push(headerRow, ...g[x.id]);
            state.rows.push(headerRow);
            if (!x.c) {
                state.view.push(...g[x.id]);
                state.rows.push(...g[x.id]);
            }
        }
    }
    else {
        state.view = items;
        state.rows = items;
        state.fullRows = items;
    }
    ver++;
    $('msg').style.display = state.rows.length ? 'none' : 'block';
    $('msg').textContent = state.all.length ? (state.flt ? 'No flagged coins' : 'No results') : 'Loading…';
    $('sp').style.height = state.rows.length * ROW + 'px';
    [...$('cols').children].forEach(c => { const on = c.dataset.k === state.sortKey; c.className = on ? 'a' + (state.sortDir > 0 ? ' asc' : '') : ''; });
}
/* Virtualized list: only the visible rows (+2 buffer) exist in the DOM */
let raf = 0;
/* the coin highlighted in the list: the selected coin of the active chart (multi-chart) */
const actSym = () => (window.MC && window.MC.activeSym()) || state.sym;
export const sched = () => { raf || (raf = requestAnimationFrame(render)); };
const cTxt = s => s.o && s.p != null ? `${s.c >= 0 ? '' : '−'}${Math.abs(s.c).toFixed(2)}%` : '–';
const cCls = s => s.o && s.p != null ? (s.c >= 0 ? 'g' : 'r') : '';
/* Virtualized render. Two paths: if the visible window / data version / active coin changed, rebuild the rows
   (restoring keyboard focus afterwards); otherwise only patch the text of price and change cells, which is the hot
   path for live ticks. */
export function render() {
    raf = 0;
    const l = $('list'), a = Math.max(0, Math.floor(l.scrollTop / ROW) - 2), b = Math.min(state.rows.length, Math.ceil((l.scrollTop + l.clientHeight) / ROW) + 2);
    state.vis = state.rows.slice(a, b);
    $('in').style.transform = `translateY(${a * ROW}px)`;
    const key = a + '|' + b + '|' + ver + '|' + actSym();
    if (key !== state.lastKey) { /* rows changed -> rebuild */
        state.lastKey = key;
        const focusFlag = document.activeElement?.classList?.contains('fl');
        const focusedSym = document.activeElement && document.activeElement.closest ? (document.activeElement.closest('#in .row:not(.sec)') || {}).dataset?.s : undefined; /* the rebuild below would drop keyboard focus */
        $('in').innerHTML = state.vis.map(s => s.sec ? secHtml(s) : `<div class="row${s.s === actSym() ? ' act' : ''}${s.s === state.dragS ? ' dim' : ''}" data-s="${esc(s.s)}"><button class="fl ${state.flags[s.s] || ''}" data-f="${esc(s.s)}" title="Choose flag color">${FLAG}</button>${coinBadge(s.b)}<button type="button" aria-current="${s.s === actSym()}" class="nm${nmCls(s.b)}"><span class="coin-label">${esc(coinName(s.b))}</span></button><b class="p ${s.d}">${fmtList(s)}</b><b class="c ${cCls(s)}">${cTxt(s)}</b></div>`).join('');
        loadLogos();
        if (focusedSym !== undefined && !editing) {
            const again = [...$('in').children].find(r => r.dataset.s === focusedSym);
            if (again) again.querySelector(focusFlag ? '.fl' : '.nm')?.focus({ preventScroll: true });
        }
        if (editing) {
            const i = $('in').querySelector('.sni');
            if (i) {
                i.focus();
                i.select();
            }
        } /* inline rename box */
    }
    else { /* same rows -> only patch changed texts */
        for (const r of $('in').children) {
            const s = state.map[r.dataset.s], p = r.querySelector('.p'), c = r.querySelector('.c');
            if (!s)
                continue;
            const t = fmtList(s);
            if (p.textContent !== t)
                p.textContent = t;
            p.className = 'p ' + s.d;
            const ct = cTxt(s);
            if (c.textContent !== ct)
                c.textContent = ct;
            c.className = 'c ' + cCls(s);
        }
    }
    if (state.map[state.sym])
        header();
    /* subscribe to the rows now visible. Throttle (not debounce): live ticks re-render constantly, and a debounce
       would never fire, leaving old rows streaming (wasted data) and newly visible rows without a live price. */
    if (!render.t)
        render.t = setTimeout(() => { render.t = 0; syncWS(); }, 250);
}
bindWatchlistInteractions({ actSym, addSection, delSection, toggleSec, renameSec, endEdit });

addEventListener('watch-row-resize', () => { buildView(); sched(); });

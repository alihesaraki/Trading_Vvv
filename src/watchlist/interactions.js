import { $, ROW, log, store } from '../core/bootstrap.js';
import { sched, buildView, gidOf, saveSecs } from './sections.js';
import { state, setSym, SAVED_SYMBOL_KEY } from '../core/state.js';
import { toggleFlag } from './core.js';
import { showMenu } from '../ui/context-menu.js';
import { resetState } from '../data/symbol-switch.js';
import { header } from '../chart/header.js';
import { loadChart } from '../data/history.js';
import { syncWS } from '../data/websocket.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
import { isTypingTarget } from '../core/dom.js';
import { resetChartView } from '../chart/fit.js';
const clearSearch = $('clearSearch');
const syncSearchClear = () => { if (clearSearch) clearSearch.hidden = !$('q').value; };
export function bindWatchlistInteractions({ actSym, addSection, delSection, toggleSec, renameSec, endEdit }) {
syncSearchClear();
$('list').addEventListener('scroll', sched, { passive: true });
$('list').onclick = e => {
    if (e.target.closest('.nm,.p,.c') && window.getSelection()?.toString()) return;
    if (Date.now() < state.noClick)
        return; /* the click that ends a drag */
    const arrow = e.target.closest('.sec .sc');
    if (arrow) {
        toggleSec(arrow.closest('.sec').dataset.sec);
        return;
    }
    if (e.target.closest('.sec')) return;
    const f = e.target.closest('.fl');
    if (f) {
        toggleFlag(f.dataset.f, f);
        return;
    }
    const r = e.target.closest('.row');
    if (r)
        selectSymbol(r.dataset.s);
};
$('list').ondblclick = e => {
    const name = e.target.closest('.sec .sn');
    if (name)
        renameSec(name.closest('.sec').dataset.sec);
};
$('list').addEventListener('focusout', e => {
    if (e.target.classList.contains('sni'))
        endEdit(e.target, true);
});
$('list').addEventListener('keydown', e => {
    const row = e.target.closest('.nm')?.closest('.row');
    if (row) { /* listbox-style keyboard use: Enter/Space select, arrows move between rows */
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectSymbol(row.dataset.s); return; }
        const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
        if (step) {
            e.preventDefault();
            const next = step > 0 ? row.nextElementSibling : row.previousElementSibling;
            if (next) (next.querySelector('.nm') || next).focus();
            else $('list').scrollTop += step * ROW; /* neighbouring row is not rendered yet; the next render keeps focus on this row */
        }
        return;
    }
    if (e.target.classList.contains('sc') && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        toggleSec(e.target.closest('.sec').dataset.sec);
        return;
    }
    if (!e.target.classList.contains('sni')) return;
    if (e.key === 'Enter') e.target.blur();
    else if (e.key === 'Escape') endEdit(e.target, false);
});
/* Watchlist right-click: coin / empty space -> add section; section header -> rename / delete */
$('list').oncontextmenu = e => {
    if (e.target.closest('.nm,.p,.c') && (window.getSelection()?.toString() || e.pointerType === 'touch')) return;
    e.preventDefault();
    if (state.dg && state.dg.on)
        return;
    const h = e.target.closest('.sec'), r = e.target.closest('.row:not(.sec)');
    if (h)
        showMenu(e.clientX, e.clientY, [['Rename section', () => renameSec(h.dataset.sec)], ['Delete section', () => delSection(h.dataset.sec)]]);
    else
        showMenu(e.clientX, e.clientY, [['Add section', () => addSection(r && r.dataset.s)]]);
};
/* Header click: sort cycle (first direction <-> opposite; two states only) */
$('cols').onclick = e => {
    if (e.target.closest('.gr'))
        return;
    const k = e.target.closest('span')?.dataset.k;
    if (!k)
        return;
    const first = -1;
    if (state.sortKey !== k) {
        state.sortKey = k;
        state.sortDir = first;
    }
    else
        state.sortDir = -state.sortDir;
    buildView();
    $('list').scrollTop = 0;
    sched();
};
/* Convert Persian-layout keystrokes to their English key positions in Search.
   This lets symbol searches work even when the system keyboard is set to Persian. */
const faKeyMap = {
    'ض': 'q', 'ص': 'w', 'ث': 'e', 'ق': 'r', 'ف': 't', 'غ': 'y', 'ع': 'u', 'ه': 'i', 'خ': 'o', 'ح': 'p', 'ج': '[', 'چ': ']', 'پ': '\\',
    'ش': 'a', 'س': 's', 'ی': 'd', 'ي': 'd', 'ب': 'f', 'ل': 'g', 'ا': 'h', 'آ': 'h', 'ت': 'j', 'ن': 'k', 'م': 'l', 'ک': ';', 'ك': ';', 'گ': "'",
    'ظ': 'z', 'ط': 'x', 'ز': 'c', 'ر': 'v', 'ذ': 'b', 'د': 'n', 'ئ': 'm', 'ء': 'm', 'ؤ': ',', 'و': ',', '،': ',', '؟': '?', 'ژ': 'C'
};
const englishSearchText = value => Array.from(value, ch => faKeyMap[ch] ?? ch).join('');
if (clearSearch) clearSearch.addEventListener('click', () => {
    const search = $('q');
    if (!search.value) return;
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    search.focus({ preventScroll: true });
});
$('q').oninput = e => {
    const converted = englishSearchText(e.target.value);
    if (converted !== e.target.value) {
        const pos = e.target.selectionStart;
        e.target.value = converted;
        try {
            e.target.setSelectionRange(pos, pos);
        }
        catch (err) { log.warn('watchlist-sections', err); }
    }
    state.query = converted;
    syncSearchClear();
    buildView();
    $('list').scrollTop = 0;
    sched();
};
/* Type-to-search: letters typed anywhere on the chart/watchlist focus the search box.
   Keep normal typing intact in inputs, textareas, menus, and editable controls. */
const isSearchTypingTarget = t => !!(t && (t.isContentEditable || t.closest?.('input,textarea,select,[contenteditable="true"]')));
document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || isSearchTypingTarget(e.target))
        return;
    const typedKey = englishSearchText(e.key).toUpperCase();
    if (!/^[A-Z]$/.test(typedKey))
        return;
    const search = $('q');
    if (!search || search.disabled)
        return;
    e.preventDefault();
    search.focus({ preventScroll: true });
    search.value += typedKey;
    search.dispatchEvent(new Event('input', { bubbles: true }));
}, true);
let selT = 0;
/* Select a coin (kb = keyboard navigation, slightly debounced) */
/* The single entry point for choosing a coin (click, keyboard, search). In multi-chart the coin is routed to the
   active chart instead of changing the main symbol. */
function selectSymbol(s, kb) {
    // Choosing a search result returns to the full watchlist and brings the coin into view.
    const fromSearch = !!(state.query || $('q').value);
    if (fromSearch) {
        state.query = '';
        $('q').value = '';
        syncSearchClear();
        // A coin inside a collapsed section cannot be scrolled to until that section is expanded.
        const sectionId = gidOf(s);
        const section = state.secs.find(x => x.id === sectionId);
        if (section && section.c) {
            section.c = false;
            saveSecs();
        }
        buildView();
        const targetIndex = state.rows.findIndex(row => row && row.s === s);
        if (targetIndex >= 0) {
            const list = $('list');
            // Set the scroll position after the view is rebuilt, then render the virtual rows.
            list.scrollTop = Math.max(0, targetIndex * ROW);
            sched();
            requestAnimationFrame(() => {
                const currentIndex = state.rows.findIndex(row => row && row.s === s);
                if (currentIndex >= 0) {
                    list.scrollTop = currentIndex * ROW;
                    sched();
                }
            });
        } else {
            sched();
        }
    }
    if (window.MC && window.MC.routeSelect(s, kb)) { /* multi-chart: the coin goes to the active chart */
        sched();
        return;
    }
    if (s === state.sym)
        return;
    setSym(s);
    store.set(SAVED_SYMBOL_KEY, state.sym);
    history.replaceState(null, '', '#' + s);
    resetState();
    header();
    sched();
    clearTimeout(selT);
    selT = setTimeout(() => { loadChart(); syncWS(); }, kb ? 140 : 0);
}

/* Other features can request a symbol change via the event hub rather than coupling to watchlist internals */
appEvents.on(APP_EVENTS.SYMBOL_OPEN, ({ symbol }) => selectSymbol(symbol));
/* Arrow Up / Down: previous / next coin in the list */
document.addEventListener('keydown', e => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
        return;
    const t = e.target, tag = t.tagName;
    if ((tag === 'INPUT' && t.id !== 'q') || tag === 'SELECT' || tag === 'TEXTAREA' || !state.view.length)
        return;
    e.preventDefault();
    const i = state.view.findIndex(s => s.s === actSym()), d = e.key === 'ArrowDown' ? 1 : -1;
    const n = i < 0 ? (d > 0 ? 0 : state.view.length - 1) : Math.min(state.view.length - 1, Math.max(0, i + d));
    if (n === i)
        return;
    selectSymbol(state.view[n].s, true);
    const l = $('list'), top = state.rows.indexOf(state.view[n]) * ROW;
    if (top < l.scrollTop)
        l.scrollTop = top;
    else if (top + ROW > l.scrollTop + l.clientHeight)
        l.scrollTop = top + ROW - l.clientHeight;
    sched();
});
/* Chart shortcuts: activate drawing tools immediately, with no extra toolbar click. */
function nextCoin() {
    if (!state.view.length)
        return;
    const i = state.view.findIndex(s => s.s === actSym()), n = i < 0 ? 0 : (i + 1) % state.view.length;
    selectSymbol(state.view[n].s, true);
    const l = $('list'), top = state.rows.indexOf(state.view[n]) * ROW;
    if (top < l.scrollTop)
        l.scrollTop = top;
    else if (top + ROW > l.scrollTop + l.clientHeight)
        l.scrollTop = top + ROW - l.clientHeight;
    sched();
}
document.addEventListener('keydown', e => {
    if (isTypingTarget(e.target))
        return;
    if (e.code === 'Space' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        nextCoin();
        return;
    }
    // TradingView-compatible chart reset. Rectangle has moved to Alt+Shift+R.
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyR') {
        e.preventDefault();
        e.stopImmediatePropagation();
        resetChartView();
    }
}, true);
addEventListener('hashchange', () => {
    const h = location.hash.slice(1).toUpperCase();
    if (h && state.map[h])
        selectSymbol(h);
});

/* Listen for WATCHLIST_REFRESH requests from data features */
appEvents.on(APP_EVENTS.WATCHLIST_REFRESH, () => {
    buildView();
    sched();
});
appEvents.on(APP_EVENTS.WATCHLIST_REPAINT, () => sched());
}

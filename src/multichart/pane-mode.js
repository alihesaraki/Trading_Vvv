import { PaneBridge } from './pane-bridge.js';
import { log, PANE, store, TFS } from '../core/bootstrap.js';
import { state, setSym, SAVED_SYMBOL_KEY, SAVED_TIMEFRAME_KEY } from '../core/state.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
import { applyPrec } from '../chart/chart.js';
import { header } from '../chart/header.js';
import { resetState } from '../data/symbol-switch.js';
import { loadChart } from '../data/history.js';
import { catchUp } from '../data/history-sync.js';
import { syncWS, handleMarketFrame } from '../data/websocket.js';
import { pickTf } from '../ui/toolbar.js';
/* ---------- Multi-chart: pane mode ----------
   A pane is this same app running inside an iframe of the main page (index.html?pane=N). It has its own chart, indicators, drawings,
   replay and live stream, but no watchlist and no top bar: the main page drives it (coin, timeframe, indicators, drawing toolbar).
   Everything below is inert on the main page (PANE = 0). */
let paneTries = 0, paneT = 0;
/* the coin table (decimals, prices) is the main page's; panes share its entries instead of downloading the 24h list again */
/* Fill missing symbol metadata from the parent; never overwrite this pane's own live entries. */
function paneCopyMap(symbol = state.sym) {
    const host = PaneBridge.host();
    let pm = null;
    try {
        pm = host && host.getMap && host.getMap();
    }
    catch (err) { log.warn('pane-mode', err); }
    if (!pm)
        return;
    if (!state.map[symbol] && pm[symbol]) state.map[symbol] = { ...pm[symbol] };
}
appEvents.on(APP_EVENTS.PANE_REFRESH, () => { paneRefresh(); });
let paneSelT = 0; /* debounce for the main page's coin picks */
/* The parent ticker map may arrive after this iframe boots, so retry without starting a second market-data download. */
function paneRefresh() {
    clearTimeout(paneT);
    paneCopyMap();
    const s = state.map[state.sym];
    if (s) {
        paneTries = 0;
        applyPrec(s.dec);
        header();
        return Promise.resolve();
    }
    if (++paneTries < 120)
        paneT = setTimeout(paneRefresh, 500); /* the main page is still loading its list */
    return Promise.resolve();
}
if (PANE) {
    window.mcInactive = true; /* the main page marks the active chart; the others skip the 100ms trade stream (less data) */
    window.MCP = {
        syncWS,
        receive(frame,time) { state.wsLastMsg = time; handleMarketFrame(frame,time); },
        opened(reconnected) { if (reconnected && !state.wsIdle) catchUp(true); },
        sym: () => state.sym,
        /* the main page's watchlist picked a coin for this chart */
        /* Change the pane's own symbol key before scheduling its data/socket reload; the parent remains the shared selector. */
        setSym(s, kb) {
            if (!s || s === state.sym)
                return;
            paneCopyMap(s);
            setSym(s);
            store.set(SAVED_SYMBOL_KEY, state.sym);
            resetState();
            header();
            clearTimeout(paneSelT);
            paneSelT = setTimeout(() => { loadChart(); syncWS(); }, kb ? 140 : 0);
        },
    };
    /* the timeframe is the main page's: when it changes (storage event) every chart follows */
    addEventListener('storage', e => {
        if (e.key !== SAVED_TIMEFRAME_KEY)
            return;
        const v = store.get(SAVED_TIMEFRAME_KEY, state.tf), name = Object.keys(TFS).find(k => TFS[k] === v);
        if (name)
            pickTf(name);
    });
    /* touching this chart makes it the active one (the left drawing toolbar and the watchlist now act on it) */
    addEventListener('pointerdown', () => { try { const host = PaneBridge.host(); host && host.activate(PANE); } catch (err) { log.warn('pane-mode', err); } }, true);
}

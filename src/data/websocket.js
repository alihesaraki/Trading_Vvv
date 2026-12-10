import { PaneBridge } from '../multichart/pane-bridge.js';
import { features } from '../core/features.js';
import { WSU_MARKET, PANE, log } from '../core/bootstrap.js';
import { appEvents, APP_EVENTS } from '../core/events.js';
import { EXCHANGE } from '../core/exchange.js';
import { state } from '../core/state.js';
import { markRecoveryStart, catchUp } from './history-sync.js';
import { refresh } from './ticker-data.js';
import { calc } from './daily-open.js';
import { bar } from '../chart/chart.js';
import { applyBar } from './candle-updates.js';
/* ---------- WebSocket (live prices + live candle) ----------
   Speed (Binance USDⓈ-M docs):  <sym>@aggTrade 100ms  |  <sym>@kline_<tf> 250ms  |  <sym>@miniTicker 2s (too slow).
   Limits: max 10 incoming messages/s per connection (over the limit = disconnect, repeat = IP ban), max 1024 streams.
   -> the chart (selected coin) is driven by aggTrade and moves with every trade; watchlist rows use miniTicker (2s) to keep data use low;
      SUBSCRIBE / UNSUBSCRIBE messages are batched and sent at most ~4 per second.
   All subscribed streams use the market route. */
const WS_GAP = 260, WS_BATCH = 60;
// Pipeline commands; a rejected or unacknowledged batch invalidates this socket's subscription state.
const commands = new WeakMap(), unconfirmed = new Set();
function subscriptionNotice() {
    let el=document.getElementById('marketSubscriptionNotice');
    if(!el && unconfirmed.size){el=document.createElement('span');el.id='marketSubscriptionNotice';el.setAttribute('role','status');document.getElementById('tl')?.appendChild(el);}
    if(el) el.textContent=unconfirmed.size ? ` · Feed not confirmed: ${[...unconfirmed].slice(0,3).join(', ')}` : '';
}
function command(sock,msg) {
    let p=commands.get(sock); if (!p) commands.set(sock,p=new Map());
    p.set(msg.id,{msg,t:setTimeout(()=>failed(sock,msg),15000)});
    sock.send(JSON.stringify(msg));
}
function failed(sock,msg) {
    if(sock.readyState!==1)return;
    for(const name of msg.params)unconfirmed.add(name);
    subscriptionNotice(); staleFeed(true); sock.close();
}
function clearCommands(sock) {
    const p=commands.get(sock); if(p) for(const item of p.values()) clearTimeout(item.t);
    commands.delete(sock);
}
function frame(sock,text) {
    let raw; try {raw=JSON.parse(text);} catch{return null;}
    if(raw?.data)return raw.data;
    const p=commands.get(sock), item=p?.get(raw?.id);
    if(item){clearTimeout(item.t);p.delete(raw.id);if(raw.result!==null || raw.code!=null)failed(sock,item.msg);else if(unconfirmed.size){for(const name of item.msg.params)unconfirmed.delete(name);subscriptionNotice();}}
    return null;
}
appEvents.on(APP_EVENTS.STREAMS_CHANGED, () => syncWS()); /* a feature (alerts) changed which streams it needs */
let wsSubs = new Set(), mid = 1, hadWS = false, ciT = 0;
/* Watchlist rows are streamed in pulses (ROW_ON ms on, ROW_OFF ms off): Binance pushes miniTicker every 2s no matter what, so the only way to
   use less data is to stay subscribed for a shorter time. Rows refresh about every 5s; the selected coin's chart is never pulsed. */
const ROW_ON = 2400, ROW_OFF = 2600;
let rowsOn = true, rowT = 0;
const wsQ = [];
let wsRetryT = 0, wsTries = 0, wsGot = false, wsQT = 0, wsLast = 0, lastTr = null, trRaf = 0;
/* Streams we need: the selected coin (trades + candle) and, while the tab is visible, the visible rows */
const sharedHost = () => PANE && PaneBridge.host();
export function wanted() {
    const w = new Set(PANE ? [] : [EXCHANGE.stream.contractInfo]); /* Binance pushes a message whenever a contract is added / changed: reload the coin list right away (the main page does it for the panes) */
    // Put chart feeds in the first subscription batch, ahead of alert and watchlist feeds.
    if (!state.wsIdle) {
        if (!window.mcInactive) w.add(EXCHANGE.stream.aggTrade(state.sym));
        w.add(EXCHANGE.stream.kline(state.sym, state.tf));
    }
    /* Other features (the alert engine) add the streams they need; the alert engine keeps its symbols alive even in a background tab */
    appEvents.collect(APP_EVENTS.STREAM_REQUEST, { idle: state.wsIdle }).forEach(stream => w.add(stream));
    if (!PANE) for (const streams of window.MC?.paneStreams?.values() ?? []) for (const stream of streams) w.add(stream);
    if (state.wsIdle)
        return w; /* tab in the background for a while: no live data at all (it is caught up on return) */
    if (!PANE && !document.hidden && rowsOn)
        state.vis.forEach(s => s.s && s.s !== state.sym && w.add(EXCHANGE.stream.miniTicker(s.s))); /* watchlist rows: pulsed, ~1 small message per row every 5s */
    /* no miniTicker for the selected coin: the 250ms kline stream is already the heartbeat */
    return w;
}
/* Control messages go through a small queue: one message per WS_GAP ms, so scrolling the list can never exceed Binance's 10 msg/s limit */
function pump() {
    wsQT = 0;
    if (!state.wsSock || state.wsSock.readyState !== 1) {
        wsQ.length = 0;
        return;
    }
    const wait = wsLast + WS_GAP - Date.now();
    if (wait > 0) {
        wsQT = setTimeout(pump, wait);
        return;
    }
    const m = wsQ.shift();
    if (!m)
        return;
    wsLast = Date.now();
    command(state.wsSock,m);
    m.params.forEach(p => m.method === 'SUBSCRIBE' ? wsSubs.add(p) : wsSubs.delete(p)); /* wsSubs = what has really been sent */
    if (wsQ.length)
        wsQT = setTimeout(pump, WS_GAP);
}
/* Binance allows 1024 streams per connection. When more are wanted (a very long alert list), the overflow goes to extra "shard" sockets that use
   the same frame decoder. A shard keeps `want` (names it should hold) and `sent` (names already subscribed) and reconnects on its own. */
const spillSockets = [];
function disposeShard(shard) {
    clearTimeout(shard.timer); shard.closed = true;
    if (shard.socket) { clearCommands(shard.socket); shard.socket.onclose = shard.socket.onmessage = shard.socket.onopen = null; shard.socket.close(); }
}
/* Sends at most one batch per WS_GAP: UNSUBSCRIBE first (frees slots), then SUBSCRIBE up to WS_BATCH names, and re-arms itself until want == sent. */
function flushShard(s) {
    if (s.timer || s.socket?.readyState !== 1) return;
    const del = [...s.sent].filter(x => !s.want.has(x));
    const batch = (del.length ? del : [...s.want].filter(x => !s.sent.has(x))).slice(0, WS_BATCH);
    if (!batch.length) return;
    command(s.socket,{method:del.length ? 'UNSUBSCRIBE' : 'SUBSCRIBE',params:batch,id:mid++});
    for (const name of batch) { if (del.length) s.sent.delete(name); else s.sent.add(name); }
    s.timer = setTimeout(() => { s.timer = 0; flushShard(s); }, WS_GAP);
}
function connectShard(s) {
    s.timer = 0; if (s.closed) return;
    const sock = s.socket = new WebSocket(WSU_MARKET);
    sock.onopen = () => { s.sent.clear(); flushShard(s); if (s.had) appEvents.emit(APP_EVENTS.STREAM_OPEN,{reconnected:true}); s.had = true; };
    sock.onmessage = e => { const x = frame(sock,e.data); if (!x?.e) return; s.fail = 0; handleMarketFrame(x, Date.now()); };
    sock.onclose = () => { clearCommands(sock); clearTimeout(s.timer); if (!s.closed) s.timer = setTimeout(() => connectShard(s), Math.min(30000, 1000 * 2 ** Math.min(s.fail++,5))); };
}
/* The first 1024 names stay on the main socket; the rest is spread over shards (created or disposed as the count changes). Returns the main socket's share. */
function splitWanted(all) {
    const names = [...all], size = 1024, extra = Math.max(0, Math.ceil(names.length / size) - 1);
    while (spillSockets.length > extra) disposeShard(spillSockets.pop());
    for (let i = 0; i < extra; i++) {
        const want = new Set(names.slice((i+1)*size,(i+2)*size));
        if (spillSockets[i]) { spillSockets[i].want = want; flushShard(spillSockets[i]); }
        else { const s = { want,sent:new Set(),fail:0,timer:0 }; spillSockets.push(s); connectShard(s); }
    }
    return new Set(names.slice(0,size));
}
/* Queues only the SUBSCRIBE / UNSUBSCRIBE difference between what is wanted and what was really sent. The unsent queue is rebuilt on every call,
   so it cannot grow while the user scrolls the list.
*/
export function syncWS() {
    const host = sharedHost();
    if (host?.setPaneStreams) { host.setPaneStreams(PANE, [...wanted()]); return; }
    if (!state.wsSock || state.wsSock.readyState !== 1)
        return;
    const desired=wanted();
    if(unconfirmed.size){for(const name of unconfirmed)if(!desired.has(name))unconfirmed.delete(name);subscriptionNotice();}
    const w = splitWanted(desired);
    const add = [...w].filter(x => !wsSubs.has(x)), del = [...wsSubs].filter(x => !w.has(x));
    wsQ.length = 0;
    if (add.length && wsSubs.size <= 1)
        state.wsLastMsg = Date.now(); /* fresh start after a pause: don't let the watchdog judge the socket by old traffic */
    for (let i = 0; i < del.length; i += WS_BATCH)
        wsQ.push({ method: 'UNSUBSCRIBE', params: del.slice(i, i + WS_BATCH), id: mid++ });
    for (let i = 0; i < add.length; i += WS_BATCH)
        wsQ.push({ method: 'SUBSCRIBE', params: add.slice(i, i + WS_BATCH), id: mid++ });
    if (wsQ.length && !wsQT)
        pump();
}
/* Drop the current socket and open a new one right away (a dead socket can take very long to fire onclose) */
function noteEmptyConnection() {
    wsTries++;
}
function staleFeed(stale) {
    const notice = document.getElementById('feedStale');
    if (notice && notice.hidden !== !stale) notice.hidden = !stale;
}
export function wsReset() {
    staleFeed(true);
    if (state.wsSock?.readyState === 1 && !wsGot) noteEmptyConnection();
    markRecoveryStart();
    if (state.wsSock) {
        state.wsSock.onopen = state.wsSock.onmessage = state.wsSock.onclose = null;
        try {
            state.wsSock.close();
        }
        catch (err) { log.warn('websocket', err); }
    }
    clearTimeout(wsQT);
    wsQT = 0;
    wsQ.length = 0;
    connect();
}
function rowPulse() {
    clearTimeout(rowT); /* never two pulse timers at once */
    rowsOn = !rowsOn;
    syncWS();
    rowT = setTimeout(rowPulse, rowsOn ? ROW_ON : ROW_OFF);
}
if (!PANE) rowT = setTimeout(rowPulse, ROW_ON);
/* Opens the main market socket; ignore events from replaced connections. */
export function connect() {
    if (sharedHost()?.setPaneStreams) { syncWS(); return; }
    while (spillSockets.length) disposeShard(spillSockets.pop());
    clearTimeout(wsRetryT); /* never two sockets: a pending reconnect timer and a watchdog reset must not both open one */
    wsRetryT = 0;
    if (state.wsSock) {
        state.wsSock.onopen = state.wsSock.onmessage = state.wsSock.onclose = null;
        try { state.wsSock.close(); } catch (err) { log.warn('websocket', err); }
    }
    const socket = state.wsSock = new WebSocket(WSU_MARKET);
    wsGot = false;
    /* on reconnect, fill any candles / prices missed while offline */
    state.wsSock.onopen = () => {
        if (state.wsSock !== socket) return;
        wsSubs = new Set();
        wsQ.length = 0;
        wsLast = 0;
        state.wsLastMsg = state.chartFeedAt = Date.now();
        syncWS();
        appEvents.emit(APP_EVENTS.STREAM_OPEN, { reconnected: hadWS }); /* the alert engine reloads its candle history after a drop */
        if (!PANE) window.MC?.feedOpened?.(hadWS);
        if (hadWS && !state.wsIdle) {
            catchUp(true);
            refresh(false, true);
        }
        hadWS = true;
    };
    state.wsSock.onclose = () => {
        clearCommands(socket);
        if (state.wsSock !== socket) return;
        staleFeed(true);
        markRecoveryStart();
        clearTimeout(wsQT);
        wsQT = 0;
        wsQ.length = 0;
        /* Back off after empty connections without switching to the incompatible public route. */
        if (!wsGot) noteEmptyConnection();
        wsRetryT = setTimeout(connect, wsGot ? 1000 : Math.min(8000, 1000 * 2 ** (wsTries - 1))); /* back-off while offline */
    };
    state.wsSock.onmessage = e => {
        if (state.wsSock !== socket) return;
        const x = frame(socket,e.data);
        if (!x || !['aggTrade', '24hrMiniTicker', 'contractInfo', 'kline'].includes(x.e)) return;
        const now = Date.now();
        state.wsLastMsg = now; // Transport health: an illiquid symbol alone is not grounds for reconnecting.
        if (x.s === state.sym && (x.e === 'aggTrade' || x.k?.i === state.tf)) {
            state.chartFeedAt = now; staleFeed(false);
        }
        wsGot = true;
        wsTries = 0;
        handleMarketFrame(x, now);
    };
}
/* Routes one decoded frame to its single consumer: aggTrade (selected coin: live candle + row price), 24hrMiniTicker (watchlist row prices),
   kline (official OHLC and volume of the selected symbol/timeframe; every kline is also broadcast to the alert engine), contractInfo (a listing
   changed: reload the coin list, debounced 4s).
*/
export function handleMarketFrame(x, receivedAt) {
        if (!PANE && window.MC?.paneStreams?.size && (x?.e === 'aggTrade' || x?.e === 'kline')) {
            const stream = x.e === 'aggTrade' ? EXCHANGE.stream.aggTrade(x.s) : EXCHANGE.stream.kline(x.s,x.k.i);
            window.MC.routeFrame(stream,x,receivedAt);
        }
        if (!x)
            return; /* malformed or empty frame: ignore it, the next one is fine */
        /* Indicator alerts own their candle history per symbol/timeframe, so every kline is offered to them, the chart's own pair included. */
        if (x.e === 'kline') appEvents.emit(APP_EVENTS.KLINE, { symbol: x.s, interval: x.k.i, kline: x.k });
        if (x.e === 'aggTrade') { /* selected coin only */
            const s = state.map[x.s];
            appEvents.emit(APP_EVENTS.PRICE, { symbol: x.s, price: +x.p });
            if (s && x.p !== s.p) {
                s.d = +x.p > +s.p ? 'up' : +x.p < +s.p ? 'dn' : s.d;
                s.p = x.p;
                s.t = receivedAt; /* a REST list that arrives later must not overwrite this newer price with an older one */
                s.c = calc(s);
                appEvents.emit(APP_EVENTS.WATCHLIST_REPAINT);
            }
            if (x.s === state.sym)
                liveTrade(x);
        }
        else if (x.e === '24hrMiniTicker') { /* watchlist rows */
            const s = state.map[x.s];
            appEvents.emit(APP_EVENTS.PRICE, { symbol: x.s, price: +x.c }); /* before the early returns: an alert symbol may be neither visible nor selected */
            if (!s || (x.s === state.sym && !state.wsIdle) || x.c === s.p)
                return; /* the selected coin is driven by aggTrade (newer than this 2s snapshot) */
            s.d = +x.c > +s.p ? 'up' : +x.c < +s.p ? 'dn' : s.d;
            s.p = x.c;
            s.t = receivedAt;
            s.c = calc(s);
            appEvents.emit(APP_EVENTS.WATCHLIST_REPAINT);
        }
        else if (x.e === 'contractInfo') {
            clearTimeout(ciT);
            ciT = setTimeout(() => refresh(false, true), 4000);
        }
        else if (x.e === 'kline' && x.s === state.sym && x.k.i === state.tf) {
            const k = x.k, b = bar(k);
            state.skew = x.E - Date.now();
            state.skewOk = true; /* server-vs-local clock offset for an accurate countdown */
            /* the kline snapshot (every 250ms) can be older than a trade we already drew: keep the newer price */
            if (!k.x && lastTr && lastTr.s === x.s && lastTr.E > x.E && lastTr.T >= k.t && lastTr.T <= k.T) {
                b.close = lastTr.p;
                b.high = Math.max(b.high, lastTr.p);
                b.low = Math.min(b.low, lastTr.p);
            }
            state.lastClose = b.close;
            state.lastUp = b.close >= b.open;
            state.closeAt = k.T + 1;
            if (state.data.length) {
                applyBar(b);
                features.indicators && features.indicators.tick();
            }
            else
                state.pend = b; /* history not loaded yet -> keep it */
        }
}
/* ---------- Trade-driven candle: the forming candle follows every trade (100ms) instead of waiting for the 250ms kline ----------
   Work is coalesced to one chart update per animation frame. Volume and the official OHLC still come from the kline stream. */
function liveTrade(x) {
    const p = +x.p;
    if (!(p > 0))
        return;
    lastTr = { p, E: x.E, T: x.T, s: x.s };
    if (!trRaf)
        trRaf = requestAnimationFrame(flushTrade);
}
function flushTrade() {
    trRaf = 0;
    const t = lastTr, n = state.data.length;
    if (!t || !n || t.s !== state.sym || state.curKey !== state.sym + '|' + state.tf || (features.replay && features.replay.on()))
        return;
    const l = state.data[n - 1];
    if (t.T < l.time * 1000 || (state.closeAt && t.T >= state.closeAt))
        return; /* trade belongs to another candle: the kline stream / rollover creates that one */
    const hi = Math.max(l.high, t.p), lo = Math.min(l.low, t.p);
    if (l.close === t.p && l.high === hi && l.low === lo)
        return;
    const b = Object.assign({}, l, { close: t.p, high: hi, low: lo });
    state.lastClose = b.close;
    state.lastUp = b.close >= b.open;
    applyBar(b);
    features.indicators && features.indicators.tick();
}

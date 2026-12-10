import { log } from './bootstrap.js';

/* ---------- Application event hub ----------
   A tiny synchronous publish/subscribe used where one feature has to tell another something without knowing its functions
   (for example the market-data stream tells the alert engine about prices). Publishers and subscribers only share the event
   NAMES below, so a feature can be moved or replaced without editing its neighbours.
   - on(name, handler) -> off()     handlers run synchronously, in subscription order
   - emit(name, payload)            a throwing handler is logged and never stops the others or the publisher
   - collect(name, payload) -> []   asks every handler for a list and concatenates the answers (e.g. "which streams do you need?") */
const APP_EVENTS = Object.freeze({
    PRICE: 'market:price', /* { symbol, price } a trade or mini-ticker price arrived */
    KLINE: 'market:kline', /* { symbol, interval, kline } a raw exchange kline (candle) update arrived */
    STREAM_OPEN: 'market:stream-open', /* { reconnected } the live connection (re)opened */
    STREAMS_CHANGED: 'market:streams-changed', /* a feature's stream needs changed: re-subscribe */
    STREAM_REQUEST: 'market:stream-request', /* collect({ idle }) -> stream names the feature needs (see EXCHANGE.stream) */
    SYMBOL_OPEN: 'ui:symbol-open', /* { symbol } a feature wants to open a symbol (chart + watchlist respond) */
    WATCHLIST_REFRESH: 'watchlist:refresh', /* ask watchlist to rebuild its view and schedule update (data features emit this) */
    WATCHLIST_REPAINT: 'watchlist:repaint', /* cheap: redraw visible rows (price ticks, active-symbol change) */
    HEADER_UPDATED: 'chart:header-updated', /* the selected symbol's header was redrawn (alerts re-sync their chart lines) */
    CANDLE_ROLLOVER_DUE: 'chart:rollover-due', /* the open candle just closed: data draws the flat next candle */
    PANE_REFRESH: 'multichart:refresh', /* a pane should take its coin table from the main page */
    TIMEFRAME_CHANGED: 'ui:timeframe-changed', /* { tf } the user picked another timeframe (data resets + reloads) */
    APP_START: 'app:start', /* emitted once at startup; features that need init work (load data, connect) listen here */
    MODAL_PANEL_OPENED: 'ui:modal-panel-opened', /* { panelType } a modal panel (alert/indicator/drawing) opened; others should close */
});
/* Implementation: Map<eventName, handler[]>. run() walks a COPY of the list, so a handler that unsubscribes itself (or adds another
   subscriber) while the event is being delivered cannot make a neighbour run twice or get skipped. Each call is wrapped in its own
   try/catch: one broken feature must not stop the market-data stream or the other subscribers.
*/
const appEvents = (() => {
    const handlers = new Map();
    const handlersOf = name => { let list = handlers.get(name); if (!list) handlers.set(name, list = []); return list; };
    const run = (name, payload, onResult) => {
        for (const handler of [...handlersOf(name)]) {
            try { onResult(handler(payload)); }
            catch (err) { log.warn('event:' + name, err); }
        }
    };
    return {
        on(name, handler) {
            handlersOf(name).push(handler);
            return () => { const list = handlersOf(name), index = list.indexOf(handler); if (index >= 0) list.splice(index, 1); };
        },
        emit(name, payload) { run(name, payload, () => { }); },
        collect(name, payload) {
            const answers = [];
            run(name, payload, result => { if (Array.isArray(result)) answers.push(...result); });
            return answers;
        },
    };
})();

export { APP_EVENTS, appEvents };

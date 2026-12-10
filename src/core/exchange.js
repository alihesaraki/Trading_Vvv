import { API } from './bootstrap.js';

/* ---------- Exchange adapter (Binance USD-M Futures) ----------
   The ONE place that knows Binance's REST paths, stream names and frame envelope. Everything else asks this object, so a change
   of exchange or API version is edited here. It builds URLs and names only: it does no network I/O and keeps no state.
   Payload fields (raw kline arrays, `x.e` / `x.k` objects) are still read by their consumers; normalising them is the next step.
   API (the host) comes from core/bootstrap.js and is read at call time. */
export const EXCHANGE = Object.freeze({
    /* candles: startTime / endTime are milliseconds; parameter order is kept stable so URLs stay identical to the old inline ones */
    klinesUrl({ symbol, interval, limit, startTime, endTime }) {
        let url = `${API}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}`;
        if (startTime != null) url += `&startTime=${startTime}`;
        url += `&limit=${limit}`;
        if (endTime != null) url += `&endTime=${endTime}`;
        return url;
    },
    tickerPricesUrl: () => `${API}/fapi/v2/ticker/price`,
    ticker24hUrl: () => `${API}/fapi/v1/ticker/24hr`,
    /* stream names for SUBSCRIBE / UNSUBSCRIBE */
    stream: Object.freeze({
        aggTrade: symbol => symbol.toLowerCase() + '@aggTrade',
        kline: (symbol, interval) => `${symbol.toLowerCase()}@kline_${interval}`,
        miniTicker: symbol => symbol.toLowerCase() + '@miniTicker',
        contractInfo: '!contractInfo',
    }),
    /* combined-stream frame text -> its `data` object, or null for a malformed / empty frame */
    parseFrame(text) {
        try { return JSON.parse(text).data || null; }
        catch (_) { return null; }
    },
});

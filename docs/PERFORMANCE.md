# Performance notes

## Current design

- Source fragments are concatenated into four browser-facing files, so there is no request per fragment. Chart history and the live socket start without waiting for the 24h ticker list.
- The watchlist is virtualised and its stream subscriptions are throttled.
- Indicators share one registry and engine; drawings share coordinate and primitive helpers and refresh their overlay only when the chart-view signature changes.
- `dist/*` is readable concatenation; `npm run build` also writes minified copies to `dist/min/` (app 215 KB, indicators 62 KB, drawings 81 KB, style 86 KB), which `index.html` and `assets/js/loader.js` load (the loader must point at `dist/min/`; the readable `dist/*` is only for debugging, and CI fails if it is stale: run `npm run build` after every change in `src/`).

No browser profile or before/after benchmark exists, so **no numeric performance claim is made**. Profile with representative live charts and watchlist sizes before optimising.

## Profiling targets

- Chart update frequency under active WebSocket traffic.
- Drawing overlay refresh while panning, zooming, resizing and receiving live candles.
- Indicator recalculation on history changes and symbol/timeframe switches.
- Watchlist DOM updates and drag & drop.
- Startup cost and script size; four chart instances in the 4-chart layout.

## Network data usage

- Binance REST requests are paced client-side by a weight bucket (`core/http.js`): burst 600, refill 30 weight/s, against Binance's 2400/min limit.

- The full `/ticker/24hr` list is refreshed every 10 min while the WebSocket is live (60 s only when it is down); tab-switch and reconnect refreshes are throttled to one per 45 s.
- After 30 s in a background tab every stream is unsubscribed; on return the chart catches up with a small `startTime` kline request.
- Daily-open progress is saved while loading, and coins with no candle today are not re-requested on every refresh.

## Older candles

- Scrolling left loads a batch of 3 pages x 1500 candles, requested in parallel (each page ends where the previous one should start; overlaps from market gaps are merged by open time, the monthly interval uses one page). A batch is requested while at least 1500 candles (or a whole screen when zoomed out) are still off-screen. Once it is applied the next batch is requested straight away and kept in memory, so the following scroll is usually instant. The prefetch is keyed by symbol, timeframe and first loaded candle and dropped on any error. Cost: weight 30 per batch (burst budget in `core/http.js`).
- The first batch is also fetched 0.7 s after a chart has loaded (`prefetchOlder()`), except in a background tab, with the browser's data-saver on or on a 2g/3g link (there it loads only when the user scrolls left), without touching the chart, so even the first scroll to the left finds it in memory. (The range event cannot do this: the initial fit is ignored on purpose.)
- If one page of a batch fails, the unbroken run of good pages next to the loaded candles is still applied (never across a hole) and the next batch continues from there. After a load the view is checked again: when it is still near the new left edge (zoomed far out), the next load starts at once instead of waiting for another scroll.

## Coin list

- `assets/js/early-fetch.js` is the first script the page runs: it starts the small price list and the full 24h list before the bundles have downloaded, and `core/http.js` hands each reply to the first caller asking for the same URL (once, while younger than 30 s; any failure falls back to a normal request). The small price list is no longer delayed behind the big one.
- Daily opens (Chg%) are fetched with 56 parallel requests (the HTTP layer allows 64 per host), rows that are on screen first (re-checked before every request, so scrolling re-prioritises the queue), and start as soon as a symbol list exists (cached directory or the small price list) instead of after the 24h download; a rate-limit or network failure retries after 6 s, 12 s, 24 s and so on.
- Every USDT perpetual is listed, including non-ASCII names. Dated futures (`_` in the symbol), USDC contracts and the hidden coins are skipped; delisted contracts are removed on each refresh.
- The `!contractInfo` stream triggers a coin-list reload a few seconds after Binance adds or changes a contract.
- `coinStats()` in the browser console shows how many contracts Binance returned versus how many are shown.

## Live price speed (WebSocket)

Binance USDⓈ-M update speeds: `@miniTicker` 2 s, `@kline_<tf>` 250 ms, `@aggTrade` 100 ms. `exchange.js` describes the streams.

- Only the selected chart coin uses `@aggTrade`. Watchlist rows use `@miniTicker`, subscribed in pulses (2.4 s on / 2.6 s off, so rows refresh about every 5 s) because Binance's push rate cannot be slowed server-side. The chart coin's streams are never pulsed; its 250 ms `@kline` stream is the heartbeat.
- The forming candle also follows each trade (one chart update per animation frame); the kline still supplies volume and the official OHLC, and an older kline snapshot never moves the price backwards.
- Connects to `wss://fstream.binance.com/market/stream` and falls back to the legacy `/stream` URL if the new one never delivers data twice in a row.
- Binance limits: 10 incoming messages per second per connection (over the limit means disconnect, repeated means an IP ban) and 1024 streams. SUBSCRIBE / UNSUBSCRIBE are batched (60 streams per message) and sent through a queue at most every 260 ms; the unsent queue is rebuilt on every list scroll so it never grows.
- A dead socket is replaced immediately instead of waiting for `onclose`. A REST 24h list never overwrites a price that arrived over the socket in the last 5 s.
- Alerts keep their own kline streams for indicator alerts (see [ALERTS.md](ALERTS.md)).

## Multi-chart data use

Each extra chart is a full chart: its own candle download (250+ candles) and its own `kline` stream (about 250 ms). Only the **active** chart keeps the extra 100 ms `aggTrade` stream, which roughly halves the others' live traffic. Extra charts download no coin list, daily opens or market caps; they reuse the main page's.

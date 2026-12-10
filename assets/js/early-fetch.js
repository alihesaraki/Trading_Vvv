/* Early coin-list download.
   The app starts only after the loader has opened local storage and downloaded + parsed three bundles, so its first request used to leave
   several hundred milliseconds after the page began loading. This tiny script (it is the first thing the page runs) sends the two
   coin-list requests at once; core/http.js hands the reply to the first caller that asks for the same URL (see takeEarly there).
   Nothing here is required: if a request fails, is too old or the URL does not match, the app downloads the list itself as before.
   The URLs must stay identical to EXCHANGE.ticker24hUrl / tickerPricesUrl in src/core/exchange.js and API in src/core/bootstrap.js. */
(function () {
  'use strict';
  /* extra charts (iframes with ?pane=N) take their coin list from the main page and never download one */
  if (/[?&]pane=[1-3](?:&|$)/.test(location.search) || typeof fetch !== 'function') return;
  var API = 'https://fapi.binance.com';
  var early = Object.create(null);
  function start(path) {
    var url = API + path;
    var request = fetch(url).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    }).then(function (rows) {
      if (!Array.isArray(rows)) throw new Error('unexpected reply'); /* an error object is left to the normal request, which reports it properly */
      return rows;
    });
    request.catch(function () { /* the app repeats a failed request itself; this only keeps the rejection from being reported as unhandled */ });
    early[url] = { startedAt: Date.now(), request: request };
  }
  /* small price list first: it is about a sixth of the size and unlocks the prices; the full 24h list follows with volumes */
  start('/fapi/v2/ticker/price');
  start('/fapi/v1/ticker/24hr');
  window.__earlyFetch = early;
})();

/* Loads Lightweight Charts, then the app bundles in order (they need the library at start-up).
   Sources are tried in turn: the copy hosted with the site first, then public CDNs, so one blocked CDN no longer breaks the page. */
(function () {
  var LIB = [
    'assets/vendor/lightweight-charts.standalone.production.js',
    'https://cdn.jsdelivr.net/npm/lightweight-charts@5.3.0/dist/lightweight-charts.standalone.production.js',
    'https://cdnjs.cloudflare.com/ajax/libs/lightweight-charts/5.3.0/lightweight-charts.standalone.production.js',
    'https://unpkg.com/lightweight-charts@5.3.0/dist/lightweight-charts.standalone.production.js'
  ];
  var APP = ['dist/min/app.js'];
  /* Remote fallbacks must be byte-identical to the vendored 5.3.0 file (Subresource Integrity); a CDN copy that differs is rejected and the next source is tried.
     Regenerate with: openssl dgst -sha384 -binary assets/vendor/lightweight-charts.standalone.production.js | openssl base64 -A */
  var LIB_INTEGRITY = 'sha384-qGyrXqhWsMe1Lr86L5fJi0yolgjPNWh66KdDZpqJs28GQzwhNfqrIi26VP6NJ0EP';
  function load(src, ok, fail, independent) {
    var s = document.createElement('script');
    s.src = src;
    /* A pending optional script must not occupy the ordered script queue. */
    s.async = !!independent;
    if (/^https:/.test(src) && src.indexOf('lightweight-charts') >= 0) { s.integrity = LIB_INTEGRITY; s.crossOrigin = 'anonymous'; }
    s.onload = ok;
    s.onerror = function () { s.remove(); fail(); };
    document.head.appendChild(s);
  }
  /* Load bundles serially; a failed bundle stops startup instead of running a partially initialized app. */
  function app(i) {
    if (i >= APP.length) return;
    load(APP[i], function () { app(i + 1); }, function () { showErr('App failed to load. Reload the page.'); });
  }
  function showErr(msg) {
    var e = document.getElementById('libErr');
    if (!e) return;
    if (msg) e.firstChild.nodeValue = msg;
    e.hidden = false;
    e.style.display = 'flex';
  }
  function lib(i) {
    if (window.LightweightCharts) return app(0);
    if (i >= LIB.length) return showErr();
    load(LIB[i], function () { window.LightweightCharts ? app(0) : lib(i + 1); }, function () { lib(i + 1); });
  }
  /* IndexedDB (assets/js/alert-database.js) is an optional storage layer, never a precondition for starting. Whatever goes wrong with it
     (script blocked, no IndexedDB or Web Locks, private mode, a hung open, a database the browser cleared) the app still starts and keeps alerts
     in localStorage, the same path browsers without IndexedDB already use. `window.alertStorageStatus` tells the alert UI to say so. */
  var ALERT_DB_TIMEOUT_MS = 6000, started = false;
  var abort = typeof AbortController === 'function' ? new AbortController() : { signal: undefined, abort: function () {} };
  var timer = setTimeout(function () { abort.abort(); startApp('timeout'); }, ALERT_DB_TIMEOUT_MS);
  function startApp(fallbackReason) {
    if (started) return;
    started = true;
    clearTimeout(timer);
    if (fallbackReason) window.alertStorageStatus = { mode: 'fallback', reason: fallbackReason };
    lib(0);
  }
  function openAlertStore() {
    if (started) return; // Ignore a storage script that arrives after fallback.
    var opening;
    try { opening = Promise.resolve(window.openLocalAlertDB({ signal: abort.signal })); } catch (err) { opening = Promise.reject(err); }
    opening.then(function () { startApp(); }, function (err) {
      abort.abort();
      startApp(err && err.code ? err.code : 'unavailable');
    });
  }
  load('assets/js/alert-database.js', openAlertStore, function () { startApp('script-failed'); }, true);
})();

/* global activeAlerts, alertLogEntries, alertFireListeners, appEvents, APP_EVENTS, removeAlert, addAlert, sym, series, chart, data, pauseAlert, resumeAlert, updateAlert, duplicateAlert, restoreAlertSnapshots, commitAlertEntries, fireAlert, alertNow, reloadAlertsFromStorage, setBars, IND, openBgSet */
/**
 * Browser smoke test (Playwright + Chrome, Binance mocked, no real network).
 *
 * Why: unit tests cannot prove that the generated bundles boot together in a real browser. This is the
 * safety net for architecture refactors: it covers boot, live ticks, a price alert firing, the cross-bundle
 * drawings<->alerts API, and multi-chart pane wiring (main page <-> iframe).
 *
 * Run:  npm run test:e2e:smoke        (Playwright + Chrome are auto-detected, see docs/TESTING.md)
 * Env:  CHROME_PATH   path of the browser binary (default: playwright's own channel "chrome")
 *       APP_ROOT      directory to serve (default: the repository root)
 * Exit code is 0 only when every check passed.
 */

const path = require('path');
const { launchBrowser } = require('./browser.cjs');
const http = require('http');
const fs = require('fs');

const APP_ROOT = process.env.APP_ROOT || path.resolve(__dirname, '..', '..');
const CORS_HEADERS = { 'access-control-allow-origin': '*' };
const INTERVAL_SECONDS = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800, '1M': 2592000 };
const MOCK_SYMBOLS = { BTCUSDT: 100000.0, ETHUSDT: 3500.0, SOLUSDT: 200.0, BNBUSDT: 700.0, XRPUSDT: 2.5, DOGEUSDT: 0.4 };

const results = [];

function check(name, condition, detail = '') {
  results.push([name, Boolean(condition), detail]);
  console.log((condition ? 'PASS ' : 'FAIL ') + name + (!condition && detail ? `  [${detail}]` : ''));
}

async function serveRepository() {
  const instrumented = (await require('esbuild').build({entryPoints:[path.join(__dirname,'smoke-entry.mjs')],bundle:true,minify:true,write:false})).outputFiles[0].contents;
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (urlPath === '/dist/min/app.js') { res.writeHead(200, {'Content-Type':'text/javascript'}); return res.end(instrumented); }
      let filePath = path.join(APP_ROOT, urlPath === '/' ? '/index.html' : urlPath);
      const extname = path.extname(filePath);
      const contentTypes = {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.json': 'application/json',
        '.png': 'image/png',
        '.jpg': 'image/jpg',
        '.svg': 'image/svg+xml',
      };
      const contentType = contentTypes[extname] || 'text/plain';

      fs.readFile(filePath, (error, content) => {
        if (error) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('404 Not Found');
        } else {
          res.writeHead(200, { 'Content-Type': contentType, ...CORS_HEADERS });
          res.end(content, 'utf-8');
        }
      });
    });

    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function buildKlines(interval, limit, endMs = null, startMs = null) {
  const stepMs = (INTERVAL_SECONDS[interval] || 3600) * 1000;
  const lastOpen = Math.floor((endMs || Date.now()) / stepMs) * stepMs;
  let firstOpen = lastOpen - (limit - 1) * stepMs;
  if (startMs !== null) {
    firstOpen = Math.floor((startMs + stepMs - 1) / stepMs) * stepMs;
    limit = Math.max(0, Math.min(limit, Math.floor((lastOpen - firstOpen) / stepMs) + 1));
  }
  const rows = [];
  for (let index = 0; index < limit; index++) {
    const openTime = firstOpen + index * stepMs;
    const base = 100000 + ((openTime / stepMs) % 20) * 10;
    rows.push([openTime, String(base), String(base + 30), String(base - 30), String(base + 5), '10.5',
      openTime + stepMs - 1, '1000000', 100, '5', '500000', '0']);
  }
  return rows;
}

function buildTickers() {
  return Object.entries(MOCK_SYMBOLS).map(([symbol, price], index) => ({
    symbol,
    lastPrice: price < 10 ? price.toFixed(4).replace(/\.?0+$/, '') : price.toFixed(2),
    priceChangePercent: '1.2',
    quoteVolume: String(1e9 - index * 1e6)
  }));
}

async function installNetworkMocks(page, sockets) {
  // Only the local test server has this synthetic session; never contact Supabase.
  await page.route('http://127.0.0.1:*/auth/session', route => route.fulfill({json:{uid:'e2e', remaining:3600000}}));
  await page.route('https://fapi.binance.com/**', (route) => {
    const url = route.request().url();
    if (url.includes('/fapi/v1/ticker/24hr')) {
      return route.fulfill({ status: 200, contentType: 'application/json', headers: CORS_HEADERS, body: JSON.stringify(buildTickers()) });
    }
    if (url.includes('/fapi/v1/klines')) {
      const params = new URL(url).searchParams;
      const limit = Math.min(parseInt(params.get('limit') || '250'), 1500);
      const endMs = params.has('endTime') ? parseInt(params.get('endTime')) : null;
      const startMs = params.has('startTime') ? parseInt(params.get('startTime')) : null;
      return route.fulfill({ status: 200, contentType: 'application/json', headers: CORS_HEADERS, body: JSON.stringify(buildKlines(params.get('interval') || '1h', limit, endMs, startMs)) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', headers: CORS_HEADERS, body: JSON.stringify([]) });
  });

  await page.route('https://api.coingecko.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: CORS_HEADERS, body: '[]' }));

  await page.routeWebSocket(/^wss:\/\/fstream\.binance\.com\//, (ws) => {
    sockets.push(ws);
    ws.onMessage(() => {}); // Accept SUBSCRIBE/UNSUBSCRIBE frames
  });
}

function pushStream(sockets, payload) {
  const frame = JSON.stringify({ stream: 'mock', data: payload });
  for (const webSocket of sockets) {
    webSocket.send(frame);
  }
}

function aggTrade(symbol, price) {
  const now = Date.now();
  return { e: 'aggTrade', s: symbol, p: String(price), E: now, T: now };
}

async function waitFor(predicate, timeoutS = 15.0) {
  const deadline = Date.now() + timeoutS * 1000;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise(r => setTimeout(r, 100));
  }
  return false;
}

async function openApp(browser, baseUrl, query = '') {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  const errors = [], sockets = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await installNetworkMocks(page, sockets);
  await page.goto(`${baseUrl}/index.html${query}`);
  return { context, page, errors, sockets };
}

async function runMainPageChecks(browser, baseUrl) {
  const { context, page, errors, sockets } = await openApp(browser, baseUrl);
  
  const booted = await waitFor(async () => await page.evaluate("typeof map !== 'undefined' && !!map.BTCUSDT && !!document.querySelector('#chart canvas')"));
  check('boot: chart canvas rendered and coin table loaded', booted);
  
  check('boot: watchlist rows rendered', await waitFor(async () => await page.locator('.row').count() >= 3), `rows=${await page.locator('.row').count()}`);
  check('boot: all three bundles initialised (IND, DR, TVDR)', await page.evaluate("!!(window.IND && window.DR && window.TVDR)"));
  check('boot: no uncaught page errors', !errors.length, errors.slice(0, 3).join('; '));

  await waitFor(async () => sockets.length > 0);
  check('live: websocket connected', sockets.length > 0);
  
  const symbol = await page.evaluate('sym');
  pushStream(sockets, aggTrade(symbol, 100123.45));
  check('live: aggTrade updates the coin table', await waitFor(async () => await page.evaluate(`map['${symbol}'].p`) === '100123.45'));

  check('bridge: drawings<->alerts API present',
    await page.evaluate("['openAlertForDrawing','canAlertOnDrawing','hasDrawingAlert','toggleDrawingAlert'].every(n => typeof window[n] === 'function')"));

  const lastPrice = parseFloat(await page.evaluate(`map['${symbol}'].p`));
  const target = Math.round(lastPrice * 1.01 * 100) / 100;
  const created = await page.evaluate(`addAlert('${symbol}', ${target})`);
  check('alert: price alert created', created.ok === true, JSON.stringify(created).slice(0, 120));
  check('alert: one active alert', await page.evaluate('activeAlerts().length') === 1);
  
  const lifecycle = await page.evaluate(() => {
    const id = activeAlerts()[0].id;
    const ok = pauseAlert(id).ok && !activeAlerts().some(a => a.id === id) && resumeAlert(id).ok && updateAlert(id, {title:'Regression'}).ok && duplicateAlert(id).ok;
    const copy = activeAlerts().find(a => a.id !== id);
    if (!copy || copy.title !== 'Regression') return false;
    const snap = structuredClone(copy);
    if (!removeAlert(copy.id).ok) return false;
    const undo = restoreAlertSnapshots([snap,snap]);
    return ok && undo.restored === 1 && activeAlerts().length === 2 && removeAlert(copy.id).ok && activeAlerts().length === 1;
  });
  check('alert: pause, resume, edit, duplicate, remove and duplicate-safe undo', lifecycle);
  const failedSave = await page.evaluate(({ symbol, target }) => {
    const original = Storage.prototype.setItem;
    const logKey = (window.tradingScope || '') + 'alertLog';
    const stored = () => JSON.stringify([window.browserAlertRecords?.get() ?? localStorage.getItem((window.tradingScope || '') + 'alerts'), localStorage.getItem(logKey)]);
    const snapshot = stored();
    let attempts = 0, notifications = 0;
    const listener = () => notifications++;
    alertFireListeners.push(listener);
    try {
      Storage.prototype.setItem = function(k, v) {
        if (k === logKey) { attempts++; throw new DOMException('test quota', 'QuotaExceededError'); }
        return original.call(this, k, v);
      };
      const a = activeAlerts()[0];
      commitAlertEntries([fireAlert(a, target + 1, Date.now())]);
      return attempts > 0 && notifications === 0 && stored() === snapshot &&
        activeAlerts().some(x => x.id === a.id && x.s === symbol) && alertLogEntries().length === 0;
    } finally {
      Storage.prototype.setItem = original;
      alertFireListeners.splice(alertFireListeners.indexOf(listener), 1);
    }
  }, { symbol, target });
  check('alert: refused log write rolls back storage and memory without announcing', failedSave);
  pushStream(sockets, aggTrade(symbol, Math.round(target * 1.002 * 100) / 100));
  const fired = await waitFor(async () => await page.evaluate('activeAlerts().length') === 0);
  check('alert: crossing tick fires the alert (websocket -> alert engine)', fired);
  check('alert: page still error-free after firing', !errors.length, errors.slice(0, 3).join('; '));

  const firstMinute = Math.ceil(await page.evaluate('alertNow()') / 60000) * 60000 + 60000;
  const minute = firstMinute + 499 * 60000;
  const level = target * 2;
  let firstPageSeen = false;
  const gapRoute = '**/klines?*startTime=*';
  await page.route(gapRoute, route => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get('symbol') === symbol && Number(q.get('startTime')) === firstMinute && Number(q.get('endTime')) === minute-1) {
      firstPageSeen = true;
      return route.fulfill({json:Array.from({length:499}, (_, i) => { const t = firstMinute+i*60000; return [t,level-2,level-1,level-3,level-2,0,t+59999]; }), headers:CORS_HEADERS});
    }
    if (q.get('symbol') !== symbol || Number(q.get('startTime')) !== minute) return route.fallback();
    return route.fulfill({json:[[minute,level-2,level+1,level-3,level-1,0,minute+59999]],headers:CORS_HEADERS});
  });
  const clockOffset = await page.evaluate(() => alertNow() - Date.now());
  await page.clock.setFixedTime(new Date(firstMinute - clockOffset));
  const beforeGap = await page.evaluate(({symbol,level}) => {
    addAlert(symbol, level, {condition:'crossing',trigger:'once'});
    return alertLogEntries().length;
  }, {symbol,level});
  await page.clock.setFixedTime(new Date(minute + 120000 - clockOffset));
  await page.evaluate(() => appEvents.emit(APP_EVENTS.STREAM_OPEN, {reconnected:true}));
  const recovered = await waitFor(() => page.evaluate(n => alertLogEntries().length === n+1, beforeGap));
  const recoveredOnce = recovered && await page.evaluate(({symbol,level,minute,n}) => {
    reloadAlertsFromStorage();
    appEvents.emit(APP_EVENTS.STREAM_OPEN, {reconnected:true});
    appEvents.emit(APP_EVENTS.KLINE,{symbol,interval:'1m',kline:{x:true,t:minute,T:minute+59999,o:level-2,h:level+1,l:level-3,c:level-1}});
    return alertLogEntries().length === n+1 && !activeAlerts().some(x => x.s === symbol);
  },{symbol,level,minute,n:beforeGap});
  await page.unroute(gapRoute);
  check('price recovery: second-page wick logged once across REST replay, storage reload and WS overlap', firstPageSeen && recoveredOnce);

  // While the tab is idle no row streams are subscribed, but a pending alert's symbol must stay live (alert engine -> stream layer).
  const otherSymbol = symbol !== 'ETHUSDT' ? 'ETHUSDT' : 'SOLUSDT';
  await page.evaluate(`addAlert('${otherSymbol}', ${MOCK_SYMBOLS[otherSymbol] * 2})`);
  await page.evaluate('wsIdle = true');
  const idleStreams = await page.evaluate('[...wanted()]');
  await page.evaluate('wsIdle = false');
  check('alert: an idle tab still subscribes the alert symbol\'s stream and drops the row streams',
    idleStreams.includes(`${otherSymbol.toLowerCase()}@miniTicker`) && !idleStreams.some(name => name.startsWith(symbol.toLowerCase())),
    JSON.stringify(idleStreams));
  
  await context.close();
}

async function runDrawingsChecks(browser, baseUrl) {
  const { context, page, errors } = await openApp(browser, baseUrl);
  await waitFor(async () => await page.evaluate("!!(window.DR && DR.ctl && DR.store && document.querySelector('#chart canvas'))"), 25);
  const types = () => page.evaluate('DR.store.items.map(d => d.type)');

  await page.evaluate("DR.ctl.setTool('hline')");
  await clickChart(page, 0.4, 0.5);
  check('drawings: hline placed by clicking the chart', JSON.stringify(await types()) === '["hline"]');
  check('drawings: hline is alertable via the bridge', await page.evaluate('canAlertOnDrawing(DR.store.items[0])') === true);

  await page.evaluate("DR.ctl.setTool('trend')");
  await clickChart(page, 0.3, 0.3);
  await clickChart(page, 0.6, 0.6);
  check('drawings: two-click trend line completes', JSON.stringify(await types()) === '["hline","trend"]');

  await page.evaluate('DR.store.doUndo()');
  check('drawings: undo removes the last drawing', JSON.stringify(await types()) === '["hline"]');
  await page.evaluate('DR.store.doRedo()');
  check('drawings: redo restores it', JSON.stringify(await types()) === '["hline","trend"]');

  await page.evaluate('DR.store.remove(DR.store.items[0].id)');
  check('drawings: remove deletes one drawing', JSON.stringify(await types()) === '["trend"]');
  check('drawings: no uncaught page errors', !errors.length, errors.slice(0, 3).join('; '));
  await context.close();
}

async function runMultichartChecks(browser, baseUrl) {
  const { context, page, errors, sockets } = await openApp(browser, baseUrl);
  
  await waitFor(async () => await page.evaluate("typeof MC !== 'undefined' && !!window.DR && !!window.DRX && !!map.BTCUSDT"));
  await page.evaluate("MC.apply('2v')");
  const twoCharts = await waitFor(async () => await page.evaluate("MC.count() === 2 && !!MC.frame(1) && !!MC.frame(1).MCP && !!MC.frame(1).DR"), 25);
  check('multichart: pane iframe booted with its own app instance', twoCharts);
  
  if (twoCharts) {
    const pane = page.frames().find(frame => frame.url().includes('pane=1'));
    const shared = pane && await waitFor(async () => await pane.evaluate('!!map.ETHUSDT'));
    check('multichart: pane receives the main page\'s coin table', shared);
    
    await page.evaluate('MC.activate(1)');
    const routed = await page.evaluate("MC.routeSelect('SOLUSDT', false)");
    check('multichart: watchlist selection routes into the active pane', 
      routed === true && await waitFor(async () => await page.evaluate("MC.frame(1).MCP.sym()") === 'SOLUSDT'));
    check('multichart: drawing toolbar proxies to the active pane', await page.evaluate("typeof MC.frame(1).DR.ctl === 'object'"));

    const mainSymbol = await page.evaluate("sym");
    check('multichart: panes keep independent symbols', mainSymbol !== 'SOLUSDT', `main=${mainSymbol}`);

    const target = await page.evaluate('Number(map[sym].p) * 1.01');
    const created = await page.evaluate(t => addAlert(sym, t), target);
    check('multichart: main-symbol alert created with secondary pane active', created.ok === true);
    const before = await page.evaluate('alertLogEntries().length');
    pushStream(sockets, aggTrade(mainSymbol, target * 1.02));
    pushStream(sockets, aggTrade(mainSymbol, target * 1.03));
    check('multichart: main-symbol crossing logged once', await waitFor(async () => await page.evaluate(n => alertLogEntries().length === n + 1 && alertLogEntries()[0].s === sym && activeAlerts().length === 0, before)));
    await page.evaluate("MC.apply('1')");
    check('multichart: switching back to a single chart removes the pane', await waitFor(async () => await page.evaluate('MC.count() === 1')));
  }
  
  check('multichart: no uncaught page errors in the main page', !errors.length, errors.slice(0, 3).join('; '));
  await context.close();
}

// The library export object is frozen, so the page gets a copy whose createSeriesMarkers also records the plugins it returns.
const RECORD_MARKER_PLUGINS = `
(() => {
  let library;
  window.__markerPlugins = [];
  Object.defineProperty(window, 'LightweightCharts', { configurable: true,
    get() { return library; },
    set(value) {
      const original = value.createSeriesMarkers;
      library = Object.assign({}, value, { createSeriesMarkers: (...args) => { const plugin = original(...args); window.__markerPlugins.push(plugin); return plugin; } });
    } });
})();
`;

const INDICATOR_IDS = ['volume', 'rsi', 'sma', 'ema', 'smma', 'dmi', 'halftrend'];

// Replaces the mocked candles with a sine wave so HalfTrend really changes direction (the mocked candles never do).
const zigzagBars = () => {
  const first = data[0].time, step = data[1].time - data[0].time;
  let previousClose = 100000;
  data.splice(0, data.length);
  for (let i = 0; i < 600; i++) {
    const close = 100000 + Math.sin(i / 12) * 4000 + (i % 3) * 20, open = previousClose;
    previousClose = close;
    data.push({ time: first + i * step, open, high: Math.max(open, close) + 60, low: Math.min(open, close) - 60, close, v: 10 + i % 7 });
  }
  setBars(data);
  IND.full();
};

function vendoredLibraryVersion() {
  const header = fs.readFileSync(path.join(APP_ROOT, 'assets/vendor/lightweight-charts.standalone.production.js'), 'utf-8').slice(0, 400);
  const match = header.match(/Lightweight Charts[^\n]*?v(\d+\.\d+\.\d+)/);
  return match ? match[1] : null;
}

async function clickChart(page, xShare, yShare) {
  const box = await page.locator('#cw').boundingBox();
  await page.mouse.move(box.x + box.width * xShare, box.y + box.height * yShare);
  await page.waitForTimeout(150);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(300);
}

async function runChartLibraryChecks(browser, baseUrl, controlsOnly = false) {
  /**Real-browser coverage of the chart library API the app depends on (series types, indicators, markers, scales, drawings, replay).*/
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  const errors = [], consoleErrors = [], sockets = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  await page.addInitScript(RECORD_MARKER_PLUGINS);
  await installNetworkMocks(page, sockets);
  await page.goto(`${baseUrl}/index.html`);
  
  const ready = await waitFor(async () => await page.evaluate("!!(window.IND && window.DR && typeof data !== 'undefined' && data.length > 0)"), 25);
  check('library: app booted with the vendored chart library', ready);
  check('library: loaded version equals the vendored file\'s version', await page.evaluate('LightweightCharts.version()') === vendoredLibraryVersion());

  const jump = page.locator('#jumpNow');
  check('reset: not shown with the latest candle in view', await jump.isHidden() && await jump.isDisabled());
  await page.evaluate(() => {
    const ts = chart.timeScale(), last = ts.timeToIndex(data[data.length - 1].time);
    ts.setVisibleLogicalRange({ from: last - 90, to: last - 10 });
  });
  await jump.waitFor({ state: 'visible' });
  check('reset: shows the labelled shortcut away from latest', await jump.isEnabled() && await jump.getAttribute('title') === 'Reset chart (Alt+R)');
  await jump.click();
  await jump.waitFor({ state: 'hidden' });
  check('reset: clicking returns to latest', await page.evaluate(() => {
    const ts = chart.timeScale(), r = ts.getVisibleLogicalRange(), last = ts.timeToIndex(data[data.length - 1].time);
    return r.from <= last && last <= r.to;
  }));

  if (controlsOnly) {
    await page.evaluate(() => {
      const ts = chart.timeScale(), last = ts.timeToIndex(data[data.length - 1].time);
      ts.setVisibleLogicalRange({ from: last - 90, to: last - 10 });
    });
    await jump.waitFor({ state: 'visible' });
    await page.keyboard.press('Alt+r');
    await jump.waitFor({ state: 'hidden' });
    check('reset: Alt+R returns to latest', await jump.isDisabled());
    await runScaleChecks(page);
    check('controls: no uncaught page errors', !errors.length, errors.join('; '));
    await context.close();
    return;
  }

  const chartTypes = await page.evaluate("CHART_TYPES.map(type => type[0])");
  const brokenTypes = [];
  for (const chartType of chartTypes) {
    await page.evaluate(`setChartType('${chartType}')`);
    await page.waitForTimeout(200);
    const lengths = await page.evaluate("({ alternatives: chartAlts.map(s => s.data().length), main: series.data().length, bars: data.length })");
    if (lengths.main !== lengths.bars || lengths.alternatives.some(length => length !== lengths.bars)) {
      brokenTypes.push(chartType);
    }
  }
  await page.evaluate("setChartType('candles')");
  check('library: every chart type shows all candles', chartTypes.length >= 12 && brokenTypes.length === 0, `broken=${JSON.stringify(brokenTypes)}`);

  const added = [];
  for (const indicator of INDICATOR_IDS) {
    const before = await page.evaluate('IND.count()');
    await page.click('#btnInd');
    await page.click(`#imenu button[data-t="${indicator}"]`);
    await page.waitForTimeout(300);
    added.push(await page.evaluate('IND.count()') === before + 1);
  }
  check('library: every indicator can be added', added.every(a => a), `added=${JSON.stringify(added)}`);

  const halfTrendRow = page.locator('#lg .lr').filter({ hasText: /HalfTrend/i });
  await halfTrendRow.hover();
  await halfTrendRow.locator('button[data-a="s"]').click();
  await page.locator('#iset input[data-k="ar"]').check();
  await page.locator('#iset button[data-a="close"]').click();
  await page.evaluate(zigzagBars);
  await page.waitForTimeout(500);
  const markerCount = await page.evaluate("window.__markerPlugins.length ? window.__markerPlugins[0].markers().length : -1");
  check('library: HalfTrend buy/sell markers reach the candle series', markerCount > 0, `markers=${markerCount}`);

  await runScaleChecks(page);

  await page.evaluate("DR.ctl.setTool('trend')");
  await clickChart(page, 0.35, 0.35);
  await clickChart(page, 0.6, 0.5);
  await page.evaluate("DR.ctl.setTool('hline')");
  await clickChart(page, 0.4, 0.5);
  check('library: drawing tools place a trend line and a horizontal line', JSON.stringify(await page.evaluate("DR.store.items.map(d => d.type)")) === JSON.stringify(['trend', 'hline']));

  await checkReplay(page);
  check('library: no uncaught page errors', !errors.length, errors.slice(0, 3).join('; '));
  check('library: no console errors', !consoleErrors.length, consoleErrors.slice(0, 3).join('; '));
  await context.close();
}

async function checkReplay(page) {
  await page.click('#btnReplay');
  await page.waitForTimeout(300);
  const replayBarShown = await page.evaluate("!document.getElementById('rpBar').hidden");
  await clickChart(page, 0.6, 0.4);
  const replayActive = await page.evaluate("!document.getElementById('rpPlay').disabled");
  await page.selectOption('#rpSpeed', '0.5');
  check('replay: clean speed labels', await page.locator('#rpSpeed option').evaluateAll(opts => opts.every(o => o.textContent === o.value + '×')));
  for (const width of [320,360,375,390,414,430,480,600,768,820,900,1024,1280,1366,1440,1600,1920,2560,812]) {
    await page.setViewportSize({width, height: width === 812 ? 375 : 800});
    await page.waitForTimeout(75);
    if (width <= 820) check(`header: icon-only single row at ${width}`, await page.locator('#bar').evaluate(bar => {
      const tools = [...bar.querySelectorAll(':scope > button')].filter(b => b.offsetWidth);
      const bounds = bar.getBoundingClientRect(), y = tools[0].getBoundingClientRect().top;
      return tools.every(b => {const r = b.getBoundingClientRect(); return Math.abs(r.top-y)<1 && r.left>=bounds.left && r.right<=bounds.right+1 && !b.innerText.trim() && (b.querySelector('svg') || getComputedStyle(b,'::before').content !== 'none');});
    }));
    if (width > 820) check(`header: every timeframe in one row, left-aligned at ${width}`, await page.locator('#bar').evaluate(bar => {
      const buttons = [...bar.querySelectorAll('#tfs button')];
      const bounds = bar.getBoundingClientRect(), first = buttons[0].getBoundingClientRect();
      const sameRow = buttons.every(b => Math.abs(b.getBoundingClientRect().top - first.top) < 1 && b.offsetWidth > 0);
      const strip = bar.querySelector('#tfs');
      return sameRow && strip.scrollWidth <= strip.clientWidth && first.left - bounds.left < 24 && !document.getElementById('btnTf').offsetWidth;
    }));
    check(`replay: toolbar fits at ${width}`, await page.evaluate(() => {
      const rpBar = document.getElementById('rpBar'), r = rpBar.getBoundingClientRect(), c = document.getElementById('cw').getBoundingClientRect();
      return Math.abs(r.left+r.right-c.left-c.right)<3 && c.bottom-r.bottom>=0 && c.bottom-r.bottom<=60 && [...rpBar.querySelectorAll('button,select')].every(el => {const b=el.getBoundingClientRect();return b.left>=c.left && b.right<=c.right && b.top>=c.top;});
    }));
  }
  await page.click('#rpExit');
  check('replay: exit restores focus', await page.locator('#btnReplay').evaluate(el => el === document.activeElement));
  await page.waitForTimeout(300);
  const replayLeft = await page.evaluate("document.getElementById('rpBar').hidden");
  check('library: replay opens, starts from the clicked candle and closes', replayBarShown && replayActive && replayLeft,
    `bar=${replayBarShown} active=${replayActive} left=${replayLeft}`);
}

async function runScaleChecks(page) {
  check('scale: no price-axis toggle', await page.locator('#cw [data-price-scale], #scaleModes').count() === 0);
  await page.keyboard.press('Alt+l');
  check('scale: Alt+L does not change REG', await page.evaluate(() => chart.priceScale('right').options().mode) === 0);
  await page.evaluate(() => openBgSet());
  const scale = page.getByRole('radiogroup', { name: 'Price scale' });
  for (const [value, expected] of [['log', 1], ['linear', 0]]) {
    await scale.getByText(value === 'log' ? 'Log' : 'Reg', { exact: true }).click();
    const ok = await waitFor(() => page.evaluate(mode => {
      const price = data[data.length - 20].close;
      return chart.priceScale('right').options().mode === mode && Math.abs(series.coordinateToPrice(series.priceToCoordinate(price)) - price) < 0.01;
    }, expected));
    check(`scale: ${value} applies and maps price to pixels and back`, ok);
  }
  await page.click('#stOk');
}

async function main() {
  // index.html loads dist/min/app.js, which is generated and not committed: without it every check would fail with an unrelated error.
  if (!fs.existsSync(path.join(APP_ROOT, 'dist', 'min', 'app.js'))) {
    console.error('dist/min/app.js is missing. Run "npm run build:ci" first.');
    process.exit(1);
  }
  const server = await serveRepository();
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  
  const browser = await launchBrowser();
  try {
    if (process.argv.includes('--replay-layout')) {
      const page = await browser.newPage();
      await installNetworkMocks(page, []);
      await page.goto(`${baseUrl}/index.html`);
      await page.waitForFunction(() => typeof data !== 'undefined' && data.length > 2);
      await checkReplay(page);
    } else if (process.argv.includes('--chart-controls')) {
      await runChartLibraryChecks(browser, baseUrl, true);
    } else {
      await runMainPageChecks(browser, baseUrl);
      await runDrawingsChecks(browser, baseUrl);
      await runMultichartChecks(browser, baseUrl);
      if (!process.argv.includes('--alerts')) await runChartLibraryChecks(browser, baseUrl);
    }
  } finally {
    await browser.close();
  }
  
  server.close();
  
  const failed = results.filter(([name, ok, _]) => !ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length > 0 ? 1 : 0);
}

module.exports = {installNetworkMocks};
if (require.main === module) main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});

"use strict";
(() => {
  // src/core/error-definitions.js
  var errorTypes = Object.freeze({
    VALID_INPUT: ["Validation", "WARNING", "Invalid input."],
    BIZ_DENIED: ["Business", "WARNING", "Not available."],
    AUTH_ACCESS: ["Authentication", "WARNING", "Access denied."],
    NET_OFFLINE: ["Network", "WARNING", "Exchange unreachable.", true],
    NET_TIMEOUT: ["Network", "WARNING", "Exchange timed out.", true],
    NET_LIMIT: ["Network", "WARNING", "Rate limited. Wait a moment.", true],
    NET_SERVER: ["Network", "ERROR", "Exchange unavailable.", true],
    SYS_RESPONSE: ["System", "ERROR", "Unreadable exchange data."],
    SYS_HANDLED: ["System", "WARNING", "Action failed."],
    SYS_UNCAUGHT: ["System", "CRITICAL", "Unexpected error. Reload."]
  });
  Object.values(errorTypes).forEach(Object.freeze);
  function httpCode(kind, status) {
    if (status === 401 || status === 403) return "AUTH_ACCESS";
    return { "rate-limit": "NET_LIMIT", server: "NET_SERVER", timeout: "NET_TIMEOUT", network: "NET_OFFLINE", parse: "SYS_RESPONSE", client: "VALID_INPUT" }[kind] || "SYS_HANDLED";
  }

  // src/core/error-monitor.js
  var recent = [];
  function recordDiagnostic(record) {
    if (recent.length >= 128) recent.shift();
    recent.push(Object.freeze(record));
    if (record.severity === "CRITICAL") {
      console.error("[chart]", record);
      globalThis.dispatchEvent?.(new CustomEvent("chart:critical-error", { detail: record }));
    }
  }

  // src/core/error-handler.js
  var traces = /* @__PURE__ */ new WeakSet();
  function startTrace() {
    const trace = Object.freeze({ id: globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}` });
    traces.add(trace);
    return trace;
  }
  var scopes = /* @__PURE__ */ new Set(["application", "http", "storage-write", "market-caps", "app-state", "websocket", "history-sync", "drawings-saved"]);
  function handleFailure(err, code = "SYS_HANDLED", context = {}) {
    if (err?.name === "AbortError") return null;
    if (!Object.hasOwn(errorTypes, code)) code = "SYS_HANDLED";
    const [category, level, message] = errorTypes[code];
    const trace = traces.has(context.trace) ? context.trace : startTrace();
    const stack = typeof err?.stack === "string" ? err.stack.split("\n").slice(1, 20).flatMap((line) => {
      const m = /\/(dist\/(?:min\/)?app\.js|static\/[a-f0-9]{16}-app\.js):(\d{1,8}):(\d{1,8})\)?$/.exec(line);
      return m ? [`${m[1]}:${m[2]}:${m[3]}`] : [];
    }) : [];
    const record = {
      code,
      category,
      severity: context.retrying ? "INFO" : level,
      message,
      traceId: trace.id,
      time: (/* @__PURE__ */ new Date()).toISOString(),
      scope: scopes.has(context.scope) ? context.scope : "application",
      request: ["ticker", "klines", "other"].includes(context.request) ? context.request : null,
      method: context.scope === "http" ? "GET" : null,
      status: Number.isInteger(err?.status) && err.status >= 100 && err.status <= 599 ? err.status : null,
      attempt: Number.isSafeInteger(context.attempt) && context.attempt > 0 ? context.attempt : null,
      stack: Object.freeze(stack)
    };
    recordDiagnostic(record);
    return record;
  }

  // src/core/error-boundary.js
  for (const type of ["error", "unhandledrejection"]) {
    globalThis.addEventListener?.(type, (event) => {
      handleFailure(type === "error" ? event.error : event.reason, "SYS_UNCAUGHT");
    });
  }

  // src/core/bootstrap.js
  var API = "https://fapi.binance.com";
  var WSU_MARKET = "wss://fstream.binance.com/market/stream";
  var LIM = 250;
  var watchRowMedia = globalThis.matchMedia?.("(max-width: 743px), (pointer: coarse) and (max-height: 500px)");
  var ROW = watchRowMedia?.matches ? 52 : 36;
  watchRowMedia?.addEventListener("change", (e) => {
    ROW = e.matches ? 52 : 36;
    dispatchEvent(new Event("watch-row-resize"));
  });
  var TFS = { "1m": "1m", "5m": "5m", "15m": "15m", "1h": "1h", "4h": "4h", "1D": "1d", "1W": "1w", "1M": "1M" };
  var TFMS = { "1m": 6e4, "5m": 3e5, "15m": 9e5, "1h": 36e5, "4h": 144e5, "1d": 864e5, "1w": 6048e5, "1M": 26784e5 };
  var $ = (id) => document.getElementById(id);
  var PANE = +((/[?&]pane=([1-3])(?:&|$)/.exec(location.search) || [])[1] || 0);
  var clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  var log = { warn(scope, err) {
    try {
      const record = handleFailure(err, "SYS_HANDLED", { scope });
      if (record && localStorage.getItem("debug") === "1") console.warn("[chart]", record);
    } catch (_) {
    }
  } };
  var store = { get(k, d2) {
    try {
      if (k === "alerts" && window.browserAlertRecords) return window.browserAlertRecords.get();
      const v = JSON.parse(localStorage.getItem((window.tradingScope || "") + k));
      return v == null ? d2 : v;
    } catch (err) {
      log.warn("storage-read", err);
      return d2;
    }
  }, set(k, v) {
    try {
      if (k === "alerts" && window.browserAlertRecords) return window.browserAlertRecords.set(v);
      localStorage.setItem((window.tradingScope || "") + k, JSON.stringify(v));
    } catch (err) {
      log.warn("storage-write", err);
      return false;
    }
    if (typeof k === "string" && k.startsWith("dr:v1:")) {
      try {
        dispatchEvent(new CustomEvent("tv-drawings-saved", { detail: { symbol: k.slice(6) } }));
      } catch (err) {
        log.warn("drawings-saved", err);
      }
    }
    return true;
  } };
  var KEYS = Object.freeze({
    /* selection and layout */
    chartSelectedSymbol: "chartSelectedSymbol",
    /* '.p<N>' is appended for pane N (core/state.js, multichart/multichart.js) */
    chartSelectedTimeframe: "chartSelectedTimeframe",
    /* (sync) the main page writes, panes follow */
    mcLayout: "mcLayout",
    /* multi-chart layout and active chart */
    /* chart appearance */
    chartType: "chartType",
    /* (sync) */
    lineCfg: "lineCfg",
    cc: "cc",
    cco: "cco",
    cs: "cs",
    stTab: "stTab",
    /* candle colours / chart-type settings window */
    bg: "bg",
    hdr: "hdr",
    /* canvas background, header options */
    priceScaleMode: "tview-price-scale-mode",
    tz: "tz",
    /* (sync) chart time zone */
    /* watchlist */
    flags: "flags",
    ord: "ord",
    secs: "secs",
    secOf: "secOf",
    cw2: "cw2",
    sw2: "sw2",
    sh: "sh",
    watchlistHidden: "watchlistHidden",
    dopen: "dopen",
    /* cached daily opens */
    mobileTools: "mobileTools",
    rpSpeed: "rpSpeed",
    /* indicators */
    inds: "inds",
    /* (sync) the indicator list */
    indsV: "indsV",
    isTab: "isTab",
    lgc: "lgc",
    rsiPaneHeight: "rsiPaneHeight",
    indicatorDefaultPrefix: "indDef:",
    /* + indicator type */
    /* alerts (the schema/backup keys are owned by alerts/alert-storage.js) */
    alerts: "alerts",
    alertLog: "alertLog",
    alertSchema: "alertSchema",
    alertsBackup: "alertsBackup",
    alertsRejected: "alertsRejected",
    alertLeader: "alertLeader",
    /* (sync) leader-tab lease */
    alertRolling: "alertRolling",
    /* saved Rolling Move histories (written by the leader tab, read by the next one) */
    alertGroupBySymbol: "alertGroupBySymbol",
    alertPanelPos: "alertPanelPos",
    /* drawings */
    drawingsPrefix: "dr:v1:",
    /* + symbol; (sync) the other chart showing the same coin reloads */
    drawingDefPrefix: "dr:def:",
    /* + tool type: remembered style of each drawing tool */
    /* market data caches */
    tickerPreview: "tickerPreview.v1",
    mcaps: "mcaps"
    /* market caps, 6h TTL */
  });
  var drawingsUp = () => !!(window.DR && window.DRX);
  function whenDrawingsReady(fn2) {
    if (drawingsUp()) {
      fn2();
      return;
    }
    const on = () => {
      if (!drawingsUp()) return;
      removeEventListener("tvdr:ready", on);
      fn2();
    };
    addEventListener("tvdr:ready", on);
  }

  // src/core/events.js
  var APP_EVENTS = Object.freeze({
    PRICE: "market:price",
    /* { symbol, price } a trade or mini-ticker price arrived */
    KLINE: "market:kline",
    /* { symbol, interval, kline } a raw exchange kline (candle) update arrived */
    STREAM_OPEN: "market:stream-open",
    /* { reconnected } the live connection (re)opened */
    STREAMS_CHANGED: "market:streams-changed",
    /* a feature's stream needs changed: re-subscribe */
    STREAM_REQUEST: "market:stream-request",
    /* collect({ idle }) -> stream names the feature needs (see EXCHANGE.stream) */
    SYMBOL_OPEN: "ui:symbol-open",
    /* { symbol } a feature wants to open a symbol (chart + watchlist respond) */
    WATCHLIST_REFRESH: "watchlist:refresh",
    /* ask watchlist to rebuild its view and schedule update (data features emit this) */
    WATCHLIST_REPAINT: "watchlist:repaint",
    /* cheap: redraw visible rows (price ticks, active-symbol change) */
    HEADER_UPDATED: "chart:header-updated",
    /* the selected symbol's header was redrawn (alerts re-sync their chart lines) */
    CANDLE_ROLLOVER_DUE: "chart:rollover-due",
    /* the open candle just closed: data draws the flat next candle */
    PANE_REFRESH: "multichart:refresh",
    /* a pane should take its coin table from the main page */
    TIMEFRAME_CHANGED: "ui:timeframe-changed",
    /* { tf } the user picked another timeframe (data resets + reloads) */
    APP_START: "app:start",
    /* emitted once at startup; features that need init work (load data, connect) listen here */
    MODAL_PANEL_OPENED: "ui:modal-panel-opened"
    /* { panelType } a modal panel (alert/indicator/drawing) opened; others should close */
  });
  var appEvents = /* @__PURE__ */ (() => {
    const handlers = /* @__PURE__ */ new Map();
    const handlersOf = (name) => {
      let list = handlers.get(name);
      if (!list) handlers.set(name, list = []);
      return list;
    };
    const run = (name, payload, onResult) => {
      for (const handler of [...handlersOf(name)]) {
        try {
          onResult(handler(payload));
        } catch (err) {
          log.warn("event:" + name, err);
        }
      }
    };
    return {
      on(name, handler) {
        handlersOf(name).push(handler);
        return () => {
          const list = handlersOf(name), index = list.indexOf(handler);
          if (index >= 0) list.splice(index, 1);
        };
      },
      emit(name, payload) {
        run(name, payload, () => {
        });
      },
      collect(name, payload) {
        const answers = [];
        run(name, payload, (result) => {
          if (Array.isArray(result)) answers.push(...result);
        });
        return answers;
      }
    };
  })();

  // src/core/http.js
  var HttpError = class extends Error {
    constructor(message, status, retryAfterMs, kind) {
      super(message);
      this.name = "HttpError";
      this.status = status || 0;
      this.retryAfterMs = retryAfterMs || 0;
      this.kind = kind || (this.status === 418 || this.status === 429 ? "rate-limit" : this.status >= 500 ? "server" : this.status ? "client" : "network");
    }
  };
  function describeError(err) {
    if (err && err.name === "AbortError")
      return null;
    const kind = err instanceof HttpError ? err.kind : "network";
    const text2 = errorTypes[err instanceof HttpError ? err.code || httpCode(kind, err.status) : "SYS_HANDLED"][2] + (err instanceof HttpError && err.traceId ? ` [${err.traceId}]` : "");
    return { kind, slow: kind === "rate-limit", text: text2 };
  }
  var http = /* @__PURE__ */ (() => {
    const blocked = /* @__PURE__ */ new Map();
    const pauseKey = "binance.market.pause.v1";
    function sharedPause() {
      try {
        return Number(globalThis.localStorage?.getItem(pauseKey)) || 0;
      } catch {
        return 0;
      }
    }
    async function pause(host, until2) {
      blocked.set(host, Math.max(blocked.get(host) || 0, until2));
      if (host !== "binance.com") return;
      const publish = () => globalThis.localStorage?.setItem(pauseKey, String(Math.max(sharedPause(), until2)));
      try {
        if (globalThis.navigator?.locks) await navigator.locks.request("binance.market.budget.v1", publish);
        else publish();
      } catch {
      }
    }
    const hostOf = (u) => {
      const m = /^https?:\/\/([^/?#]+)/i.exec(String(u));
      return m ? m[1].toLowerCase().split(":")[0].split(".").slice(-2).join(".") : "";
    };
    const sleep2 = (ms) => new Promise((res) => setTimeout(res, ms));
    const parseRetryAfter = (v) => {
      if (v == null || v === "")
        return 0;
      const sec = Number(v);
      if (isFinite(sec))
        return Math.max(0, sec) * 1e3;
      const at = Date.parse(v);
      return isFinite(at) ? Math.max(0, at - Date.now()) : 0;
    };
    const cooldownLeft = (url) => {
      const now = Date.now();
      if (url !== void 0)
        return Math.max(0, (blocked.get(hostOf(url)) || 0) - now, hostOf(url) === "binance.com" ? sharedPause() - now : 0);
      let m = Math.max(0, sharedPause() - now);
      for (const t of blocked.values())
        m = Math.max(m, t - now);
      return Math.max(0, m);
    };
    async function once(url, { signal, timeout }) {
      const left = cooldownLeft(url);
      if (left > 0)
        throw new HttpError("rate-limited, retry in " + Math.ceil(left / 1e3) + "s", 429, left);
      const ctl = new AbortController();
      const onAbort = () => ctl.abort();
      if (signal) {
        if (signal.aborted)
          ctl.abort();
        else
          signal.addEventListener("abort", onAbort, { once: true });
      }
      let timedOut = false;
      const timer = timeout ? setTimeout(() => {
        timedOut = true;
        ctl.abort();
      }, timeout) : 0;
      try {
        let r;
        try {
          r = await fetch(url, { signal: ctl.signal });
        } catch (e) {
          if (timedOut && !(signal && signal.aborted))
            throw new HttpError("timeout after " + timeout + "ms", 0, 0, "timeout");
          if (e?.name === "AbortError") throw e;
          throw new HttpError("Network request failed", 0, 0, "network");
        }
        if (!r.ok) {
          const ra = parseRetryAfter(r.headers && r.headers.get && r.headers.get("Retry-After"));
          if (r.status === 418 || r.status === 429) {
            const wait = ra || (r.status === 418 ? 3 * 24 * 36e5 : 6e4);
            const h = hostOf(url);
            await pause(h, Date.now() + wait);
            throw new HttpError("HTTP " + r.status, r.status, wait);
          }
          const err = new HttpError("HTTP " + r.status, r.status, ra);
          if (r.status >= 400 && r.status < 500) {
            try {
              const body = await r.json();
              if (Number.isInteger(body?.code)) err.exchangeCode = body.code;
            } catch (_) {
            }
          }
          throw err;
        }
        try {
          return await r.json();
        } catch (e) {
          if (timedOut && !(signal && signal.aborted))
            throw new HttpError("timeout after " + timeout + "ms", 0, 0, "timeout");
          if (e && e.name === "AbortError")
            throw e;
          throw new HttpError("invalid JSON", r.status, 0, "parse");
        }
      } finally {
        clearTimeout(timer);
        signal && signal.removeEventListener("abort", onAbort);
      }
    }
    const WEIGHT_BURST = 600, WEIGHT_PER_MS = 0.03;
    const budgets = /* @__PURE__ */ new Map();
    async function reserve(url, host, signal) {
      if (host !== "binance.com") return;
      const u = new URL(url), limit = Number(u.searchParams.get("limit") || 500);
      const weight = u.pathname.endsWith("/klines") ? limit < 100 ? 1 : limit < 500 ? 2 : limit <= 1e3 ? 5 : 10 : /\/ticker\//.test(u.pathname) && !u.searchParams.has("symbol") ? 40 : 5;
      const key = "binance.market.budget.v1";
      function debit(shared) {
        const now = Date.now(), until2 = Math.max(sharedPause(), blocked.get(host) || 0);
        if (until2 > now) return Math.min(1e3, until2 - now);
        if (until2 && limit === 1 && now < until2 + 500) return until2 + 500 - now;
        let b = budgets.get(host);
        if (shared) b = JSON.parse(localStorage.getItem(key) || "null") || b;
        b ||= { time: now, tokens: WEIGHT_BURST };
        if (until2 && until2 > (b.recovered || 0)) {
          b.recovered = until2;
          b.time = until2;
          b.tokens = 0;
        }
        b.tokens = Math.min(WEIGHT_BURST, b.tokens + Math.max(0, now - b.time) * WEIGHT_PER_MS);
        b.time = now;
        const wait = Math.max(0, Math.ceil((weight - b.tokens) / WEIGHT_PER_MS));
        if (!wait) b.tokens -= weight;
        if (shared) localStorage.setItem(key, JSON.stringify(b));
        budgets.set(host, b);
        return wait;
      }
      while (!signal?.aborted) {
        let wait;
        try {
          wait = globalThis.navigator?.locks ? await navigator.locks.request(key, () => debit(true)) : debit(false);
        } catch {
          wait = debit(false);
        }
        if (!wait) return;
        await sleep2(wait);
      }
    }
    const MAX_PARALLEL_REQUESTS = 64;
    const lanes = /* @__PURE__ */ new Map();
    async function queued(url, opts) {
      const host = hostOf(url);
      let lane = lanes.get(host);
      if (!lane) lanes.set(host, lane = { active: 0, waiting: [] });
      if (lane.active >= MAX_PARALLEL_REQUESTS) await new Promise((resolve) => lane.waiting.push(resolve));
      else lane.active++;
      try {
        while (cooldownLeft(url) > 0 && !opts.signal?.aborted) await sleep2(Math.min(1e3, cooldownLeft(url)));
        await reserve(url, host, opts.signal);
        if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        return await once(url, opts);
      } finally {
        if (lane.waiting.length) lane.waiting.shift()();
        else if (!--lane.active) lanes.delete(host);
      }
    }
    const EARLY_MAX_AGE_MS = 3e4;
    async function takeEarly(url, { signal, timeout = 15e3 }) {
      const slots = globalThis.__earlyFetch, slot = slots && slots[url];
      if (!slot)
        return void 0;
      delete slots[url];
      if (signal?.aborted || Date.now() - slot.startedAt > EARLY_MAX_AGE_MS || cooldownLeft(url) > 0)
        return void 0;
      let timer;
      try {
        const rows = await Promise.race([slot.request, new Promise((_, reject) => {
          timer = setTimeout(reject, timeout, new Error("early request timed out"));
        })]);
        await reserve(url, hostOf(url), signal);
        return rows;
      } catch (_) {
        return void 0;
      } finally {
        clearTimeout(timer);
      }
    }
    async function getJSON(url, opts = {}) {
      const { signal, retries = 0, backoff = 500 } = opts;
      const early = await takeEarly(url, opts);
      if (early !== void 0)
        return early;
      let trace;
      for (let attempt = 0; ; attempt++) {
        try {
          return await queued(url, opts);
        } catch (err) {
          if (signal?.aborted || err?.name === "AbortError") throw err;
          const code = err instanceof HttpError ? err.exchangeCode === -1121 ? "BIZ_DENIED" : httpCode(err.kind, err.status) : "SYS_HANDLED";
          const retryable = Boolean(errorTypes[code][3]) && attempt < Math.min(retries, 5);
          trace ??= startTrace();
          const record = handleFailure(err, code, { scope: "http", request: /\/klines(?:\?|$)/.test(url) ? "klines" : /\/ticker\//.test(url) ? "ticker" : "other", trace, attempt: attempt + 1, retrying: retryable });
          if (err instanceof HttpError) Object.assign(err, { code, traceId: record.traceId });
          if (!retryable)
            throw err;
          await sleep2(backoff * 2 ** attempt + Math.random() * backoff);
        }
      }
    }
    return { getJSON, cooldownLeft, parseRetryAfter };
  })();
  function validKlines(rows) {
    const numeric = (v) => (typeof v === "number" || typeof v === "string" && v.trim() !== "") && Number.isFinite(Number(v));
    return Array.isArray(rows) && rows.every((r, i) => Array.isArray(r) && r.length >= 7 && r.slice(0, 7).every(numeric) && Number.isSafeInteger(+r[0]) && +r[0] >= 0 && (!i || +r[0] > +rows[i - 1][0]) && +r[3] > 0 && +r[3] <= Math.min(+r[1], +r[4]) && +r[2] >= Math.max(+r[1], +r[4]) && +r[5] >= 0 && Number.isSafeInteger(+r[6]) && +r[6] >= +r[0]);
  }
  var getJ = async (u, sig) => {
    const data = await http.getJSON(u, { signal: sig, timeout: 15e3, retries: 2, backoff: 600 });
    if (/\/klines(?:\?|$)/.test(u) && !validKlines(data)) throw new HttpError("Invalid candle history", 200, 0, "parse");
    return data;
  };

  // src/core/dom.js
  var esc = (t) => String(t == null ? "" : t).replace(/[&<>"'`]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" })[c]);
  var isTypingTarget = (t) => !!(t && (t.isContentEditable || t.closest?.('input,textarea,select,[contenteditable="true"]')));
  var dropSkeleton = () => {
    if (typeof document !== "undefined") document.getElementById("skel")?.remove();
  };

  // src/core/app-state.js
  var appState = /* @__PURE__ */ (() => {
    const values = /* @__PURE__ */ new Map(), subs = /* @__PURE__ */ new Map();
    let depth = 0;
    const queued = /* @__PURE__ */ new Map();
    const fire = (k, v, prev) => {
      for (const fn2 of [...subs.get(k) || []]) {
        try {
          fn2(v, prev);
        } catch (e) {
          handleFailure(e, "SYS_HANDLED", { scope: "app-state" });
        }
      }
    };
    const publish = (k, v, prev) => {
      if (depth) {
        queued.has(k) ? queued.get(k).v = v : queued.set(k, { v, prev });
      } else fire(k, v, prev);
    };
    return {
      get: (k, d2) => values.has(k) ? values.get(k) : d2,
      set(k, v) {
        const prev = values.get(k);
        if (values.has(k) && Object.is(prev, v)) return false;
        values.set(k, v);
        publish(k, v, prev);
        return true;
      },
      notify(k) {
        const v = values.get(k);
        publish(k, v, v);
      },
      subscribe(k, fn2) {
        if (!subs.has(k)) subs.set(k, /* @__PURE__ */ new Set());
        subs.get(k).add(fn2);
        return () => subs.get(k).delete(fn2);
      },
      batch(fn2) {
        depth++;
        try {
          fn2();
        } finally {
          if (--depth === 0) {
            const q = [...queued];
            queued.clear();
            q.forEach(([k, e]) => fire(k, e.v, e.prev));
          }
        }
      }
    };
  })();

  // src/core/exchange.js
  var EXCHANGE = Object.freeze({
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
      aggTrade: (symbol) => symbol.toLowerCase() + "@aggTrade",
      kline: (symbol, interval) => `${symbol.toLowerCase()}@kline_${interval}`,
      miniTicker: (symbol) => symbol.toLowerCase() + "@miniTicker",
      contractInfo: "!contractInfo"
    }),
    /* combined-stream frame text -> its `data` object, or null for a malformed / empty frame */
    parseFrame(text2) {
      try {
        return JSON.parse(text2).data || null;
      } catch (_) {
        return null;
      }
    }
  });

  // src/chart/color-palette.js
  var colorPalette = [
    // Light to dark: neutrals, then the seven rainbow hues. Column six is the pure hue.
    ["#FFFFFF", "#EEEEEE", "#DADADA", "#BDBDBD", "#999999", "#666666", "#333333", "#000000"],
    ["#FF94B0", "#FF7694", "#FF6677", "#FF525D", "#FF343C", "#FF0000", "#D92020", "#AB1515"],
    ["#FFCA86", "#FFC376", "#FFBC62", "#FFB84D", "#FFB135", "#FFA500", "#E28B00", "#AF6600"],
    ["#FFFF85", "#FFFF70", "#FFFF58", "#FFFF43", "#FFFF26", "#FFFF00", "#D9C700", "#AB9600"],
    ["#95F5AB", "#79F894", "#60FB7B", "#47FD5D", "#2BFF3E", "#00FF00", "#00C320", "#008F21"],
    ["#90C8FF", "#76B8FF", "#5EA8FF", "#4496FF", "#2B82FF", "#0066FF", "#0053D6", "#003EAB"],
    ["#BAABFF", "#AA98FF", "#9A84FC", "#8871F8", "#775BF3", "#6342EE", "#5133C9", "#42299F"],
    ["#E8A1FF", "#E48DFF", "#DD78FD", "#D764FB", "#D04EF8", "#C536F5", "#A525D2", "#831BA6"]
  ];
  var ColorPalette = (function() {
    const flat = colorPalette.flat();
    function copyText2(text2) {
      if (navigator.clipboard && window.isSecureContext)
        return navigator.clipboard.writeText(text2).then(() => true, () => legacy(text2));
      return Promise.resolve(legacy(text2));
    }
    function legacy(text2) {
      const ta = document.createElement("textarea");
      ta.value = text2;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch (e) {
        ok = false;
      }
      ta.remove();
      return ok;
    }
    function html(attrsFor) {
      return `<div class="ipal cp" role="group" aria-label="Color palette">${colorPalette.map((row) => row.map((c) => `<button type="button" class="cp-sw" ${attrsFor ? attrsFor(c) : ""} data-cp-hex="${c}" title="${c} (click to apply and copy)" aria-label="${c}"><span class="cp-box" style="background:${c}"></span></button>`).join("")).join("")}</div>`;
    }
    function mount(el2, attrsFor) {
      el2.innerHTML = html(attrsFor);
      return el2;
    }
    document.addEventListener("click", (e) => {
      const b = e.target.closest && e.target.closest(".cp-sw");
      if (!b) return;
      const hex = b.dataset.cpHex;
      Promise.resolve(copyText2(hex)).then((ok) => {
        if (!ok) return;
        b.classList.add("cp-copied");
        setTimeout(() => b.classList.remove("cp-copied"), 600);
      });
    });
    return { colors: colorPalette, flat, html, mount, copy: copyText2 };
  })();
  window.COLOR_PALETTE = ColorPalette.flat;

  // src/core/state.js
  var SAVED_SYMBOL_KEY = KEYS.chartSelectedSymbol + (PANE ? ".p" + PANE : "");
  var SAVED_TIMEFRAME_KEY = KEYS.chartSelectedTimeframe;
  var validTimeframes = new Set(Object.values(TFS));
  var savedSymbol = store.get(SAVED_SYMBOL_KEY, ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"][PANE]);
  var savedTimeframe = store.get(SAVED_TIMEFRAME_KEY, "1d");
  var state = {
    sym: typeof savedSymbol === "string" && /^[^_\s]{2,30}USDT$/.test(savedSymbol) ? savedSymbol : "BTCUSDT",
    tf: validTimeframes.has(savedTimeframe) ? savedTimeframe : "1d",
    all: [],
    map: {},
    view: [],
    sortKey: "s",
    sortDir: -1,
    query: "",
    resettingViewport: false,
    data: [],
    noMore: false,
    loadingOld: false,
    lastClose: null,
    lastUp: true,
    closeAt: 0,
    skew: 0,
    skewOk: false,
    cdCol: "",
    pend: null,
    curKey: "",
    ctl: null,
    cuBusy: false,
    cuT: 0,
    cUp: "",
    cDn: "",
    tok: 0,
    loadTry: 0,
    wsSock: null,
    wsLastMsg: 0,
    wsIdle: false,
    wsIdleT: 0,
    tickerLastRef: 0,
    dailyDayMs: 0,
    dailyOpens: {},
    alerts: [],
    alertLog: [],
    alertIndex: null,
    alertSymbolCache: null,
    alertStreamCache: null,
    alertSearch: "",
    alertSort: "created-desc",
    alertTab: "alerts",
    alertMenuOpen: "",
    alertSearchOpen: false,
    alertStatusFilter: "all",
    alertGroupBySymbol: store.get(KEYS.alertGroupBySymbol, false) === true,
    secs: store.get(KEYS.secs, []),
    ord: store.get(KEYS.ord, []),
    cUpOpacity: 1,
    cDnOpacity: 1,
    chartType: "candles",
    haArr: [],
    chartAlts: [],
    /* watchlist (shared by core/sections/drag-drop/columns/panel): */
    flags: store.get(KEYS.flags, {}),
    flt: "",
    secOf: store.get(KEYS.secOf, {}),
    rows: [],
    fullRows: [],
    vis: [],
    lastKey: "",
    dg: null,
    dragS: "",
    noClick: 0,
    cw: store.get(KEYS.cw2, null),
    sw: store.get(KEYS.sw2, 0)
    /* 0 = default: a quarter of the window */
  };
  store.set(SAVED_SYMBOL_KEY, state.sym);
  appState.set("sym", state.sym);
  var setSym = (s) => {
    state.sym = s;
    appState.set("sym", s);
  };
  if (!PANE)
    store.set(SAVED_TIMEFRAME_KEY, state.tf);
  var DEFAULT_CANDLE_COLORS = ["#089981", "#F23645"];
  var savedCandleColors = store.get(KEYS.cc, DEFAULT_CANDLE_COLORS);
  var isOldDefault = (c) => Array.isArray(c) && (c[0]?.toLowerCase() === "#0f9d7a" && c[1]?.toLowerCase() === "#f7e21f" || c[0]?.toLowerCase() === "#26a69a" && c[1]?.toLowerCase() === "#ef5350");
  if (isOldDefault(savedCandleColors)) {
    savedCandleColors = DEFAULT_CANDLE_COLORS;
    store.set(KEYS.cc, savedCandleColors);
  }
  [state.cUp, state.cDn] = Array.isArray(savedCandleColors) && savedCandleColors.length >= 2 ? savedCandleColors : DEFAULT_CANDLE_COLORS;

  // src/core/time-format.js
  var DEFAULT_TZ = "Asia/Tehran";
  var DAILY = /* @__PURE__ */ new Set(["1d", "1w", "1M"]);
  var TZ_CHOICES = [
    ["auto", "Browser time zone"],
    ["UTC", "UTC"],
    ["Asia/Tehran", "Tehran"],
    ["Asia/Dubai", "Dubai"],
    ["Europe/Istanbul", "Istanbul"],
    ["Europe/Moscow", "Moscow"],
    ["Europe/Berlin", "Berlin"],
    ["Europe/London", "London"],
    ["America/New_York", "New York"],
    ["America/Chicago", "Chicago"],
    ["America/Los_Angeles", "Los Angeles"],
    ["Asia/Kolkata", "Kolkata"],
    ["Asia/Shanghai", "Shanghai"],
    ["Asia/Singapore", "Singapore"],
    ["Asia/Tokyo", "Tokyo"],
    ["Australia/Sydney", "Sydney"]
  ];
  var isValidTz = (name) => {
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: name });
      return typeof name === "string" && name !== "";
    } catch (_) {
      return false;
    }
  };
  var resolveTz = (choice) => {
    if (choice === "auto") {
      const local = new Intl.DateTimeFormat().resolvedOptions().timeZone;
      return isValidTz(local) ? local : DEFAULT_TZ;
    }
    return TZ_CHOICES.some((c) => c[0] === choice) && isValidTz(choice) ? choice : DEFAULT_TZ;
  };
  var savedTz = store.get(KEYS.tz, DEFAULT_TZ);
  var tzChoice = TZ_CHOICES.some((c) => c[0] === savedTz) ? savedTz : DEFAULT_TZ;
  var TZ = resolveTz(tzChoice);
  var currentTimeZone = () => TZ;
  var tzf = (o) => new Intl.DateTimeFormat("en-GB", Object.assign({ timeZone: TZ, hourCycle: "h23" }, o));
  var makeFormatters = () => ({
    hm: tzf({ hour: "2-digit", minute: "2-digit" }),
    d: tzf({ day: "numeric" }),
    m: tzf({ month: "short" }),
    y: tzf({ year: "numeric" }),
    f: tzf({ weekday: "short", day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" })
  });
  var FT = makeFormatters();
  var tzListeners = [];
  function setTimeZone(choice, save = true) {
    if (!TZ_CHOICES.some((c) => c[0] === choice) || choice === tzChoice) return false;
    tzChoice = choice;
    TZ = resolveTz(choice);
    FT = makeFormatters();
    if (save) store.set(KEYS.tz, choice);
    for (const fn2 of tzListeners) {
      try {
        fn2();
      } catch (err) {
        log.warn("tz-listener", err);
      }
    }
    window.dispatchEvent(new Event("tzchange"));
    return true;
  }
  addEventListener("storage", (e) => {
    if (e.key === KEYS.tz) setTimeZone(store.get(KEYS.tz, DEFAULT_TZ), false);
  });
  var tickFmt = (t, type) => {
    const d2 = new Date(t * 1e3);
    return type === 0 ? FT.y.format(d2) : type === 1 ? FT.m.format(d2) : type === 2 ? FT.d.format(d2) : FT.hm.format(d2);
  };
  var crossFmt = (t) => {
    if (typeof t !== "number")
      return "";
    const p = {};
    for (const x of FT.f.formatToParts(new Date(t * 1e3)))
      p[x.type] = x.value;
    const day = `${p.weekday} ${p.day} ${p.month} '${p.year}`;
    return DAILY.has(state.tf) ? day : `${day}  ${p.hour}:${p.minute}`;
  };

  // src/chart/chart.js
  var axisSize = window.matchMedia("(max-width: 743px)");
  var chart = LightweightCharts.createChart($("chart"), {
    autoSize: true,
    layout: { background: { type: "solid", color: "#09101c" }, textColor: "#d1d4dc", fontFamily: "-apple-system,BlinkMacSystemFont,Trebuchet MS,Roboto,Ubuntu,sans-serif", fontSize: axisSize.matches ? 10 : 11 },
    grid: { vertLines: { color: "rgba(42,46,57,.25)" }, horzLines: { color: "rgba(42,46,57,.25)" } },
    crosshair: { mode: 0, vertLine: { color: "#5d606b", labelBackgroundColor: "#2a2e39" }, horzLine: { color: "#5d606b", labelBackgroundColor: "#2a2e39" } },
    rightPriceScale: { borderColor: "#2a2e39", scaleMargins: { top: 0.08, bottom: 0.12 } },
    timeScale: { borderColor: "#2a2e39", timeVisible: true, secondsVisible: false, barSpacing: 9, minBarSpacing: 2, rightOffset: 6, rightBarStaysOnScroll: false, tickMarkFormatter: tickFmt },
    localization: { timeFormatter: crossFmt },
    /* Mouse wheel works like TradingView: wheel up zooms in, wheel down zooms out, anchored at the cursor's bar;
       a horizontal wheel/trackpad swipe pans through history. These are the library's own gestures, so they stay
       identical to TradingView's (including over the price axis, where the wheel zooms the price scale). */
    handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true }
  });
  axisSize.addEventListener("change", (e) => chart.applyOptions({ layout: { fontSize: e.matches ? 10 : 11 } }));
  tzListeners.push(() => chart.applyOptions({ timeScale: { tickMarkFormatter: (t, type) => tickFmt(t, type) }, localization: { timeFormatter: (t) => crossFmt(t) } }));
  var series = chart.addSeries(LightweightCharts.CandlestickSeries, { priceLineStyle: 1, priceLineColor: "#089981", lastValueVisible: false, priceLineVisible: true });
  var FUTURE_YEARS = 3;
  var FUTURE_HORIZON = FUTURE_YEARS * 365 * 24 * 60 * 60;
  var fut = chart.addSeries(LightweightCharts.LineSeries, { color: "rgba(0,0,0,0)", lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null });
  function futTimes(last) {
    const o = [];
    const intervalMs = TFMS[state.tf] || 6e4;
    const interval = intervalMs / 1e3;
    const end = last + FUTURE_HORIZON;
    if (state.tf === "1M") {
      const d2 = new Date(last * 1e3);
      let y = d2.getUTCFullYear(), m = d2.getUTCMonth();
      while (Date.UTC(y, m + 1, 1) / 1e3 <= end) {
        m++;
        if (m > 11) {
          y++;
          m = 0;
        }
        o.push({ time: Date.UTC(y, m, 1) / 1e3 });
      }
      return o;
    }
    if (intervalMs < 864e5) {
      const nearHorizon = Math.min(end, last + 48 * 60 * 60);
      for (let t = last + interval; t <= nearHorizon; t += interval) {
        o.push({ time: t });
      }
      const firstDaily = Math.floor(nearHorizon / 86400) * 86400 + 86400;
      for (let t = firstDaily; t <= end; t += 86400) {
        if (t > (o.length ? o[o.length - 1].time : last)) o.push({ time: t });
      }
      return o;
    }
    const step = intervalMs >= 6048e5 ? interval : 86400;
    for (let t = last + step; t <= end; t += step) {
      o.push({ time: t });
    }
    return o;
  }
  var syncFut = () => fut.setData(state.data.length ? futTimes(state.data[state.data.length - 1].time) : []);
  window.TVDR = { keys: { prefix: KEYS.drawingsPrefix, defPrefix: KEYS.drawingDefPrefix }, chart, series, bars: () => state.data, sym: () => state.sym, dec: () => state.map[state.sym] ? state.map[state.sym].dec : 2, store };
  var candle = (k) => ({ time: k[0] / 1e3, open: +k[1], high: +k[2], low: +k[3], close: +k[4], v: +k[5] });
  var bar = (k) => ({ time: k.t / 1e3, open: +k.o, high: +k.h, low: +k.l, close: +k.c, v: +k.v, T: k.T });
  var applyPrec = (d2) => {
    const pf = { priceFormat: { type: "price", precision: d2, minMove: 1 / Math.pow(10, d2) } };
    series.applyOptions(pf);
    state.chartAlts.forEach((s) => {
      try {
        s.applyOptions(pf);
      } catch (err) {
        log.warn("chart", err);
      }
    });
  };

  // src/core/features.js
  var features = { indicators: null, replay: null };

  // src/data/market-caps.js
  var MCAP_KEY = KEYS.mcaps;
  var MCAP_TTL = 24 * 36e5;
  var MCAP_COIN_COUNT = 100;
  var MCAP_PAGES = 1;
  var MCAP_URL = (p) => `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${MCAP_COIN_COUNT}&page=${p}&sparkline=false`;
  var mcapMap = {};
  var mcapBase = (b) => {
    const m = /^1(0{3,6})(.+)$/.exec(b);
    return m ? m[2] : b;
  };
  var mcapOf = (s) => s.mc || 0;
  var byCapDesc = (x, y) => mcapOf(y) - mcapOf(x) || (y.qv || 0) - (x.qv || 0);
  var bySymbolCap = (x, y, d2) => !x.mc - !y.mc || (x.mc && y.mc ? -d2 * byCapDesc(x, y) : byCapDesc(x, y));
  function mcapParse(pages) {
    const out = {};
    for (const arr of pages) {
      if (!Array.isArray(arr)) continue;
      for (const c of arr) {
        if (!c || typeof c.symbol !== "string" || !(+c.market_cap > 0)) continue;
        const k = c.symbol.toUpperCase();
        if (!(out[k] >= +c.market_cap)) out[k] = +c.market_cap;
      }
    }
    return out;
  }
  function mcapApply() {
    let changed = false;
    for (const s of state.all) {
      const v = mcapMap[mcapBase(s.b)] || mcapMap[s.b] || 0;
      if (s.mc !== v) {
        s.mc = v;
        changed = true;
      }
    }
    return changed;
  }
  var MCAP_RETRY = [2e4, 6e4, 18e4, 6e5];
  var mcapTry = 0;
  var mcapTimer = 0;
  var loading = false;
  var freshUntil = 0;
  var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  var mcapNotify = () => {
    if (mcapApply()) appEvents.emit(APP_EVENTS.WATCHLIST_REFRESH);
  };
  function mcapRetryLater() {
    if (mcapTimer || mcapTry >= MCAP_RETRY.length) return;
    mcapTimer = setTimeout(() => {
      mcapTimer = 0;
      loadMarketCaps(true);
    }, MCAP_RETRY[mcapTry++]);
  }
  async function loadMarketCaps(retry) {
    if (PANE || loading || mcapTimer || Date.now() < freshUntil) return;
    loading = true;
    try {
      await refreshMarketCaps(retry);
    } finally {
      loading = false;
    }
  }
  async function refreshMarketCaps(retry) {
    const c = store.get(MCAP_KEY, null);
    if (c && c.m && Date.now() - c.t < MCAP_TTL) {
      mcapMap = c.m;
      freshUntil = c.t + MCAP_TTL;
      mcapNotify();
      return;
    }
    if (c && c.m && !retry) {
      mcapMap = c.m;
      mcapNotify();
    }
    const pages = [];
    for (let p = 1; p <= MCAP_PAGES; p++) {
      try {
        pages.push(await http.getJSON(MCAP_URL(p), { timeout: 15e3, retries: 1, backoff: 2e3 }));
      } catch (e) {
        handleFailure(e, "SYS_HANDLED", { scope: "market-caps" });
        if (p < MCAP_PAGES) await sleep(1500);
      }
    }
    const m = mcapParse(pages);
    if (Object.keys(m).length) {
      mcapMap = pages.length === MCAP_PAGES ? m : { ...mcapMap, ...m };
      if (pages.length === MCAP_PAGES) {
        const t = Date.now();
        freshUntil = t + MCAP_TTL;
        store.set(MCAP_KEY, { t, m });
        mcapTry = 0;
      }
      mcapNotify();
    }
    if (!Object.keys(m).length || pages.length < MCAP_PAGES) mcapRetryLater();
  }

  // src/watchlist/logo-atlas.js
  function selectSheet(sheets, pixels, saveData) {
    return saveData ? sheets[0] : sheets.find((s) => s.size >= pixels) || sheets.at(-1);
  }
  var loads = /* @__PURE__ */ new Map();
  function loadSheet(file, now = Date.now()) {
    let slot = loads.get(file);
    if (!slot) {
      slot = { attempts: 0, after: 0 };
      loads.set(file, slot);
    }
    if (slot.task) return slot.task;
    if (slot.after > now) return Promise.resolve(null);
    slot.task = (async () => {
      const image = new Image();
      let timeout;
      try {
        image.src = "assets/images/" + file;
        await Promise.race([image.decode(), new Promise((_, reject) => {
          timeout = setTimeout(() => {
            image.removeAttribute("src");
            reject(Error("Logo decode timed out"));
          }, 3e4);
        })]);
        return image;
      } finally {
        clearTimeout(timeout);
      }
    })().catch((error) => {
      console.warn("Logo sheet unavailable:", file, error);
      slot.after = Date.now() + [2e3, 1e4, Infinity][Math.min(slot.attempts++, 2)];
      slot.task = null;
      return null;
    });
    return slot.task;
  }
  function resetFailedSheets() {
    for (const [file, slot] of loads) if (!slot.task) loads.delete(file);
  }
  function pruneSheets(sheets) {
    for (const file of loads.keys()) if (!sheets.some((s) => s.file === file)) loads.delete(file);
  }

  // src/watchlist/coin-logo-cache.js
  var INDEX = "assets/images/logo-index.json";
  var STORAGE = "watchlist.logo-index.v1";
  var REFRESH_MS = 3e5;
  var current;
  var until = 0;
  var pending;
  var failures = 0;
  function parseIndex(data) {
    const { columns, keys, sheets } = data ?? {};
    const validKeys = Array.isArray(keys) && keys.length > 0 && keys.every((k) => typeof k === "string" && k.length) && new Set(keys).size === keys.length;
    const validSheets = Array.isArray(sheets) && sheets.length > 0 && sheets.every((s, i) => s && Number.isSafeInteger(s.size) && s.size > (i ? sheets[i - 1].size : 0) && typeof s.file === "string" && /^coin-logos-[a-f0-9]{12}\.webp$/.test(s.file));
    if (!Number.isSafeInteger(columns) || columns < 1 || !validKeys || !validSheets) throw Error("Invalid logo index");
    const exact = new Map(data.keys.map((k, i) => [k, i])), folded = new Map(data.keys.map((k, i) => [k.toUpperCase(), i]));
    return { ...data, tile(keys2) {
      for (const key of keys2) {
        const i = exact.get(key) ?? folded.get(key.toUpperCase());
        if (i !== void 0) return i;
      }
    } };
  }
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE));
    current = parseIndex(saved.data);
    until = Math.min(Number(saved.until) || 0, Date.now() + REFRESH_MS);
  } catch {
  }
  var cachedIndex = () => current;
  async function logoIndex() {
    if (Date.now() < until) return current;
    if (!pending) pending = (async () => {
      try {
        const response = await fetch(INDEX, { cache: "no-cache", signal: AbortSignal.timeout(2e4) });
        if (!response.ok) throw Error(`Logo index HTTP ${response.status}`);
        const data = await response.json();
        current = parseIndex(data);
        until = Date.now() + REFRESH_MS;
        failures = 0;
        try {
          localStorage.setItem(STORAGE, JSON.stringify({ data, until }));
        } catch {
        }
      } catch (error) {
        until = Date.now() + Math.min(REFRESH_MS, 2e3 * 2 ** Math.min(failures++, 8));
        console.warn("Logo index unavailable", error);
      }
      return current;
    })().finally(() => {
      pending = null;
    });
    return pending;
  }

  // src/multichart/pane-bridge.js
  var PaneBridge = Object.freeze({
    host() {
      if (!PANE) return null;
      try {
        return parent.MC || null;
      } catch (err) {
        log.warn("pane-bridge", err);
        return null;
      }
    },
    windowOf(frame2) {
      if (!frame2) return null;
      try {
        return frame2.contentWindow || null;
      } catch (err) {
        log.warn("pane-bridge", err);
        return null;
      }
    }
  });
  window.PaneBridge = PaneBridge;

  // src/chart/cache.js
  var cache = /* @__PURE__ */ new Map();
  function stash() {
    if (!state.curKey || !state.data.length)
      return;
    cache.delete(state.curKey);
    cache.set(state.curKey, { d: state.data, nm: state.noMore });
    if (cache.size > 32)
      cache.delete(cache.keys().next().value);
  }

  // src/chart/price-scale.js
  var PRICE_SCALE_STORAGE_KEY = KEYS.priceScaleMode;
  var PRICE_SCALE_API = LightweightCharts.PriceScaleMode || {};
  var PRICE_SCALE_MODES = {
    linear: PRICE_SCALE_API.Normal ?? 0,
    log: PRICE_SCALE_API.Logarithmic
  };
  var priceScaleMode = store.get(PRICE_SCALE_STORAGE_KEY, "linear") === "log" ? "log" : "linear";
  var scaleWarningTimer = 0;
  function hasOnlyPositiveOhlc(bars) {
    return bars.every((b) => [b.open, b.high, b.low, b.close].every((v) => Number.isFinite(v) && v > 0));
  }
  function showPriceScaleWarning(message) {
    const el2 = $("scaleWarning");
    if (!el2) return;
    el2.textContent = message;
    el2.hidden = false;
    clearTimeout(scaleWarningTimer);
    scaleWarningTimer = setTimeout(() => {
      el2.hidden = true;
    }, 5500);
  }
  function syncCanvasScale() {
    for (const mode2 of ["linear", "log"]) {
      const radio = $("scale-" + mode2);
      if (radio) radio.checked = mode2 === priceScaleMode;
    }
  }
  function getPriceScaleMode() {
    return priceScaleMode;
  }
  function setPriceScaleMode(nextMode, { persist = true, warn = true } = {}) {
    if (!(nextMode in PRICE_SCALE_MODES)) return false;
    if (nextMode === "log" && state.data.length && !hasOnlyPositiveOhlc(state.data)) {
      if (warn) showPriceScaleWarning("Log scale requires positive OHLC prices. Linear scale remains active for this dataset.");
      return false;
    }
    const mode2 = PRICE_SCALE_MODES[nextMode];
    if (mode2 == null || !chart.priceScale("right")?.applyOptions) {
      if (warn) showPriceScaleWarning("This chart library version does not expose logarithmic price scaling.");
      return false;
    }
    priceScaleMode = nextMode;
    chart.priceScale("right").applyOptions({ mode: mode2 });
    syncCanvasScale();
    if (persist) store.set(PRICE_SCALE_STORAGE_KEY, priceScaleMode);
    return true;
  }
  function validatePriceScaleForData(bars = state.data) {
    if (priceScaleMode === "log" && bars.length && !hasOnlyPositiveOhlc(bars)) {
      setPriceScaleMode("linear", { persist: true, warn: false });
      showPriceScaleWarning("Log scale off: invalid or non-positive prices.");
    }
  }
  setPriceScaleMode(priceScaleMode, { persist: false, warn: false });

  // src/data/candle-updates.js
  function applyBar(b) {
    if (features.replay && features.replay.intercept(b))
      return;
    const n = state.data.length;
    if (!n)
      return;
    const l = state.data[n - 1].time;
    if (b.time === l) {
      state.data[n - 1] = b;
      validatePriceScaleForData([b]);
      updateBar(b);
      return;
    }
    if (b.time < l)
      return;
    const ts = chart.timeScale(), rg = ts.getVisibleLogicalRange(), follow = !!rg && rg.from <= n - 1 && rg.to >= n - 1;
    state.data.push(b);
    validatePriceScaleForData([b]);
    updateBar(b);
    syncFut();
    if (follow)
      ts.setVisibleLogicalRange({ from: rg.from + 1, to: rg.to + 1 });
  }

  // src/chart/fit.js
  var fitSoon = () => {
    const generation = state.tok;
    applyResetViewport();
    requestAnimationFrame(() => {
      if (generation === state.tok) applyResetViewport();
    });
  };
  var RESET_VISIBLE_BARS = 250;
  var RESET_RIGHT_OFFSET = 16;
  var RESET_SCALE_MARGIN = 0.1;
  var resetHistoryJob = null;
  function applyResetViewport() {
    const count = state.data.length;
    if (!count) return false;
    if (features.indicators) features.indicators.setMainMargins(RESET_SCALE_MARGIN, RESET_SCALE_MARGIN);
    else chart.priceScale("right").applyOptions({ scaleMargins: { top: RESET_SCALE_MARGIN, bottom: RESET_SCALE_MARGIN } });
    chart.priceScale("right").applyOptions({ autoScale: true });
    const ts = chart.timeScale();
    const first = Math.max(0, count - RESET_VISIBLE_BARS);
    const from = ts.timeToIndex(state.data[first].time) ?? first;
    const to = (ts.timeToIndex(state.data[count - 1].time) ?? count - 1) + RESET_RIGHT_OFFSET;
    state.resettingViewport = true;
    try {
      chart.timeScale().setVisibleLogicalRange({ from, to });
    } finally {
      state.resettingViewport = false;
    }
    return true;
  }
  async function resetChartView() {
    const token = state.tok;
    const key = `${state.sym}|${state.tf}`;
    applyResetViewport();
    if (state.data.length >= RESET_VISIBLE_BARS || state.noMore || !state.data.length) return;
    if (resetHistoryJob?.key === key && resetHistoryJob?.token === token) return;
    const needed = RESET_VISIBLE_BARS - state.data.length;
    const oldestTime = state.data[0].time;
    const signal = state.ctl?.signal;
    const job = { key, token, promise: null };
    job.promise = (async () => {
      try {
        const rows = await getJ(
          EXCHANGE.klinesUrl({ symbol: state.sym, interval: state.tf, limit: needed, endTime: oldestTime * 1e3 - 1 }),
          signal
        );
        if (token !== state.tok || key !== `${state.sym}|${state.tf}` || !Array.isArray(rows)) return;
        const older = rows.map(candle).filter((b) => Number.isFinite(b.time) && b.time < state.data[0].time);
        if (rows.length < needed) state.noMore = true;
        if (!older.length) {
          state.noMore = true;
          return;
        }
        state.data = older.concat(state.data);
        validatePriceScaleForData();
        setBars(state.data);
        features.indicators && features.indicators.full();
        applyResetViewport();
      } catch (e) {
        if (e?.name !== "AbortError") log.warn("reset-chart-history", e);
      } finally {
        if (resetHistoryJob === job) resetHistoryJob = null;
      }
    })();
    resetHistoryJob = job;
    await job.promise;
  }

  // src/data/older-history.js
  var _olderErrorBackoff = 0;
  var OLDER_PAGE_LIMIT = 500;
  var OLDER_PARALLEL_PAGES = 4;
  var OLDER_LOAD_TRIGGER_BARS = 1e3;
  var OLDER_PREFETCH_DELAY_MS = 700;
  var OLDER_ERROR_BACKOFF_MS = 4e3;
  var olderPrefetch = null;
  async function requestOlderBatch(symbol, interval, firstTimeMs, signal) {
    const stepMs = interval === "1M" ? 0 : TFMS[interval] || 0;
    const pageCount = stepMs ? OLDER_PARALLEL_PAGES : 1, newestEnd = firstTimeMs - 1;
    const settled = await Promise.allSettled(Array.from({ length: pageCount }, (_, page) => getJ(EXCHANGE.klinesUrl({ symbol, interval, limit: OLDER_PAGE_LIMIT, endTime: newestEnd - page * OLDER_PAGE_LIMIT * stepMs }), signal)));
    const pages = [];
    for (const result of settled) {
      if (result.status !== "fulfilled" || !Array.isArray(result.value))
        break;
      pages.push(result.value);
    }
    if (!pages.length) {
      const failure = settled[0];
      if (failure.status === "rejected")
        throw failure.reason;
      throw new Error("Invalid older-history response: expected an array");
    }
    const seen = /* @__PURE__ */ new Set(), rows = [];
    for (const reply of pages)
      for (const row of reply)
        if (row[0] < firstTimeMs && !seen.has(row[0])) {
          seen.add(row[0]);
          rows.push(row);
        }
    rows.sort((a, b) => a[0] - b[0]);
    return { rows, exhausted: pages.length === pageCount && pages[pageCount - 1].length < OLDER_PAGE_LIMIT };
  }
  function fetchOlderBatch() {
    const key = `${state.sym}|${state.tf}|${state.data[0].time}`;
    if (olderPrefetch && olderPrefetch.key === key)
      return olderPrefetch.promise;
    const promise = requestOlderBatch(state.sym, state.tf, state.data[0].time * 1e3, state.ctl && state.ctl.signal);
    olderPrefetch = { key, promise };
    promise.catch(() => {
      if (olderPrefetch && olderPrefetch.promise === promise) olderPrefetch = null;
    });
    return promise;
  }
  var SLOW_CONNECTION_TYPES = /* @__PURE__ */ new Set(["slow-2g", "2g", "3g"]);
  function prefetchWouldWasteData() {
    const connection = navigator.connection;
    return document.hidden || !!(connection && (connection.saveData || SLOW_CONNECTION_TYPES.has(connection.effectiveType)));
  }
  function prefetchOlder() {
    clearTimeout(olderPrefetchTimer);
    const my = state.tok;
    olderPrefetchTimer = setTimeout(() => {
      if (my !== state.tok || state.noMore || state.loadingOld || !state.data.length || prefetchWouldWasteData())
        return;
      fetchOlderBatch().catch(() => {
      });
    }, OLDER_PREFETCH_DELAY_MS);
  }
  var olderPrefetchTimer = 0;
  var olderRetryTimer = 0;
  var HISTORY_LOADING_TEXT = "Loading history\u2026";
  var showHistoryBadge = () => {
    const badge = $("ld");
    badge.textContent = HISTORY_LOADING_TEXT;
    badge.style.display = "block";
  };
  var hideHistoryBadge = () => {
    $("ld").style.display = "none";
  };
  var isLeftEdgeEmpty = () => {
    const range = chart.timeScale().getVisibleLogicalRange();
    return !!range && range.from < 0;
  };
  function scheduleOlderRetry() {
    clearTimeout(olderRetryTimer);
    const my = state.tok;
    olderRetryTimer = setTimeout(() => {
      if (my === state.tok && !state.noMore && nearLeftEdge()) loadOlder();
    }, Math.max(0, _olderErrorBackoff - Date.now()) + 50);
  }
  var olderLead = (range) => Math.max(OLDER_LOAD_TRIGGER_BARS, range.to - range.from);
  var nearLeftEdge = () => {
    const range = chart.timeScale().getVisibleLogicalRange();
    return !!range && range.from < olderLead(range);
  };
  async function loadOlder() {
    if (state.loadingOld || state.noMore || !state.data.length)
      return;
    if (_olderErrorBackoff && Date.now() < _olderErrorBackoff) {
      if (isLeftEdgeEmpty()) showHistoryBadge();
      scheduleOlderRetry();
      return;
    }
    state.loadingOld = true;
    showHistoryBadge();
    const my = state.tok;
    try {
      const batch = await fetchOlderBatch();
      if (my !== state.tok || !batch)
        return;
      if (batch.exhausted)
        state.noMore = true;
      if (!batch.rows.length) {
        state.noMore = true;
        return;
      }
      const add = batch.rows.map(candle), rg = chart.timeScale().getVisibleLogicalRange();
      state.data = add.concat(state.data);
      validatePriceScaleForData();
      setBars(state.data);
      features.indicators && features.indicators.full();
      if (rg)
        chart.timeScale().setVisibleLogicalRange({ from: rg.from + add.length, to: rg.to + add.length });
      if (!state.noMore)
        fetchOlderBatch().catch(() => {
        });
    } catch (err) {
      if (my !== state.tok || err?.name === "AbortError") return;
      log.warn("older-history", err);
      _olderErrorBackoff = Date.now() + OLDER_ERROR_BACKOFF_MS;
      scheduleOlderRetry();
    } finally {
      if (my === state.tok) {
        state.loadingOld = false;
        if (state.noMore || !isLeftEdgeEmpty() || !_olderErrorBackoff || Date.now() >= _olderErrorBackoff)
          hideHistoryBadge();
      }
    }
    if (my === state.tok && !state.noMore && Date.now() >= _olderErrorBackoff && nearLeftEdge())
      setTimeout(loadOlder, 0);
  }
  chart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
    if (!r || state.resettingViewport || !state.data.length)
      return;
    if (r.from < 0 && !state.noMore)
      showHistoryBadge();
    if (r.from < olderLead(r))
      loadOlder();
  });
  async function ensureDrawingsCovered() {
    const my = state.tok;
    for (let i = 0; i < 20; i++) {
      const st = window.DR && window.DR.store;
      if (!st || !state.data.length || state.noMore || my !== state.tok)
        return;
      let min = Infinity;
      for (const d2 of st.items)
        for (const p of d2.points)
          if (p.time < min)
            min = p.time;
      if (!(min < state.data[0].time))
        return;
      if (state.loadingOld) {
        await new Promise((r) => setTimeout(r, 150));
        continue;
      }
      await loadOlder();
    }
  }

  // src/data/history.js
  var LOAD_RETRY_BASE = 3e3;
  var LOAD_RETRY_MAX = 6e4;
  function showLoadError(msg) {
    dropSkeleton();
    const ld = $("ld");
    ld.textContent = msg;
    ld.style.display = "block";
  }
  function retryLoad(my, msg, slow) {
    const wait = Math.min(LOAD_RETRY_MAX, Math.max(slow ? 3e4 : 0, LOAD_RETRY_BASE * 2 ** state.loadTry++));
    showLoadError(`${msg} in ${Math.round(wait / 1e3)}s\u2026`);
    setTimeout(() => {
      if (my === state.tok)
        loadChart(false, true);
    }, wait);
  }
  async function loadChart(first, force) {
    const my = ++state.tok;
    state.ctl && state.ctl.abort();
    state.ctl = new AbortController();
    const sig = state.ctl.signal, key = state.sym + "|" + state.tf, c = !first && !force && cache.get(key);
    const s = state.map[state.sym];
    if (s)
      applyPrec(s.dec);
    if (c) {
      state.data = c.d;
      state.noMore = c.nm;
      state.loadingOld = false;
      state.curKey = key;
      $("ld").style.display = "none";
      dropSkeleton();
      features.replay && features.replay.afterData();
      validatePriceScaleForData();
      setBars(state.data);
      syncFut();
      const l2 = state.data[state.data.length - 1];
      state.lastClose = l2.close;
      state.lastUp = l2.close >= l2.open;
      state.closeAt = l2.time * 1e3 + (TFMS[state.tf] || 0);
      markRecoveryStart();
      if (state.pend) {
        applyBar(state.pend);
        state.pend = null;
      }
      features.indicators && features.indicators.full();
      fitSoon();
      catchUp(true);
      ensureDrawingsCovered();
      prefetchOlder();
      return;
    }
    const lim = Math.max(LIM, Math.min(1500, features.indicators ? features.indicators.need() : 0));
    const url = EXCHANGE.klinesUrl({ symbol: state.sym, interval: state.tf, limit: lim });
    let k;
    try {
      k = await getJ(url, sig);
    } catch (e) {
      if (my !== state.tok) return;
      if (e && (e.exchangeCode === -1121 || e.exchangeCode === -1120)) {
        showLoadError(`${state.sym} / ${state.tf} is not available on Binance Futures (error ${e.exchangeCode}).`);
        return;
      }
      const d2 = describeError(e);
      if (d2 && my === state.tok)
        retryLoad(my, d2.text + ". Retrying", d2.slow);
      return;
    }
    if (my !== state.tok)
      return;
    if (!Array.isArray(k) || !k.length) {
      const code = k && k.code;
      if (code === -1121 || code === -1120)
        showLoadError(`${state.sym} is not available on Binance Futures (error ${code}).`);
      else
        retryLoad(my, code === -1003 || code === -1015 ? "Rate limited by Binance (error " + code + "). Retrying" : "Exchange returned an unexpected reply" + (code ? " (error " + code + ")" : "") + ". Retrying", code === -1003 || code === -1015);
      return;
    }
    state.loadTry = 0;
    $("ld").textContent = "Loading history\u2026";
    state.data = k.map(candle);
    state.noMore = k.length < lim;
    state.loadingOld = false;
    state.curKey = key;
    $("ld").style.display = "none";
    dropSkeleton();
    features.replay && features.replay.afterData();
    validatePriceScaleForData();
    setBars(state.data);
    syncFut();
    const l = k[k.length - 1];
    state.lastClose = +l[4];
    state.lastUp = +l[4] >= +l[1];
    state.closeAt = l[6] + 1;
    if (state.pend && state.pend.time >= state.data[state.data.length - 1].time) {
      applyBar(state.pend);
      state.lastClose = state.pend.close;
      state.lastUp = state.pend.close >= state.pend.open;
      state.closeAt = state.pend.T + 1;
    }
    state.pend = null;
    features.indicators && features.indicators.full();
    fitSoon();
    ensureDrawingsCovered();
    prefetchOlder();
  }

  // src/data/symbol-switch.js
  appEvents.on(APP_EVENTS.TIMEFRAME_CHANGED, () => {
    resetState();
    loadChart();
    syncWS();
    header();
  });
  function resetState() {
    features.replay && features.replay.beforeSwitch();
    stash();
    state.tok++;
    state.loadTry = 0;
    $("ld").textContent = "Loading history\u2026";
    state.ctl && state.ctl.abort();
    setBars([]);
    fut.setData([]);
    state.data = [];
    state.noMore = false;
    state.loadingOld = false;
    state.lastClose = null;
    state.closeAt = 0;
    state.pend = null;
    state.curKey = "";
    features.indicators && features.indicators.clear();
  }

  // src/data/history-sync.js
  var recoveryCursor = null;
  function hasPendingRecovery() {
    return recoveryCursor?.token === state.tok;
  }
  function markRecoveryStart() {
    if (state.data.length && recoveryCursor?.token !== state.tok)
      recoveryCursor = { token: state.tok, time: state.data[state.data.length - 1].time };
  }
  async function catchUp(force) {
    if (state.cuBusy === state.tok || !state.data.length || features.replay && features.replay.on()) return;
    const now = Date.now();
    if (!force && now - state.cuT < 4e3) return;
    state.cuT = now;
    markRecoveryStart();
    const my = state.tok, start = recoveryCursor.time;
    if (now - start * 1e3 > 900 * (TFMS[state.tf] || 6e4)) {
      resetState();
      loadChart(false, true);
      return;
    }
    const before = /* @__PURE__ */ new Map();
    for (let i = state.data.length - 1; i >= 0 && state.data[i].time >= start; --i) before.set(state.data[i].time, state.data[i]);
    state.cuBusy = my;
    try {
      const k = await getJ(EXCHANGE.klinesUrl({ symbol: state.sym, interval: state.tf, startTime: start * 1e3, limit: 1e3 }), state.ctl && state.ctl.signal);
      if (my !== state.tok || !Array.isArray(k) || !k.length || features.replay && features.replay.on()) return;
      const merged = new Map(state.data.map((b) => [b.time, b]));
      for (const row2 of k) {
        const b = candle(row2), live = merged.get(b.time);
        if (!live || live === before.get(b.time)) merged.set(b.time, b);
      }
      state.data = [...merged.values()].sort((a, b) => a.time - b.time);
      const tail = state.data[state.data.length - 1], row = k[k.length - 1];
      state.lastClose = tail.close;
      state.lastUp = tail.close >= tail.open;
      if (tail.time * 1e3 === row[0]) state.closeAt = row[6] + 1;
      validatePriceScaleForData();
      setBars(state.data);
      syncFut();
      features.indicators && features.indicators.full();
      recoveryCursor = null;
    } catch (err) {
      log.warn("history-sync", err);
    } finally {
      if (state.cuBusy === my) state.cuBusy = false;
    }
  }

  // src/data/daily-open.js
  var dayStart = () => {
    const d2 = /* @__PURE__ */ new Date();
    return Date.UTC(d2.getUTCFullYear(), d2.getUTCMonth(), d2.getUTCDate());
  };
  var opBusy = false;
  var opRetry = 0;
  var OP_WORKERS = 56;
  var PROGRESS_PAINT_MS = 250;
  state.dailyDayMs = dayStart();
  state.dailyOpens = (() => {
    const o = store.get(KEYS.dopen, {});
    return o.day === state.dailyDayMs ? o.m : {};
  })();
  var calc = (s) => s.o && s.p != null ? (+s.p - s.o) / s.o * 100 : 0;
  var lacksOpen = (s, day) => !s.o && s.nk !== day;
  async function loadOpens() {
    if (PANE || opBusy)
      return;
    opBusy = true;
    const day = state.dailyDayMs, shown = new Set(state.vis.map((s) => s.s)), todo = state.all.filter((s) => lacksOpen(s, day)).sort((a, b) => shown.has(b.s) - shown.has(a.s) || b.qv - a.qv);
    const i = todo.findIndex((s) => s.s === state.sym);
    if (i > 0)
      todo.unshift(todo.splice(i, 1)[0]);
    const pending2 = new Map(todo.map((s) => [s.s, s]));
    const takeNext = () => {
      for (const row of state.vis) {
        const onScreen = row && pending2.get(row.s);
        if (onScreen) {
          pending2.delete(row.s);
          return onScreen;
        }
      }
      const first = pending2.values().next();
      if (first.done)
        return void 0;
      pending2.delete(first.value.s);
      return first.value;
    };
    let stop = false, t = 0;
    const worker = async () => {
      while (pending2.size && !stop) {
        const s = takeNext();
        if (!s)
          break;
        try {
          const k = await getJ(EXCHANGE.klinesUrl({ symbol: s.s, interval: "1d", limit: 1 }));
          if (day !== state.dailyDayMs)
            return;
          if (!Array.isArray(k)) {
            stop = true;
            return;
          }
          const open = k[0] && k[0][0] >= day ? +k[0][1] : 0;
          if (open > 0) {
            s.o = open;
            state.dailyOpens[s.s] = s.o;
            s.c = calc(s);
          } else
            s.nk = day;
        } catch (_) {
          stop = true;
        }
        if (Date.now() - t > PROGRESS_PAINT_MS) {
          t = Date.now();
          appEvents.emit(APP_EVENTS.WATCHLIST_REFRESH);
          if (day === state.dailyDayMs)
            store.set(KEYS.dopen, { day, m: state.dailyOpens });
        }
      }
    };
    await Promise.all(Array.from({ length: OP_WORKERS }, worker));
    opBusy = false;
    appEvents.emit(APP_EVENTS.WATCHLIST_REFRESH);
    if (day !== state.dailyDayMs)
      return void loadOpens();
    store.set(KEYS.dopen, { day, m: state.dailyOpens });
    if (stop)
      setTimeout(loadOpens, Math.min(6e4, 6e3 * 2 ** opRetry++));
    else {
      opRetry = 0;
      if (state.all.some((s) => lacksOpen(s, day)))
        loadOpens();
    }
  }
  function checkDay() {
    if (PANE)
      return;
    const d2 = dayStart();
    if (d2 === state.dailyDayMs)
      return;
    state.dailyDayMs = d2;
    state.dailyOpens = {};
    state.all.forEach((s) => {
      s.o = 0;
      s.c = 0;
    });
    header();
    loadOpens();
  }

  // src/data/ticker-data.js
  var HIDDEN_COINS = /* @__PURE__ */ new Set(["USDCUSDT", "BTCDOMUSDT"]);
  var UNSAFE_SYMBOL_CHARS = /[\x00-\x20<>"'`&]/;
  var coinStatsInfo = { total: 0, shown: 0, dated: 0, notUsdt: 0, hidden: 0 };
  window.coinStats = () => ({ ...coinStatsInfo, inWatchlist: state.all.length });
  var previousListing = null;
  var currentListing = null;
  var missingMarketSymbol = (symbol) => !!previousListing && !previousListing.has(symbol) && !currentListing.has(symbol);
  function ingest(arr, preview = false) {
    const st = { total: arr.length, shown: 0, dated: 0, notUsdt: 0, hidden: 0 };
    for (const t of arr) {
      if (!t || typeof t.symbol !== "string" || typeof t.lastPrice !== "string" || !isFinite(+t.lastPrice))
        continue;
      const n = t.symbol;
      if (n.includes("_")) {
        st.dated++;
        continue;
      }
      if (!n.endsWith("USDT")) {
        st.notUsdt++;
        continue;
      }
      if (HIDDEN_COINS.has(n) || UNSAFE_SYMBOL_CHARS.test(n)) {
        st.hidden++;
        continue;
      }
      st.shown++;
      let s = state.map[n];
      const p = t.lastPrice;
      if (!s) {
        s = state.map[n] = { s: n, b: n.slice(0, -4), p, c: 0, o: state.dailyOpens[n] || 0, qv: 0, d: "", dec: (p.split(".")[1] || "").length };
        state.all.push(s);
      }
      if (!(s.t && Date.now() - s.t < 5e3)) {
        s.d = +p > +s.p ? "up" : +p < +s.p ? "dn" : s.d;
        s.p = p;
      }
      s.dec = (p.split(".")[1] || "").length;
      const volume = t.quoteVolume;
      if ((typeof volume === "number" || typeof volume === "string" && volume.trim() !== "") && Number.isFinite(+volume) && +volume >= 0)
        s.qv = +volume;
      s.c = calc(s);
    }
    if (preview) return;
    if (arr.length > 100 && arr.length >= state.all.length / 2) {
      const live = new Set(arr.map((t) => t && t.symbol));
      previousListing = currentListing;
      currentListing = live;
      const keep = state.all.filter((s) => !missingMarketSymbol(s.s));
      if (keep.length !== state.all.length) {
        state.all.length = 0;
        state.all.push(...keep);
        for (const k in state.map)
          if (missingMarketSymbol(k))
            delete state.map[k];
      }
    }
    coinStatsInfo = st;
  }
  function startDirectory() {
    const saved = store.get(KEYS.tickerPreview, null);
    if (saved && Date.now() - saved.time < 864e5 && Array.isArray(saved.rows)) {
      for (const row of saved.rows) {
        if (!Array.isArray(row)) continue;
        const [n, dec, qv] = row;
        if (typeof n !== "string" || !n.endsWith("USDT") || n.includes("_") || UNSAFE_SYMBOL_CHARS.test(n) || HIDDEN_COINS.has(n) || state.map[n]) continue;
        state.all.push(state.map[n] = { s: n, b: n.slice(0, -4), dec: Number.isInteger(dec) && dec >= 0 && dec <= 20 ? dec : 2, qv: +qv || 0, p: null, c: 0, o: state.dailyOpens[n] || 0, d: "" });
      }
      if (state.all.length) {
        appEvents.emit(APP_EVENTS.WATCHLIST_REFRESH);
        dropSkeleton();
        loadOpens();
      }
    }
    (async () => {
      if (coinStatsInfo.shown) return;
      try {
        const prices = await http.getJSON(EXCHANGE.tickerPricesUrl(), { timeout: 6500, retries: 0 });
        if (coinStatsInfo.shown || !Array.isArray(prices)) return;
        ingest(prices.filter(Boolean).map((t) => ({ symbol: t.symbol, lastPrice: t.price })), true);
        if (state.all.length) {
          appEvents.emit(APP_EVENTS.WATCHLIST_REFRESH);
          dropSkeleton();
          loadOpens();
        }
      } catch (_) {
      }
    })();
  }
  async function refresh(first, force) {
    if (PANE)
      return void appEvents.emit(APP_EVENTS.PANE_REFRESH);
    if (!first && !force && Date.now() - state.tickerLastRef < 45e3)
      return;
    state.tickerLastRef = Date.now();
    checkDay();
    try {
      const arr = await getJ(EXCHANGE.ticker24hUrl());
      if (!Array.isArray(arr))
        throw new HttpError("unexpected 24h ticker reply", 0, 0, "parse");
      ingest(arr);
      if (coinStatsInfo.shown) {
        dropSkeleton();
        store.set(KEYS.tickerPreview, { time: Date.now(), rows: state.all.map((s) => [s.s, s.dec, s.qv]) });
      }
      mcapApply();
      if (state.all.length) loadMarketCaps();
      appState.notify("tickers");
      appEvents.emit(APP_EVENTS.WATCHLIST_REFRESH);
      if (first && !state.map[state.sym] && state.map.BTCUSDT) {
        resetState();
        setSym("BTCUSDT");
        loadChart();
        syncWS();
      }
      if (state.map[state.sym]) applyPrec(state.map[state.sym].dec);
      header();
      appEvents.emit(APP_EVENTS.WATCHLIST_REPAINT);
      if (state.all.some((s) => !s.o && s.nk !== state.dailyDayMs))
        loadOpens();
    } catch (e) {
      const d2 = describeError(e);
      if (!state.all.length && d2)
        $("msg").textContent = d2.text;
    }
  }
  appEvents.on(APP_EVENTS.APP_START, () => {
    refresh(true);
    if (!PANE) startDirectory();
    loadChart(true);
    connect();
  });

  // src/data/websocket.js
  var WS_GAP = 260;
  var WS_BATCH = 60;
  var commands = /* @__PURE__ */ new WeakMap();
  var unconfirmed = /* @__PURE__ */ new Set();
  function subscriptionNotice() {
    let el2 = document.getElementById("marketSubscriptionNotice");
    if (!el2 && unconfirmed.size) {
      el2 = document.createElement("span");
      el2.id = "marketSubscriptionNotice";
      el2.setAttribute("role", "status");
      document.getElementById("tl")?.appendChild(el2);
    }
    if (el2) el2.textContent = unconfirmed.size ? ` \xB7 Feed not confirmed: ${[...unconfirmed].slice(0, 3).join(", ")}` : "";
  }
  function command(sock, msg) {
    let p = commands.get(sock);
    if (!p) commands.set(sock, p = /* @__PURE__ */ new Map());
    p.set(msg.id, { msg, t: setTimeout(() => failed(sock, msg), 15e3) });
    sock.send(JSON.stringify(msg));
  }
  function failed(sock, msg) {
    if (sock.readyState !== 1) return;
    for (const name of msg.params) unconfirmed.add(name);
    subscriptionNotice();
    staleFeed(true);
    sock.close();
  }
  function clearCommands(sock) {
    const p = commands.get(sock);
    if (p) for (const item of p.values()) clearTimeout(item.t);
    commands.delete(sock);
  }
  function frame(sock, text2) {
    let raw;
    try {
      raw = JSON.parse(text2);
    } catch {
      return null;
    }
    if (raw?.data) return raw.data;
    const p = commands.get(sock), item = p?.get(raw?.id);
    if (item) {
      clearTimeout(item.t);
      p.delete(raw.id);
      if (raw.result !== null || raw.code != null) failed(sock, item.msg);
      else if (unconfirmed.size) {
        for (const name of item.msg.params) unconfirmed.delete(name);
        subscriptionNotice();
      }
    }
    return null;
  }
  appEvents.on(APP_EVENTS.STREAMS_CHANGED, () => syncWS());
  var wsSubs = /* @__PURE__ */ new Set();
  var mid = 1;
  var hadWS = false;
  var ciT = 0;
  var ROW_ON = 2400;
  var ROW_OFF = 2600;
  var rowsOn = true;
  var rowT = 0;
  var wsQ = [];
  var wsRetryT = 0;
  var wsTries = 0;
  var wsGot = false;
  var wsQT = 0;
  var wsLast = 0;
  var lastTr = null;
  var trRaf = 0;
  var sharedHost = () => PANE && PaneBridge.host();
  function wanted() {
    const w2 = new Set(PANE ? [] : [EXCHANGE.stream.contractInfo]);
    if (!state.wsIdle) {
      if (!window.mcInactive) w2.add(EXCHANGE.stream.aggTrade(state.sym));
      w2.add(EXCHANGE.stream.kline(state.sym, state.tf));
    }
    appEvents.collect(APP_EVENTS.STREAM_REQUEST, { idle: state.wsIdle }).forEach((stream) => w2.add(stream));
    if (!PANE) for (const streams of window.MC?.paneStreams?.values() ?? []) for (const stream of streams) w2.add(stream);
    if (state.wsIdle)
      return w2;
    if (!PANE && !document.hidden && rowsOn)
      state.vis.forEach((s) => s.s && s.s !== state.sym && w2.add(EXCHANGE.stream.miniTicker(s.s)));
    return w2;
  }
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
    command(state.wsSock, m);
    m.params.forEach((p) => m.method === "SUBSCRIBE" ? wsSubs.add(p) : wsSubs.delete(p));
    if (wsQ.length)
      wsQT = setTimeout(pump, WS_GAP);
  }
  var spillSockets = [];
  function disposeShard(shard) {
    clearTimeout(shard.timer);
    shard.closed = true;
    if (shard.socket) {
      clearCommands(shard.socket);
      shard.socket.onclose = shard.socket.onmessage = shard.socket.onopen = null;
      shard.socket.close();
    }
  }
  function flushShard(s) {
    if (s.timer || s.socket?.readyState !== 1) return;
    const del = [...s.sent].filter((x) => !s.want.has(x));
    const batch = (del.length ? del : [...s.want].filter((x) => !s.sent.has(x))).slice(0, WS_BATCH);
    if (!batch.length) return;
    command(s.socket, { method: del.length ? "UNSUBSCRIBE" : "SUBSCRIBE", params: batch, id: mid++ });
    for (const name of batch) {
      if (del.length) s.sent.delete(name);
      else s.sent.add(name);
    }
    s.timer = setTimeout(() => {
      s.timer = 0;
      flushShard(s);
    }, WS_GAP);
  }
  function connectShard(s) {
    s.timer = 0;
    if (s.closed) return;
    const sock = s.socket = new WebSocket(WSU_MARKET);
    sock.onopen = () => {
      s.sent.clear();
      flushShard(s);
      if (s.had) appEvents.emit(APP_EVENTS.STREAM_OPEN, { reconnected: true });
      s.had = true;
    };
    sock.onmessage = (e) => {
      const x = frame(sock, e.data);
      if (!x?.e) return;
      s.fail = 0;
      handleMarketFrame(x, Date.now());
    };
    sock.onclose = () => {
      clearCommands(sock);
      clearTimeout(s.timer);
      if (!s.closed) s.timer = setTimeout(() => connectShard(s), Math.min(3e4, 1e3 * 2 ** Math.min(s.fail++, 5)));
    };
  }
  function splitWanted(all) {
    const names = [...all], size = 1024, extra = Math.max(0, Math.ceil(names.length / size) - 1);
    while (spillSockets.length > extra) disposeShard(spillSockets.pop());
    for (let i = 0; i < extra; i++) {
      const want = new Set(names.slice((i + 1) * size, (i + 2) * size));
      if (spillSockets[i]) {
        spillSockets[i].want = want;
        flushShard(spillSockets[i]);
      } else {
        const s = { want, sent: /* @__PURE__ */ new Set(), fail: 0, timer: 0 };
        spillSockets.push(s);
        connectShard(s);
      }
    }
    return new Set(names.slice(0, size));
  }
  function syncWS() {
    const host = sharedHost();
    if (host?.setPaneStreams) {
      host.setPaneStreams(PANE, [...wanted()]);
      return;
    }
    if (!state.wsSock || state.wsSock.readyState !== 1)
      return;
    const desired = wanted();
    if (unconfirmed.size) {
      for (const name of unconfirmed) if (!desired.has(name)) unconfirmed.delete(name);
      subscriptionNotice();
    }
    const w2 = splitWanted(desired);
    const add = [...w2].filter((x) => !wsSubs.has(x)), del = [...wsSubs].filter((x) => !w2.has(x));
    wsQ.length = 0;
    if (add.length && wsSubs.size <= 1)
      state.wsLastMsg = Date.now();
    for (let i = 0; i < del.length; i += WS_BATCH)
      wsQ.push({ method: "UNSUBSCRIBE", params: del.slice(i, i + WS_BATCH), id: mid++ });
    for (let i = 0; i < add.length; i += WS_BATCH)
      wsQ.push({ method: "SUBSCRIBE", params: add.slice(i, i + WS_BATCH), id: mid++ });
    if (wsQ.length && !wsQT)
      pump();
  }
  function noteEmptyConnection() {
    wsTries++;
  }
  function staleFeed(stale) {
    const notice = document.getElementById("feedStale");
    if (notice && notice.hidden !== !stale) notice.hidden = !stale;
  }
  function wsReset() {
    staleFeed(true);
    if (state.wsSock?.readyState === 1 && !wsGot) noteEmptyConnection();
    markRecoveryStart();
    if (state.wsSock) {
      state.wsSock.onopen = state.wsSock.onmessage = state.wsSock.onclose = null;
      try {
        state.wsSock.close();
      } catch (err) {
        log.warn("websocket", err);
      }
    }
    clearTimeout(wsQT);
    wsQT = 0;
    wsQ.length = 0;
    connect();
  }
  function rowPulse() {
    clearTimeout(rowT);
    rowsOn = !rowsOn;
    syncWS();
    rowT = setTimeout(rowPulse, rowsOn ? ROW_ON : ROW_OFF);
  }
  if (!PANE) rowT = setTimeout(rowPulse, ROW_ON);
  function connect() {
    if (sharedHost()?.setPaneStreams) {
      syncWS();
      return;
    }
    while (spillSockets.length) disposeShard(spillSockets.pop());
    clearTimeout(wsRetryT);
    wsRetryT = 0;
    if (state.wsSock) {
      state.wsSock.onopen = state.wsSock.onmessage = state.wsSock.onclose = null;
      try {
        state.wsSock.close();
      } catch (err) {
        log.warn("websocket", err);
      }
    }
    const socket = state.wsSock = new WebSocket(WSU_MARKET);
    wsGot = false;
    state.wsSock.onopen = () => {
      if (state.wsSock !== socket) return;
      wsSubs = /* @__PURE__ */ new Set();
      wsQ.length = 0;
      wsLast = 0;
      state.wsLastMsg = state.chartFeedAt = Date.now();
      syncWS();
      appEvents.emit(APP_EVENTS.STREAM_OPEN, { reconnected: hadWS });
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
      if (!wsGot) noteEmptyConnection();
      wsRetryT = setTimeout(connect, wsGot ? 1e3 : Math.min(8e3, 1e3 * 2 ** (wsTries - 1)));
    };
    state.wsSock.onmessage = (e) => {
      if (state.wsSock !== socket) return;
      const x = frame(socket, e.data);
      if (!x || !["aggTrade", "24hrMiniTicker", "contractInfo", "kline"].includes(x.e)) return;
      const now = Date.now();
      state.wsLastMsg = now;
      if (x.s === state.sym && (x.e === "aggTrade" || x.k?.i === state.tf)) {
        state.chartFeedAt = now;
        staleFeed(false);
      }
      wsGot = true;
      wsTries = 0;
      handleMarketFrame(x, now);
    };
  }
  function handleMarketFrame(x, receivedAt) {
    if (!PANE && window.MC?.paneStreams?.size && (x?.e === "aggTrade" || x?.e === "kline")) {
      const stream = x.e === "aggTrade" ? EXCHANGE.stream.aggTrade(x.s) : EXCHANGE.stream.kline(x.s, x.k.i);
      window.MC.routeFrame(stream, x, receivedAt);
    }
    if (!x)
      return;
    if (x.e === "kline") appEvents.emit(APP_EVENTS.KLINE, { symbol: x.s, interval: x.k.i, kline: x.k });
    if (x.e === "aggTrade") {
      const s = state.map[x.s];
      appEvents.emit(APP_EVENTS.PRICE, { symbol: x.s, price: +x.p });
      if (s && x.p !== s.p) {
        s.d = +x.p > +s.p ? "up" : +x.p < +s.p ? "dn" : s.d;
        s.p = x.p;
        s.t = receivedAt;
        s.c = calc(s);
        appEvents.emit(APP_EVENTS.WATCHLIST_REPAINT);
      }
      if (x.s === state.sym)
        liveTrade(x);
    } else if (x.e === "24hrMiniTicker") {
      const s = state.map[x.s];
      appEvents.emit(APP_EVENTS.PRICE, { symbol: x.s, price: +x.c });
      if (!s || x.s === state.sym && !state.wsIdle || x.c === s.p)
        return;
      s.d = +x.c > +s.p ? "up" : +x.c < +s.p ? "dn" : s.d;
      s.p = x.c;
      s.t = receivedAt;
      s.c = calc(s);
      appEvents.emit(APP_EVENTS.WATCHLIST_REPAINT);
    } else if (x.e === "contractInfo") {
      clearTimeout(ciT);
      ciT = setTimeout(() => refresh(false, true), 4e3);
    } else if (x.e === "kline" && x.s === state.sym && x.k.i === state.tf) {
      const k = x.k, b = bar(k);
      state.skew = x.E - Date.now();
      state.skewOk = true;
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
      } else
        state.pend = b;
    }
  }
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
    if (!t || !n || t.s !== state.sym || state.curKey !== state.sym + "|" + state.tf || features.replay && features.replay.on())
      return;
    const l = state.data[n - 1];
    if (t.T < l.time * 1e3 || state.closeAt && t.T >= state.closeAt)
      return;
    const hi = Math.max(l.high, t.p), lo = Math.min(l.low, t.p);
    if (l.close === t.p && l.high === hi && l.low === lo)
      return;
    const b = Object.assign({}, l, { close: t.p, high: hi, low: lo });
    state.lastClose = b.close;
    state.lastUp = b.close >= b.open;
    applyBar(b);
    features.indicators && features.indicators.tick();
  }

  // src/ui/context-menu.js
  var ctx = $("ctx");
  var ctxFn = [];
  function showMenu(x, y, items, { compact = false, above = false } = {}) {
    ctx.classList.toggle("rail-menu", above);
    ctx.classList.toggle("ctx-compact", compact);
    ctxFn = items.map((i) => i[1]);
    ctx.textContent = "";
    items.forEach((i, n) => {
      const b = document.createElement("button");
      b.dataset.n = n;
      b.textContent = i[0];
      ctx.appendChild(b);
    });
    ctx.hidden = false;
    ctx.style.left = Math.max(0, Math.min(x, innerWidth - ctx.offsetWidth - 4)) + "px";
    ctx.style.top = Math.max(0, Math.min(above ? y - ctx.offsetHeight : y, innerHeight - ctx.offsetHeight - 4)) + "px";
  }
  ctx.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b)
      return;
    const f = ctxFn[+b.dataset.n];
    ctx.hidden = true;
    f && f();
  };
  document.addEventListener("pointerdown", (e) => {
    if (!ctx.contains(e.target))
      ctx.hidden = true;
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape")
      ctx.hidden = true;
  });
  addEventListener("blur", () => {
    ctx.hidden = true;
  });
  addEventListener("wheel", () => {
    ctx.hidden = true;
  }, { passive: true });
  function copyText(t) {
    const fb = () => {
      const a = document.createElement("textarea");
      a.value = t;
      a.style.cssText = "position:fixed;opacity:0";
      document.body.appendChild(a);
      a.select();
      try {
        document.execCommand("copy");
      } catch (err) {
        log.warn("copy-fallback", err);
      }
      a.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(t).catch(fb);
    else
      fb();
  }

  // src/watchlist/interactions.js
  var clearSearch = $("clearSearch");
  var syncSearchClear = () => {
    if (clearSearch) clearSearch.hidden = !$("q").value;
  };
  function bindWatchlistInteractions({ actSym: actSym2, addSection: addSection2, delSection: delSection2, toggleSec: toggleSec2, renameSec: renameSec2, endEdit: endEdit2 }) {
    syncSearchClear();
    $("list").addEventListener("scroll", sched, { passive: true });
    $("list").onclick = (e) => {
      if (e.target.closest(".nm,.p,.c") && window.getSelection()?.toString()) return;
      if (Date.now() < state.noClick)
        return;
      const arrow2 = e.target.closest(".sec .sc");
      if (arrow2) {
        toggleSec2(arrow2.closest(".sec").dataset.sec);
        return;
      }
      if (e.target.closest(".sec")) return;
      const f = e.target.closest(".fl");
      if (f) {
        toggleFlag(f.dataset.f, f);
        return;
      }
      const r = e.target.closest(".row");
      if (r)
        selectSymbol(r.dataset.s);
    };
    $("list").ondblclick = (e) => {
      const name = e.target.closest(".sec .sn");
      if (name)
        renameSec2(name.closest(".sec").dataset.sec);
    };
    $("list").addEventListener("focusout", (e) => {
      if (e.target.classList.contains("sni"))
        endEdit2(e.target, true);
    });
    $("list").addEventListener("keydown", (e) => {
      const row = e.target.closest(".nm")?.closest(".row");
      if (row) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          selectSymbol(row.dataset.s);
          return;
        }
        const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        if (step) {
          e.preventDefault();
          const next = step > 0 ? row.nextElementSibling : row.previousElementSibling;
          if (next) (next.querySelector(".nm") || next).focus();
          else $("list").scrollTop += step * ROW;
        }
        return;
      }
      if (e.target.classList.contains("sc") && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        toggleSec2(e.target.closest(".sec").dataset.sec);
        return;
      }
      if (!e.target.classList.contains("sni")) return;
      if (e.key === "Enter") e.target.blur();
      else if (e.key === "Escape") endEdit2(e.target, false);
    });
    $("list").oncontextmenu = (e) => {
      if (e.target.closest(".nm,.p,.c") && (window.getSelection()?.toString() || e.pointerType === "touch")) return;
      e.preventDefault();
      if (state.dg && state.dg.on)
        return;
      const h = e.target.closest(".sec"), r = e.target.closest(".row:not(.sec)");
      if (h)
        showMenu(e.clientX, e.clientY, [["Rename section", () => renameSec2(h.dataset.sec)], ["Delete section", () => delSection2(h.dataset.sec)]]);
      else
        showMenu(e.clientX, e.clientY, [["Add section", () => addSection2(r && r.dataset.s)]]);
    };
    $("cols").onclick = (e) => {
      if (e.target.closest(".gr"))
        return;
      const k = e.target.closest("span")?.dataset.k;
      if (!k)
        return;
      const first = -1;
      if (state.sortKey !== k) {
        state.sortKey = k;
        state.sortDir = first;
      } else
        state.sortDir = -state.sortDir;
      buildView();
      $("list").scrollTop = 0;
      sched();
    };
    const faKeyMap = {
      "\u0636": "q",
      "\u0635": "w",
      "\u062B": "e",
      "\u0642": "r",
      "\u0641": "t",
      "\u063A": "y",
      "\u0639": "u",
      "\u0647": "i",
      "\u062E": "o",
      "\u062D": "p",
      "\u062C": "[",
      "\u0686": "]",
      "\u067E": "\\",
      "\u0634": "a",
      "\u0633": "s",
      "\u06CC": "d",
      "\u064A": "d",
      "\u0628": "f",
      "\u0644": "g",
      "\u0627": "h",
      "\u0622": "h",
      "\u062A": "j",
      "\u0646": "k",
      "\u0645": "l",
      "\u06A9": ";",
      "\u0643": ";",
      "\u06AF": "'",
      "\u0638": "z",
      "\u0637": "x",
      "\u0632": "c",
      "\u0631": "v",
      "\u0630": "b",
      "\u062F": "n",
      "\u0626": "m",
      "\u0621": "m",
      "\u0624": ",",
      "\u0648": ",",
      "\u060C": ",",
      "\u061F": "?",
      "\u0698": "C"
    };
    const englishSearchText = (value) => Array.from(value, (ch) => faKeyMap[ch] ?? ch).join("");
    if (clearSearch) clearSearch.addEventListener("click", () => {
      const search = $("q");
      if (!search.value) return;
      search.value = "";
      search.dispatchEvent(new Event("input", { bubbles: true }));
      search.focus({ preventScroll: true });
    });
    $("q").oninput = (e) => {
      const converted = englishSearchText(e.target.value);
      if (converted !== e.target.value) {
        const pos = e.target.selectionStart;
        e.target.value = converted;
        try {
          e.target.setSelectionRange(pos, pos);
        } catch (err) {
          log.warn("watchlist-sections", err);
        }
      }
      state.query = converted;
      syncSearchClear();
      buildView();
      $("list").scrollTop = 0;
      sched();
    };
    const isSearchTypingTarget = (t) => !!(t && (t.isContentEditable || t.closest?.('input,textarea,select,[contenteditable="true"]')));
    document.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || isSearchTypingTarget(e.target))
        return;
      const typedKey = englishSearchText(e.key).toUpperCase();
      if (!/^[A-Z]$/.test(typedKey))
        return;
      const search = $("q");
      if (!search || search.disabled)
        return;
      e.preventDefault();
      search.focus({ preventScroll: true });
      search.value += typedKey;
      search.dispatchEvent(new Event("input", { bubbles: true }));
    }, true);
    let selT = 0;
    function selectSymbol(s, kb) {
      const fromSearch = !!(state.query || $("q").value);
      if (fromSearch) {
        state.query = "";
        $("q").value = "";
        syncSearchClear();
        const sectionId = gidOf(s);
        const section = state.secs.find((x) => x.id === sectionId);
        if (section && section.c) {
          section.c = false;
          saveSecs();
        }
        buildView();
        const targetIndex = state.rows.findIndex((row) => row && row.s === s);
        if (targetIndex >= 0) {
          const list = $("list");
          list.scrollTop = Math.max(0, targetIndex * ROW);
          sched();
          requestAnimationFrame(() => {
            const currentIndex = state.rows.findIndex((row) => row && row.s === s);
            if (currentIndex >= 0) {
              list.scrollTop = currentIndex * ROW;
              sched();
            }
          });
        } else {
          sched();
        }
      }
      if (window.MC && window.MC.routeSelect(s, kb)) {
        sched();
        return;
      }
      if (s === state.sym)
        return;
      setSym(s);
      store.set(SAVED_SYMBOL_KEY, state.sym);
      history.replaceState(null, "", "#" + s);
      resetState();
      header();
      sched();
      clearTimeout(selT);
      selT = setTimeout(() => {
        loadChart();
        syncWS();
      }, kb ? 140 : 0);
    }
    appEvents.on(APP_EVENTS.SYMBOL_OPEN, ({ symbol }) => selectSymbol(symbol));
    document.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown" || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
        return;
      const t = e.target, tag = t.tagName;
      if (tag === "INPUT" && t.id !== "q" || tag === "SELECT" || tag === "TEXTAREA" || !state.view.length)
        return;
      e.preventDefault();
      const i = state.view.findIndex((s) => s.s === actSym2()), d2 = e.key === "ArrowDown" ? 1 : -1;
      const n = i < 0 ? d2 > 0 ? 0 : state.view.length - 1 : Math.min(state.view.length - 1, Math.max(0, i + d2));
      if (n === i)
        return;
      selectSymbol(state.view[n].s, true);
      const l = $("list"), top = state.rows.indexOf(state.view[n]) * ROW;
      if (top < l.scrollTop)
        l.scrollTop = top;
      else if (top + ROW > l.scrollTop + l.clientHeight)
        l.scrollTop = top + ROW - l.clientHeight;
      sched();
    });
    function nextCoin() {
      if (!state.view.length)
        return;
      const i = state.view.findIndex((s) => s.s === actSym2()), n = i < 0 ? 0 : (i + 1) % state.view.length;
      selectSymbol(state.view[n].s, true);
      const l = $("list"), top = state.rows.indexOf(state.view[n]) * ROW;
      if (top < l.scrollTop)
        l.scrollTop = top;
      else if (top + ROW > l.scrollTop + l.clientHeight)
        l.scrollTop = top + ROW - l.clientHeight;
      sched();
    }
    document.addEventListener("keydown", (e) => {
      if (isTypingTarget(e.target))
        return;
      if (e.code === "Space" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        nextCoin();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === "KeyR") {
        e.preventDefault();
        e.stopImmediatePropagation();
        resetChartView();
      }
    }, true);
    addEventListener("hashchange", () => {
      const h = location.hash.slice(1).toUpperCase();
      if (h && state.map[h])
        selectSymbol(h);
    });
    appEvents.on(APP_EVENTS.WATCHLIST_REFRESH, () => {
      buildView();
      sched();
    });
    appEvents.on(APP_EVENTS.WATCHLIST_REPAINT, () => sched());
  }

  // src/watchlist/sections.js
  var editing = null;
  var saveSecs = () => {
    store.set(KEYS.secs, state.secs);
    store.set(KEYS.secOf, state.secOf);
  };
  var gidOf = (sy) => state.secs.some((x) => x.id === state.secOf[sy]) ? state.secOf[sy] : 0;
  var ordIx = /* @__PURE__ */ new Map();
  if (!Array.isArray(state.ord))
    state.ord = [];
  var reIx = () => {
    ordIx = new Map(state.ord.map((x, i) => [x, i]));
  };
  reIx();
  function sortList(a) {
    if (state.sortKey) {
      const k = state.sortKey, d2 = state.sortDir;
      a.sort((x, y) => k === "s" ? bySymbolCap(x, y, d2) : d2 * (x[k] - y[k]));
    } else if (state.ord.length) {
      const ix = (z) => ordIx.has(z) ? ordIx.get(z) : 1e9;
      a.sort((x, y) => ix(x.s) - ix(y.s) || byCapDesc(x, y));
    } else
      a.sort(byCapDesc);
    return a;
  }
  function addSection(sx) {
    const id = "s" + Date.now().toString(36);
    if (sx) {
      const gid = gidOf(sx), grp = sortList(state.all.slice()).filter((s) => gidOf(s.s) === gid), i = grp.findIndex((s) => s.s === sx);
      state.secs.splice(gid === 0 ? 0 : state.secs.findIndex((x) => x.id === gid) + 1, 0, { id, n: "New section", c: false });
      for (const s of grp.slice(i))
        state.secOf[s.s] = id;
    } else
      state.secs.push({ id, n: "New section", c: false });
    saveSecs();
    editing = id;
    buildView();
    sched();
  }
  function delSection(id) {
    const i = state.secs.findIndex((x) => x.id === id);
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
    const x = state.secs.find((s) => s.id === id);
    if (!x)
      return;
    x.c = !x.c;
    saveSecs();
    buildView();
    sched();
  }
  function renameSec(id) {
    editing = id;
    buildView();
    sched();
  }
  function endEdit(inp, ok) {
    if (editing === null)
      return;
    const x = state.secs.find((s) => s.id === editing);
    editing = null;
    if (x && ok) {
      x.n = inp.value.trim() || x.n;
      saveSecs();
    }
    buildView();
    sched();
  }
  var secHtml = (x) => `<div class="row sec" data-sec="${esc(x.sec)}"><span class="sc" role="button" tabindex="0" aria-label="${x.closed ? "Expand" : "Collapse"} section">${x.closed ? "\u25B8" : "\u25BE"}</span>${editing === x.sec ? `<input class="sni" maxlength="40" value="${esc(x.name)}">` : `<span class="sn">${esc(x.name)}</span>`}<span class="sk">${x.n}</span></div>`;
  var coinName = (b) => b.replace(/^10{3,}(?=[A-Z])/, "");
  var iconCandidates = (base) => [.../* @__PURE__ */ new Set([base, coinName(base)])];
  globalThis.coinLogoReport = () => {
    const index = cachedIndex();
    const missing = state.all.filter((s) => index && index.tile(iconCandidates(s.b)) === void 0).map((s) => s.b).sort();
    return { total: state.all.length, indexReady: !!index, missingCount: index ? missing.length : null, missing };
  };
  function coinBadge(base) {
    return `<span class="coin-badge" data-logo="${esc(base)}" data-initial="${esc(Array.from(coinName(base))[0] || "")}" aria-hidden="true"></span>`;
  }
  var logoTimer;
  var paintVersion = 0;
  async function loadLogos() {
    if (document.hidden) return;
    const version = ++paintVersion;
    const badges = [...$("in").querySelectorAll(".coin-badge")];
    const width = badges[0]?.getBoundingClientRect().width;
    if (!logoTimer && badges.length) logoTimer = setInterval(loadLogos, 5e3);
    if (!width) return;
    const index = await logoIndex();
    if (!index || version !== paintVersion) return;
    pruneSheets(index.sheets);
    const sheet = selectSheet(index.sheets, width * (globalThis.devicePixelRatio || 1), navigator.connection?.saveData);
    const tiles = badges.map((b) => index.tile(iconCandidates(b.dataset.logo)));
    for (const [i, b] of badges.entries()) if (tiles[i] === void 0 && b.firstChild) b.replaceChildren();
    if (tiles.every((i) => i === void 0)) return;
    const image = await loadSheet(sheet.file);
    if (!image || version !== paintVersion) return;
    for (const [n, b] of badges.entries()) {
      const i = tiles[n], id = sheet.file + ":" + i;
      if (i === void 0 || b.firstChild?.dataset.tile === id) continue;
      const canvas = document.createElement("canvas"), size = sheet.size;
      canvas.width = canvas.height = size;
      canvas.dataset.tile = id;
      const ctx2 = canvas.getContext("2d");
      if (!ctx2) continue;
      ctx2.drawImage(image, i % index.columns * size, Math.floor(i / index.columns) * size, size, size, 0, 0, size, size);
      b.replaceChildren(canvas);
    }
  }
  document.addEventListener("visibilitychange", loadLogos);
  globalThis.addEventListener("online", () => {
    resetFailedSheets();
    loadLogos();
  });
  var nmCls = (b) => {
    const n = coinName(b).length;
    return n > 8 ? " xlong" : n > 5 ? " long" : "";
  };
  var ver = 0;
  function buildView() {
    const q = state.query.trim().toUpperCase();
    const matches = state.all.filter((s) => (!q || s.s.startsWith(q) || coinName(s.b).startsWith(q)) && (!state.flt || state.flags[s.s] === state.flt));
    const items = q ? matches.sort((a, b) => a.b.length - b.b.length || a.b.localeCompare(b.b) || a.s.localeCompare(b.s)) : sortList(matches);
    if (state.secs.length && !q) {
      const g2 = { 0: [] };
      state.secs.forEach((x) => g2[x.id] = []);
      for (const s of items)
        g2[gidOf(s.s)].push(s);
      state.view = [...g2[0]];
      state.rows = [...g2[0]];
      state.fullRows = [...g2[0]];
      for (const x of state.secs) {
        const headerRow = { sec: x.id, name: x.n, closed: x.c, n: g2[x.id].length };
        state.fullRows.push(headerRow, ...g2[x.id]);
        state.rows.push(headerRow);
        if (!x.c) {
          state.view.push(...g2[x.id]);
          state.rows.push(...g2[x.id]);
        }
      }
    } else {
      state.view = items;
      state.rows = items;
      state.fullRows = items;
    }
    ver++;
    $("msg").style.display = state.rows.length ? "none" : "block";
    $("msg").textContent = state.all.length ? state.flt ? "No flagged coins" : "No results" : "Loading\u2026";
    $("sp").style.height = state.rows.length * ROW + "px";
    [...$("cols").children].forEach((c) => {
      const on = c.dataset.k === state.sortKey;
      c.className = on ? "a" + (state.sortDir > 0 ? " asc" : "") : "";
    });
  }
  var raf = 0;
  var actSym = () => window.MC && window.MC.activeSym() || state.sym;
  var sched = () => {
    raf || (raf = requestAnimationFrame(render));
  };
  var cTxt = (s) => s.o && s.p != null ? `${s.c >= 0 ? "" : "\u2212"}${Math.abs(s.c).toFixed(2)}%` : "\u2013";
  var cCls = (s) => s.o && s.p != null ? s.c >= 0 ? "g" : "r" : "";
  function render() {
    raf = 0;
    const l = $("list"), a = Math.max(0, Math.floor(l.scrollTop / ROW) - 2), b = Math.min(state.rows.length, Math.ceil((l.scrollTop + l.clientHeight) / ROW) + 2);
    state.vis = state.rows.slice(a, b);
    $("in").style.transform = `translateY(${a * ROW}px)`;
    const key = a + "|" + b + "|" + ver + "|" + actSym();
    if (key !== state.lastKey) {
      state.lastKey = key;
      const focusFlag = document.activeElement?.classList?.contains("fl");
      const focusedSym = document.activeElement && document.activeElement.closest ? (document.activeElement.closest("#in .row:not(.sec)") || {}).dataset?.s : void 0;
      $("in").innerHTML = state.vis.map((s) => s.sec ? secHtml(s) : `<div class="row${s.s === actSym() ? " act" : ""}${s.s === state.dragS ? " dim" : ""}" data-s="${esc(s.s)}"><button class="fl ${state.flags[s.s] || ""}" data-f="${esc(s.s)}" title="Choose flag color">${FLAG}</button>${coinBadge(s.b)}<button type="button" aria-current="${s.s === actSym()}" class="nm${nmCls(s.b)}"><span class="coin-label">${esc(coinName(s.b))}</span></button><b class="p ${s.d}">${fmtList(s)}</b><b class="c ${cCls(s)}">${cTxt(s)}</b></div>`).join("");
      loadLogos();
      if (focusedSym !== void 0 && !editing) {
        const again = [...$("in").children].find((r) => r.dataset.s === focusedSym);
        if (again) again.querySelector(focusFlag ? ".fl" : ".nm")?.focus({ preventScroll: true });
      }
      if (editing) {
        const i = $("in").querySelector(".sni");
        if (i) {
          i.focus();
          i.select();
        }
      }
    } else {
      for (const r of $("in").children) {
        const s = state.map[r.dataset.s], p = r.querySelector(".p"), c = r.querySelector(".c");
        if (!s)
          continue;
        const t = fmtList(s);
        if (p.textContent !== t)
          p.textContent = t;
        p.className = "p " + s.d;
        const ct = cTxt(s);
        if (c.textContent !== ct)
          c.textContent = ct;
        c.className = "c " + cCls(s);
      }
    }
    if (state.map[state.sym])
      header();
    if (!render.t)
      render.t = setTimeout(() => {
        render.t = 0;
        syncWS();
      }, 250);
  }
  bindWatchlistInteractions({ actSym, addSection, delSection, toggleSec, renameSec, endEdit });
  addEventListener("watch-row-resize", () => {
    buildView();
    sched();
  });

  // src/watchlist/core.js
  var groupThousands = (number) => {
    const [i, d2] = number.split(".");
    return i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (d2 ? "." + d2 : "");
  };
  var fmt = (s) => s.p == null ? "\u2013" : groupThousands((+s.p).toFixed(+s.p > 10 ? Math.min(4, Math.max(2, s.dec)) : s.dec));
  var LIST_DECIMAL_STEPS = [[1e3, 1], [100, 2], [1, 3]];
  var LIST_SIGNIFICANT_DIGITS = 4;
  function listDecimals(price, exchangeDecimals) {
    const step = LIST_DECIMAL_STEPS.find(([minimum]) => price >= minimum);
    const wanted2 = step ? step[1] : price > 0 ? LIST_SIGNIFICANT_DIGITS - 1 - Math.floor(Math.log10(price)) : exchangeDecimals;
    return Math.min(wanted2, exchangeDecimals);
  }
  var fmtList = (s) => s.p == null ? "\u2013" : groupThousands((+s.p).toFixed(listDecimals(+s.p, s.dec)));
  var FLAG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M6 2h2v2h11l-2.5 5 2.5 5H8v8H6z"/></svg>';
  var FLAG_COLORS = [["r", "Red"], ["g", "Green"]];
  var FLAG_OUTLINE = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 2h2v2h11l-2.5 5 2.5 5H8v8H6z"/></svg>';
  for (const k of Object.keys(state.flags))
    if (!FLAG_COLORS.some(([c]) => c === state.flags[k])) delete state.flags[k];
  store.set(KEYS.flags, state.flags);
  function setFlag(k, c) {
    if (c)
      state.flags[k] = c;
    else
      delete state.flags[k];
    store.set(KEYS.flags, state.flags);
    buildView();
    sched();
  }
  function updFltUi() {
    [...$("flt").children].forEach((x) => {
      const active = x.dataset.f === state.flt;
      x.classList.toggle("on", active);
      x.setAttribute("aria-pressed", String(active));
    });
  }
  function setFilter(f) {
    state.flt = f;
    updFltUi();
    buildView();
    $("list").scrollTop = 0;
    sched();
  }
  var flPick = null;
  function closeFlagPicker() {
    if (flPick) {
      flPick.remove();
      flPick = null;
    }
  }
  function toggleFlag(k, anchor) {
    closeFlagPicker();
    const el2 = document.createElement("div");
    el2.id = "flpick";
    const current2 = state.flags[k] || "";
    const options = FLAG_COLORS.filter(([c]) => c !== current2).map(([c, n]) => `<button type="button" class="sw ${c}" data-c="${c}" title="${n} flag" aria-label="${n} flag">${FLAG}</button>`);
    if (current2)
      options.push(`<button type="button" class="sw none" data-c="" title="No flag" aria-label="No flag">${FLAG_OUTLINE}</button>`);
    el2.setAttribute("role", "group");
    el2.setAttribute("aria-label", "Flag");
    el2.innerHTML = options.join("");
    document.body.appendChild(el2);
    const r = anchor.getBoundingClientRect();
    el2.style.left = Math.max(4, Math.min(r.left, innerWidth - el2.offsetWidth - 4)) + "px";
    el2.style.top = Math.max(4, Math.min(r.bottom + 4, innerHeight - el2.offsetHeight - 4)) + "px";
    el2.onclick = (e) => {
      const b = e.target.closest("button");
      if (!b)
        return;
      closeFlagPicker();
      setFlag(k, b.dataset.c);
    };
    flPick = el2;
  }
  document.addEventListener("pointerdown", (e) => {
    if (flPick && !flPick.contains(e.target))
      closeFlagPicker();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape")
      closeFlagPicker();
  });
  addEventListener("wheel", closeFlagPicker, { passive: true });
  addEventListener("blur", closeFlagPicker);
  $("flt").onclick = (e) => {
    const b = e.target.closest("button");
    if (!b)
      return;
    setFilter(b.dataset.f);
  };

  // src/chart/header.js
  var HEADER_DEFAULT = { name: true, values: true, change: false };
  var headerCfg = Object.assign({}, HEADER_DEFAULT);
  (() => {
    const saved = store.get(KEYS.hdr);
    if (saved && typeof saved === "object") {
      for (const k of Object.keys(HEADER_DEFAULT)) if (typeof saved[k] === "boolean") headerCfg[k] = saved[k];
    }
  })();
  function setHeaderOpt(key, on) {
    if (!(key in HEADER_DEFAULT)) return;
    headerCfg[key] = !!on;
    store.set(KEYS.hdr, headerCfg);
    headerValues();
  }
  function resetHeaderCfg() {
    Object.assign(headerCfg, HEADER_DEFAULT);
    store.set(KEYS.hdr, headerCfg);
    headerValues();
  }
  var HEADER_FIELDS = { line: "c", linemk: "c", step: "c", area: "c", baseline: "c", columns: "c", hlcarea: "hlc", hilo: "hl" };
  var HEADER_LABELS = { o: "O", h: "H", l: "L", c: "C" };
  var hdrTime = null;
  var hdrHtml = null;
  var hdrRaf = 0;
  function hdrIndex(t) {
    let lo = 0, hi = state.data.length - 1;
    while (lo <= hi) {
      const mid2 = lo + hi >> 1, v = state.data[mid2].time;
      if (v === t) return mid2;
      if (v < t) lo = mid2 + 1;
      else hi = mid2 - 1;
    }
    return -1;
  }
  var hdrNum = (v, dec) => v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  function headerValues() {
    hdrRaf = 0;
    const tl = $("tl"), ttl = $("ttl"), hv = $("hv");
    let html = "";
    const n = state.data.length;
    if (n && (headerCfg.values || headerCfg.change)) {
      let i = hdrTime == null ? -1 : hdrIndex(hdrTime);
      if (i < 0) i = n - 1;
      const ha = state.chartType === "ha" && state.haArr.length === n, src = ha ? state.haArr : state.data, b = src[i], prev = src[i - 1];
      if (b) {
        const dec = state.map[state.sym] ? state.map[state.sym].dec : Math.min(8, (String(b.close).split(".")[1] || "").length);
        const kind = typeKind();
        const up = b.close >= b.open;
        const col = kind === "line" ? lineCfg.color : up ? state.cUp : state.cDn;
        if (headerCfg.values)
          for (const f of HEADER_FIELDS[state.chartType] || "ohlc")
            html += `<span class="hv-i"><span class="hv-l">${HEADER_LABELS[f]}</span><span class="hv-v">${hdrNum(b[{ o: "open", h: "high", l: "low", c: "close" }[f]], dec)}</span></span>`;
        if (headerCfg.change && prev && prev.close) {
          const d2 = b.close - prev.close, sg = d2 >= 0 ? "+" : "\u2212";
          html += `<span class="hv-i hv-chg">${sg}${hdrNum(Math.abs(d2), dec)} (${sg}${Math.abs(d2 / prev.close * 100).toFixed(2)}%)</span>`;
        }
        if (html) html = `<span class="hv-wrap" style="color:${esc(col)}">${html}</span>`;
      }
    }
    if (html !== hdrHtml) {
      hdrHtml = html;
      hv.innerHTML = html;
    }
    hv.hidden = !html;
    ttl.hidden = !headerCfg.name;
    tl.hidden = ttl.hidden && hv.hidden;
    $("cw").classList.toggle("hdr-off", tl.hidden);
    placeLegend();
  }
  function scheduleHeaderValues() {
    if (!hdrRaf) hdrRaf = requestAnimationFrame(headerValues);
  }
  function placeLegend() {
    const tl = $("tl"), top = tl.hidden ? 8 : tl.offsetTop + tl.offsetHeight + 4;
    $("cw").style.setProperty("--lg-top", top + "px");
  }
  if (window.ResizeObserver) new ResizeObserver(placeLegend).observe($("tl"));
  chart.subscribeCrosshairMove((p) => {
    const t = p && p.point && p.time != null ? p.time : null;
    if (t === hdrTime) return;
    hdrTime = t;
    scheduleHeaderValues();
  });
  addEventListener("charttypechange", scheduleHeaderValues);
  function header() {
    appEvents.emit(APP_EVENTS.HEADER_UPDATED);
    const s = state.map[state.sym], b = state.sym.replace(/USDT$/, ""), tl = Object.keys(TFS).find((k) => TFS[k] === state.tf);
    $("ttl").textContent = `${b} / TetherUS PERPETUAL CONTRACT \xB7 ${tl} \xB7 Binance`;
    headerValues();
    if (!s || !s.o) return;
    const t = (document.documentElement.dataset.alertUnread ? `[${document.documentElement.dataset.alertUnread}] ` : "") + `${fmt(s)} ${b} \xB7 Binance Futures`;
    if (document.title !== t) document.title = t;
  }

  // src/chart/candle-icon.js
  var candleIcon = '<path d="M6 2.5v3M6 14v3.5M14 4v2M14 15v2.5"/><rect x="4" y="5.5" width="4" height="8.5" rx=".6"/><rect x="12" y="6" width="4" height="9" rx=".6"/>';

  // src/ui/color-panel-placement.js
  var VIEWPORT_MARGIN_PX = 8;
  var WINDOW_GAP_PX = 8;
  var clamp2 = (value, min, max) => Math.max(min, Math.min(max, value));
  function placeColorPanelBesideWindow(panel, anchor, windowElement) {
    if (matchMedia("(max-width: 743px), (pointer: coarse) and (max-height: 500px)").matches) {
      const viewport = window.visualViewport;
      const x = viewport?.offsetLeft || 0, y = viewport?.offsetTop || 0;
      const w2 = viewport?.width || innerWidth, h = viewport?.height || innerHeight;
      const box = windowElement.getBoundingClientRect();
      const within = windowElement !== anchor;
      const left2 = Math.max(x + 8, within ? box.left + 4 : x + 8);
      const right = Math.min(x + w2 - 8, within ? box.right - 4 : x + w2 - 8);
      const top2 = Math.max(y + 8, within ? box.top + 4 : y + 8);
      const bottom = Math.min(y + h - 8, within ? box.bottom - 4 : y + h - 8);
      Object.assign(panel.style, { position: "fixed", inset: "auto", left: "0px", top: "0px", margin: "0", zIndex: "1000", boxSizing: "border-box", minWidth: "0", width: Math.min(192, Math.max(1, right - left2)) + "px", maxWidth: "none", maxHeight: Math.max(1, bottom - top2) + "px", overflow: "auto" });
      const origin2 = panel.getBoundingClientRect(), chip = anchor.getBoundingClientRect();
      panel.style.left = clamp2(chip.right - origin2.width, left2, right - origin2.width) - origin2.left + "px";
      panel.style.top = clamp2(chip.bottom + 4 + origin2.height <= bottom ? chip.bottom + 4 : chip.top - 4 - origin2.height, top2, bottom - origin2.height) - origin2.top + "px";
      return;
    }
    panel.style.position = "fixed";
    panel.style.zIndex = "1000";
    panel.style.left = "0px";
    panel.style.top = "0px";
    panel.style.maxHeight = innerHeight - 2 * VIEWPORT_MARGIN_PX + "px";
    const origin = panel.getBoundingClientRect();
    const width = panel.offsetWidth, height = panel.offsetHeight;
    const windowRect = windowElement.getBoundingClientRect(), anchorRect = anchor.getBoundingClientRect();
    const roomRight = innerWidth - windowRect.right - VIEWPORT_MARGIN_PX;
    const roomLeft = windowRect.left - VIEWPORT_MARGIN_PX;
    const needed = width + WINDOW_GAP_PX;
    let left, top;
    if (roomRight >= needed || roomLeft >= needed) {
      const opensRight = roomRight >= needed && (roomRight >= roomLeft || roomLeft < needed);
      left = opensRight ? windowRect.right + WINDOW_GAP_PX : windowRect.left - needed;
      top = anchorRect.top;
    } else {
      left = anchorRect.right - width;
      top = anchorRect.bottom + 4 + height <= innerHeight - VIEWPORT_MARGIN_PX ? anchorRect.bottom + 4 : anchorRect.top - 4 - height;
    }
    left = clamp2(left, VIEWPORT_MARGIN_PX, innerWidth - width - VIEWPORT_MARGIN_PX);
    top = clamp2(top, VIEWPORT_MARGIN_PX, innerHeight - height - VIEWPORT_MARGIN_PX);
    panel.style.left = left - origin.left + "px";
    panel.style.top = top - origin.top + "px";
  }

  // src/chart/palette-targets.js
  var PAL = {};

  // src/chart/background.js
  var BG_DEFAULT = { bg: "#09101c", grid: "#2a2e39", gridOp: 25, gridMode: "Vert and horz", cross: "#5d606b", crossStyle: "Dashed" };
  var GRID_MODES = ["Vert and horz", "Vert only", "Horz only", "None"];
  var LINE_STYLES = { Solid: 0, Dotted: 1, Dashed: 2, "Large dashed": 3 };
  var bgCfg = Object.assign({}, BG_DEFAULT);
  try {
    const saved = store.get(KEYS.bg);
    if (saved && typeof saved === "object") {
      if (/^#[0-9a-f]{6}$/i.test(saved.bg)) bgCfg.bg = saved.bg.toLowerCase() === "#131722" ? BG_DEFAULT.bg : saved.bg;
      if (/^#[0-9a-f]{6}$/i.test(saved.grid)) bgCfg.grid = saved.grid;
      if (Number.isFinite(+saved.gridOp)) bgCfg.gridOp = Math.max(0, Math.min(100, +saved.gridOp));
      if (GRID_MODES.includes(saved.gridMode)) bgCfg.gridMode = saved.gridMode;
      if (/^#[0-9a-f]{6}$/i.test(saved.cross)) bgCfg.cross = saved.cross;
      if (saved.crossStyle in LINE_STYLES) bgCfg.crossStyle = saved.crossStyle;
    }
  } catch (err) {
    log.warn("background", err);
  }
  function bgLuma(hex) {
    const n = parseInt(hex.slice(1), 16);
    return (0.299 * (n >> 16) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) / 255;
  }
  function applyBackground(save = true) {
    const gridCol = rgbaC(bgCfg.grid, bgCfg.gridOp), light = bgLuma(bgCfg.bg) > 0.6, clear = "rgba(0,0,0,0)";
    const vert = bgCfg.gridMode === "Vert and horz" || bgCfg.gridMode === "Vert only", horz = bgCfg.gridMode === "Vert and horz" || bgCfg.gridMode === "Horz only";
    const xh = { color: bgCfg.cross, style: LINE_STYLES[bgCfg.crossStyle] ?? 2 };
    chart.applyOptions({
      layout: { background: { type: "solid", color: bgCfg.bg }, textColor: light ? "#131722" : "#d1d4dc" },
      grid: { vertLines: { color: vert ? gridCol : clear, visible: vert }, horzLines: { color: horz ? gridCol : clear, visible: horz } },
      crosshair: { vertLine: xh, horzLine: xh }
    });
    document.documentElement.style.setProperty("--chart-bg", bgCfg.bg);
    if (save) store.set(KEYS.bg, bgCfg);
  }
  PAL.bg = { hex: () => bgCfg.bg, op: null, set: (v) => {
    bgCfg.bg = v;
  }, commit: () => {
    applyBackground();
  } };
  PAL.grid = { hex: () => bgCfg.grid, op: () => bgCfg.gridOp, set: (v, o) => {
    bgCfg.grid = v;
    if (o != null) bgCfg.gridOp = o;
  }, commit: () => applyBackground() };
  PAL.cross = { hex: () => bgCfg.cross, op: null, set: (v) => {
    bgCfg.cross = v;
  }, commit: () => applyBackground() };
  function renderCanvas() {
    const row = (label2, ctl) => `<div class="st-row"><span class="st-l">${label2}</span><span class="st-c">${ctl}</span></div>`;
    const sel = (k, opts) => `<select data-cv="${k}">${opts.map((o) => `<option${o === bgCfg[k] ? " selected" : ""}>${o}</option>`).join("")}</select>`;
    const tzOpts = TZ_CHOICES.map(([v, label2]) => '<option value="' + v + '"' + (v === tzChoice ? " selected" : "") + ">" + label2 + "</option>").join("");
    const tzSel = '<select data-cv="tz" aria-label="Time zone">' + tzOpts + "</select>";
    return `<div class="st-sec">CHART BASIC STYLES</div>
        ${row("Background", swatch("bg"))}
        ${row("Grid lines", sel("gridMode", GRID_MODES) + swatch("grid"))}
        <div class="st-sec">CROSSHAIR</div>
        ${row("Crosshair", sel("crossStyle", Object.keys(LINE_STYLES)) + swatch("cross"))}
        <div class="st-sec">TIME</div>
        ${row("Time zone", tzSel)}
        <div class="st-sec">SCALE</div>
        ${row("Price scale", `<span class="scale-switch" role="radiogroup" aria-label="Price scale">${[["linear", "Reg"], ["log", "Log"]].map(([value, text2]) => `<label><input id="scale-${value}" type="radio" name="canvas-scale" data-cv="priceScale" value="${value}"${getPriceScaleMode() === value ? " checked" : ""}><span>${text2}</span></label>`).join("")}</span>`)}`;
  }
  function canvasInput(el2) {
    const k = el2.dataset.cv;
    if (!k) return false;
    if (k === "tz") {
      setTimeZone(el2.value);
      return true;
    }
    if (k === "priceScale") {
      if (!setPriceScaleMode(el2.value)) syncCanvasScale();
      return true;
    }
    bgCfg[k] = el2.value;
    applyBackground();
    return true;
  }
  function resetCanvas() {
    Object.assign(bgCfg, BG_DEFAULT);
    applyBackground();
    setPriceScaleMode("linear");
  }
  var lastBackgroundTap = null;
  $("cw").addEventListener("pointerup", (e) => {
    if (e.pointerType !== "touch" || !matchMedia("(pointer: coarse) and (max-width: 743px)").matches) return;
    if (!e.target.closest("#chart") || e.target.closest("#lg,#iset,#pop,#tl,.dr-tb,.dr-fly,.dr-fb,.dr-set,.dr-ta,.dr-svg,[data-dr-ui],#jumpNow")) {
      lastBackgroundTap = null;
      return;
    }
    const rect2 = $("chart").getBoundingClientRect();
    const x = e.clientX - rect2.left, y = e.clientY - rect2.top;
    const plotRight = rect2.width - chart.priceScale("right").width();
    const plotBottom = rect2.height - chart.timeScale().height();
    if (x < 0 || y < 0 || x >= plotRight || y >= plotBottom || candleAt(e)) {
      lastBackgroundTap = null;
      return;
    }
    const now = Date.now(), last = lastBackgroundTap;
    if (last && now - last.time <= 380 && Math.hypot(e.clientX - last.x, e.clientY - last.y) <= 28) {
      lastBackgroundTap = null;
      openBgSet();
    } else lastBackgroundTap = { time: now, x: e.clientX, y: e.clientY };
  }, true);
  appEvents.on(APP_EVENTS.APP_START, () => applyBackground(false));

  // src/chart/candle-colors.js
  var HEX_RE = /^#[0-9a-f]{6}$/i;
  var CANDLE_DEFAULT = {
    body: { on: true, up: DEFAULT_CANDLE_COLORS[0], dn: DEFAULT_CANDLE_COLORS[1], upO: 100, dnO: 100 },
    border: { on: true, up: DEFAULT_CANDLE_COLORS[0], dn: DEFAULT_CANDLE_COLORS[1], upO: 100, dnO: 100 },
    wick: { on: true, up: DEFAULT_CANDLE_COLORS[0], dn: DEFAULT_CANDLE_COLORS[1], upO: 100, dnO: 100 }
  };
  var clampOp = (v) => Math.max(0, Math.min(100, Number.isFinite(+v) ? +v : 100));
  function loadCandleCfg() {
    const cfg = JSON.parse(JSON.stringify(CANDLE_DEFAULT)), saved = store.get(KEYS.cs);
    if (saved && typeof saved === "object") {
      for (const g2 of ["body", "border", "wick"]) {
        const s = saved[g2] || {};
        cfg[g2].on = s.on !== false;
        if (HEX_RE.test(s.up)) cfg[g2].up = s.up;
        if (HEX_RE.test(s.dn)) cfg[g2].dn = s.dn;
        cfg[g2].upO = clampOp(s.upO);
        cfg[g2].dnO = clampOp(s.dnO);
      }
    } else {
      const cc = store.get(KEYS.cc), co = store.get(KEYS.cco);
      for (const g2 of ["body", "border", "wick"]) {
        if (Array.isArray(cc) && HEX_RE.test(cc[0]) && HEX_RE.test(cc[1])) {
          cfg[g2].up = cc[0];
          cfg[g2].dn = cc[1];
        }
        if (Array.isArray(co)) {
          cfg[g2].upO = clampOp(co[0]);
          cfg[g2].dnO = clampOp(co[1]);
        }
      }
    }
    return cfg;
  }
  var candleCfg = window.candleCfg = loadCandleCfg();
  state.cUpOpacity = candleCfg.body.upO;
  state.cDnOpacity = candleCfg.body.dnO;
  state.cUp = candleCfg.body.up;
  state.cDn = candleCfg.body.dn;
  function rgbaC(hex, opacity) {
    const n = parseInt(String(hex).slice(1), 16);
    return `rgba(${n >> 16},${n >> 8 & 255},${n & 255},${clampOp(opacity) / 100})`;
  }
  function applyCandleCfg(save = true) {
    const b = candleCfg.body;
    state.cUp = b.up;
    state.cDn = b.dn;
    state.cUpOpacity = b.upO;
    state.cDnOpacity = b.dnO;
    state.cdCol = "";
    header();
    if (save) {
      store.set(KEYS.cs, candleCfg);
      store.set(KEYS.cc, [state.cUp, state.cDn]);
      store.set(KEYS.cco, [state.cUpOpacity, state.cDnOpacity]);
    }
    restyleChart();
  }
  var pop = $("pop");
  pop.innerHTML = `
    <div class="st-head"><b>Settings</b><button type="button" id="popX" title="Close" aria-label="Close settings">\u2715</button></div>
    <div class="st-main">
        <div class="st-tabs" role="tablist" aria-label="Settings sections">
            <button type="button" role="tab" data-st-tab="symbol"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">${candleIcon}</svg><span>Symbol</span></button>
            <button type="button" role="tab" data-st-tab="canvas"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M3 3h14v14H3zM3 8h14M3 13h14M8 3v14M13 3v14"/></svg><span>Canvas</span></button>
        </div>
        <div class="st-pane" id="stPane"></div>
    </div>
    <div class="st-foot"><div class="st-foot-minor"><button type="button" id="authLogout" class="st-link">Log out</button><button type="button" id="stReset" class="st-link">Reset settings</button></div><button type="button" id="stOk" class="pri">Ok</button></div>
    <div class="st-pal" id="stPal" hidden></div>`;
  var stTab = store.get(KEYS.stTab, "symbol") === "canvas" ? "canvas" : "symbol";
  for (const g2 of ["body", "border", "wick"]) for (const k of ["up", "dn"]) {
    PAL[g2 + "." + k] = { hex: () => candleCfg[g2][k], op: () => candleCfg[g2][k + "O"], set: (v, o) => {
      candleCfg[g2][k] = v;
      if (o != null) candleCfg[g2][k + "O"] = o;
    }, commit: () => applyCandleCfg() };
  }
  PAL.line = { hex: () => lineCfg.color, op: null, set: (v) => {
    lineCfg.color = v;
  }, commit: () => {
    store.set(KEYS.lineCfg, lineCfg);
    restyleChart();
  } };
  var swatch = (key) => {
    const t = PAL[key], op = t.op ? t.op() : 100;
    return `<button type="button" class="st-sw" data-pal="${key}" aria-expanded="false" aria-label="Color"><i style="background:${rgbaC(t.hex(), op)}"></i></button>`;
  };
  var palKey = null;
  function closePal() {
    $("stPal").hidden = true;
    palKey = null;
    pop.querySelectorAll("[data-pal]").forEach((b) => b.setAttribute("aria-expanded", "false"));
  }
  function openPal(btn) {
    const key = btn.dataset.pal, t = PAL[key];
    if (!t) return;
    if (palKey === key) return closePal();
    closePal();
    palKey = key;
    const hasOp = !!t.op, op = hasOp ? t.op() : 100, pal = $("stPal");
    pal.innerHTML = `${ColorPalette.html((c) => `data-pal-color="${c}"`)}<div class="candle-hex"><label>HEX <input type="text" class="ihex" id="stHex" value="${esc(t.hex())}" maxlength="7" aria-label="HEX color"></label></div>${hasOp ? `<div class="iopacity"><span>Opacity</span><input type="range" id="stOp" min="0" max="100" step="1" value="${op}"><output id="stOpOut">${op}%</output></div>` : ""}`;
    pal.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    pal.removeAttribute("style");
    if (matchMedia("(max-width: 743px), (pointer: coarse) and (max-height: 500px)").matches) return placeColorPanelBesideWindow(pal, btn, pop);
    const pr = pop.getBoundingClientRect(), br = btn.getBoundingClientRect();
    const w2 = pal.offsetWidth, h = pal.offsetHeight;
    let left = br.right - pr.left - w2, top = br.bottom - pr.top + 6;
    if (left < 8) left = 8;
    if (left + w2 > pr.width - 8) left = Math.max(8, pr.width - w2 - 8);
    if (top + h > pr.height - 8) top = Math.max(8, br.top - pr.top - h - 6);
    pal.style.left = left + "px";
    pal.style.top = top + "px";
  }
  function palCommit(hex, op) {
    const t = PAL[palKey];
    if (!t) return;
    t.set(hex, op);
    t.commit();
    const btn = pop.querySelector(`[data-pal="${palKey}"] i`);
    if (btn) btn.style.background = rgbaC(t.hex(), t.op ? t.op() : 100);
  }
  pop.addEventListener("input", (e) => {
    const t = e.target;
    if (t.id === "stHex") {
      if (HEX_RE.test(t.value)) palCommit(t.value, null);
      return;
    }
    if (t.id === "stOp") {
      const v = clampOp(t.value);
      $("stOpOut").textContent = v + "%";
      palCommit(PAL[palKey].hex(), v);
      return;
    }
    if (t.dataset.stCandle) {
      candleCfg[t.dataset.stCandle].on = t.checked;
      applyCandleCfg();
      return;
    }
    if (t.dataset.stHdr) {
      setHeaderOpt(t.dataset.stHdr, t.checked);
      return;
    }
    if (t.dataset.stLine === "width") {
      lineCfg.width = clamp(+t.value || 2, 1, 4);
      store.set(KEYS.lineCfg, lineCfg);
      restyleChart();
      return;
    }
    if (canvasInput(t)) return;
  });
  pop.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-st-tab]");
    if (tab) {
      stTab = tab.dataset.stTab;
      store.set(KEYS.stTab, stTab);
      renderSettings();
      return;
    }
    const sw = e.target.closest("[data-pal]");
    if (sw) {
      openPal(sw);
      return;
    }
    const pc = e.target.closest("[data-pal-color]");
    if (pc) {
      palCommit(pc.dataset.palColor, null);
      closePal();
      return;
    }
    if (e.target.closest("#stOk") || e.target.closest("#popX")) {
      pop.hidden = true;
      closePal();
      return;
    }
    if (e.target.closest("#stReset")) {
      if (stTab === "symbol") {
        Object.assign(lineCfg, LINE_DEFAULT);
        store.set(KEYS.lineCfg, lineCfg);
        const d2 = JSON.parse(JSON.stringify(CANDLE_DEFAULT));
        for (const k of Object.keys(d2)) candleCfg[k] = d2[k];
        applyCandleCfg();
        resetHeaderCfg();
      } else resetCanvas();
      renderSettings();
      return;
    }
    if (palKey && !e.target.closest("#stPal")) closePal();
  });
  var typeKind = () => CANDLE_BASED.has(state.chartType) && state.chartType !== "hilo" ? "candle" : ["bars", "columns", "baseline"].includes(state.chartType) ? "updn" : "line";
  function renderSymbol() {
    const kind = typeKind(), row = (label2, ctl) => `<div class="st-row"><span class="st-l">${label2}</span><span class="st-c">${ctl}</span></div>`;
    const grp = (g2, label2) => row(`<label class="st-chk"><input type="checkbox" data-st-candle="${g2}" ${candleCfg[g2].on ? "checked" : ""}><span>${label2}</span></label>`, swatch(g2 + ".up") + swatch(g2 + ".dn"));
    let h = `<div class="st-sec">${typeName(state.chartType).toUpperCase()}</div>`;
    if (kind === "candle") {
      h += grp("body", "Body") + grp("border", "Borders") + grp("wick", "Wick");
    } else if (kind === "updn") {
      h += row("Up color", swatch("body.up")) + row("Down color", swatch("body.dn"));
    } else {
      h += row("Color", swatch("line"));
      if (state.chartType !== "hilo") h += row("Line thickness", `<select data-st-line="width">${[1, 2, 3, 4].map((w2) => `<option value="${w2}"${w2 === lineCfg.width ? " selected" : ""}>${w2}px</option>`).join("")}</select>`);
      if (state.chartType === "hlcarea") h += row("High / Low lines", swatch("body.up") + swatch("body.dn"));
    }
    h += `<div class="st-sec">STATUS LINE</div>`;
    h += [["name", "Symbol name"], ["values", "Chart value"], ["change", "Bar change"]].map(([k, l]) => row(`<label class="st-chk"><input type="checkbox" data-st-hdr="${k}" ${headerCfg[k] ? "checked" : ""}><span>${l}</span></label>`, "")).join("");
    return h;
  }
  function renderSettings() {
    closePal();
    pop.querySelectorAll("[data-st-tab]").forEach((b) => {
      const on = b.dataset.stTab === stTab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
    });
    $("stPane").innerHTML = stTab === "canvas" ? renderCanvas() : renderSymbol();
  }
  function openSettings(tab) {
    pop.style.left = pop.style.top = pop.style.transform = "";
    if (tab) {
      stTab = tab;
      store.set(KEYS.stTab, tab);
    }
    $("imenu").hidden = true;
    $("btnInd").setAttribute("aria-expanded", "false");
    closeTypeMenu();
    renderSettings();
    pop.hidden = false;
  }
  (() => {
    const head = pop.querySelector(".st-head"), phone = matchMedia("(max-width: 743px), (pointer: coarse) and (max-height: 500px)");
    let drag2 = null;
    head.addEventListener("pointerdown", (e) => {
      if (phone.matches || e.button > 0 || e.target.closest("button")) return;
      const box = pop.getBoundingClientRect(), par = (pop.offsetParent || document.body).getBoundingClientRect();
      drag2 = { x: e.clientX, y: e.clientY, left: box.left - par.left, top: box.top - par.top, w: box.width, h: Math.min(box.height, par.height), pw: par.width, ph: par.height };
      pop.style.transform = "none";
      pop.style.left = drag2.left + "px";
      pop.style.top = drag2.top + "px";
      head.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    head.addEventListener("pointermove", (e) => {
      if (!drag2) return;
      pop.style.left = Math.max(0, Math.min(drag2.pw - drag2.w, drag2.left + e.clientX - drag2.x)) + "px";
      pop.style.top = Math.max(0, Math.min(drag2.ph - drag2.h, drag2.top + e.clientY - drag2.y)) + "px";
    });
    const end = () => {
      drag2 = null;
    };
    head.addEventListener("pointerup", end);
    head.addEventListener("pointercancel", end);
  })();
  var openCandleSet = () => openSettings("symbol");
  var openBgSet = () => openSettings("canvas");
  window.addEventListener("charttypechange", () => {
    if (!pop.hidden && stTab === "symbol") renderSettings();
  });
  function candleAt(e) {
    if (e.target.closest("#lg,#iset,#pop,#tl,.dr-tb,.dr-fly,.dr-fb,.dr-set,.dr-ta,.dr-svg,[data-dr-ui]"))
      return null;
    const r = $("chart").getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (x < 0 || y < 0 || x > r.width - chart.priceScale("right").width() || y > r.height - chart.timeScale().height())
      return null;
    const t = chart.timeScale().coordinateToTime(x);
    if (t == null)
      return null;
    const i = state.data.findIndex((b) => b.time === t);
    if (i < 0)
      return null;
    const hi = series.priceToCoordinate(state.data[i].high), lo = series.priceToCoordinate(state.data[i].low);
    if (hi == null || lo == null)
      return null;
    return y >= hi - 4 && y <= lo + 4 ? state.data[i] : null;
  }
  function plotPoint(e) {
    if (e.target.closest("#lg,#iset,#pop,#tl,#jumpNow,.dr-tb,.dr-fly,.dr-fb,.dr-set,.dr-ta,.dr-svg,[data-dr-ui],#rpBar,.chl"))
      return false;
    if (!e.target.closest("#chart")) return false;
    const r = $("chart").getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    return !(x < 0 || y < 0 || x >= r.width - chart.priceScale("right").width() || y >= r.height - chart.timeScale().height());
  }
  $("cw").addEventListener("dblclick", (e) => {
    if (candleAt(e)) openCandleSet();
    else if (plotPoint(e)) openBgSet();
  });
  var lastCandleTap = null;
  $("cw").addEventListener("pointerup", (e) => {
    if (e.pointerType !== "touch") return;
    const candle2 = candleAt(e);
    if (!candle2) {
      lastCandleTap = null;
      return;
    }
    const now = Date.now(), last = lastCandleTap;
    if (last && last.time && now - last.time <= 380 && Math.hypot(e.clientX - last.x, e.clientY - last.y) <= 26) {
      lastCandleTap = null;
      openCandleSet();
    } else lastCandleTap = { time: now, x: e.clientX, y: e.clientY };
  }, true);
  document.addEventListener("pointerdown", (e) => {
    if (!pop.hidden && !pop.contains(e.target)) {
      pop.hidden = true;
      closePal();
    }
  }, true);
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !pop.hidden) {
      if (palKey) closePal();
      else pop.hidden = true;
    }
  });
  appEvents.on(APP_EVENTS.APP_START, () => applyCandleCfg(false));

  // src/chart/chart-type.js
  var CLEAR = "rgba(0,0,0,0)";
  var TYPE_ICONS = {
    bars: '<path d="M6 3v14M6 6H3.5M6 13h2.5M14 2v13M14 5h-2.5M14 11h2.5"/>',
    candles: candleIcon,
    hollow: '<path d="M6 2.5v3M6 14v3.5M14 4v2M14 15v2.5"/><rect x="4" y="5.5" width="4" height="8.5" rx=".6" fill="none"/><rect x="12" y="6" width="4" height="9" rx=".6" class="solid"/>',
    line: '<path d="m2.5 14 4.5-5 3.5 3.5 6.5-8" fill="none"/>',
    linemk: '<path d="m2.5 14 4.5-5 3.5 3.5 6.5-8" fill="none"/><circle cx="2.5" cy="14" r="1.4" class="solid"/><circle cx="7" cy="9" r="1.4" class="solid"/><circle cx="10.5" cy="12.5" r="1.4" class="solid"/><circle cx="17" cy="4.5" r="1.4" class="solid"/>',
    step: '<path d="M2.5 14h4V9h4v4h3V5h3.5" fill="none"/>',
    area: '<path d="m2.5 14 4.5-5 3.5 3.5 6.5-8V17h-14z" class="soft"/><path d="m2.5 14 4.5-5 3.5 3.5 6.5-8" fill="none"/>',
    hlcarea: '<path d="m2.5 8 4.5-3 3.5 3 6.5-4M2.5 15l4.5-3 3.5 3 6.5-4" fill="none"/><path d="m2.5 11.5 4.5-3.5 3.5 3.5 6.5-5" fill="none" stroke-dasharray="2 1.6"/>',
    baseline: '<path d="M2.5 10h15" stroke-dasharray="2 2" fill="none"/><path d="m2.5 14 4.5-5 3.5 4 6.5-8" fill="none"/>',
    columns: '<path d="M4.5 17V9M8.5 17V5M12.5 17v-6M16.5 17V7" stroke-width="3" fill="none"/>',
    hilo: '<rect x="3.5" y="4" width="3" height="11" rx=".6" class="solid"/><rect x="8.5" y="7" width="3" height="9" rx=".6" class="solid"/><rect x="13.5" y="3" width="3" height="10" rx=".6" class="solid"/>',
    ha: '<path d="M6 2.5v2M6 15v2.5M14 4v1.5M14 15v2"/><rect x="4" y="4.5" width="4" height="10.5" rx=".6" class="solid"/><rect x="12" y="5.5" width="4" height="9.5" rx=".6" fill="none"/>'
  };
  var CHART_TYPES = [
    ["bars", "Bars"],
    ["candles", "Candles"],
    ["hollow", "Hollow candles"],
    ["line", "Line"],
    ["linemk", "Line with markers"],
    ["step", "Step line"],
    ["area", "Area"],
    ["hlcarea", "HLC area"],
    ["baseline", "Baseline"],
    ["columns", "Columns"],
    ["hilo", "High-low"],
    ["ha", "Heikin Ashi"]
  ];
  var CANDLE_BASED = /* @__PURE__ */ new Set(["candles", "hollow", "hilo", "ha"]);
  var typeIcon = (id, size = 20) => `<svg class="ct-ico" viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true">${TYPE_ICONS[id] || TYPE_ICONS.candles}</svg>`;
  var typeName = (id) => (CHART_TYPES.find((t) => t[0] === id) || CHART_TYPES[1])[1];
  state.chartType = store.get(KEYS.chartType, "candles");
  if (!CHART_TYPES.some((t) => t[0] === state.chartType)) state.chartType = "candles";
  var LINE_DEFAULT = { color: "#2962FF", width: 2 };
  var lineCfg = Object.assign({}, LINE_DEFAULT, store.get(KEYS.lineCfg, {}));
  state.haArr = [];
  var haOf = (prev, b) => {
    const close = (b.open + b.high + b.low + b.close) / 4, open = prev ? (prev.open + prev.close) / 2 : (b.open + b.close) / 2;
    return { time: b.time, open, close, high: Math.max(b.high, open, close), low: Math.min(b.low, open, close) };
  };
  function barColors(b) {
    const cfg = window.candleCfg;
    const up = b.close >= b.open;
    const pick = (k) => {
      const c = cfg[k];
      return c.on ? rgbaC(up ? c.up : c.dn, up ? c.upO : c.dnO) : CLEAR;
    };
    return { up, color: pick("body"), borderColor: pick("border"), wickColor: pick("wick") };
  }
  function candlePoint(b, prev, i) {
    if (!CANDLE_BASED.has(state.chartType)) return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, color: CLEAR, borderColor: CLEAR, wickColor: CLEAR };
    if (state.chartType === "hilo") {
      const c = rgbaC(lineCfg.color, 100);
      return { time: b.time, open: b.low, high: b.high, low: b.low, close: b.high, color: c, borderColor: c, wickColor: c };
    }
    if (state.chartType === "ha") {
      const h = state.haArr[i] || haOf(null, b), k2 = barColors(h, state.haArr[i - 1]);
      return { time: b.time, open: h.open, high: h.high, low: h.low, close: h.close, color: k2.color, borderColor: k2.borderColor, wickColor: k2.wickColor };
    }
    const k = barColors(b);
    if (state.chartType === "hollow") {
      const filled = b.close < b.open, cfg = window.candleCfg, o = barColors(Object.assign({}, b, { open: prev ? prev.close : b.open }));
      return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, color: filled ? cfg.body.on ? rgbaC(cfg.body.dn, cfg.body.dnO) : CLEAR : CLEAR, borderColor: o.borderColor, wickColor: o.wickColor };
    }
    return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, color: k.color, borderColor: k.borderColor, wickColor: k.wickColor };
  }
  function altPoints(b, prev) {
    const up = b.close >= (prev ? prev.close : b.open);
    switch (state.chartType) {
      case "bars":
        return [{ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }];
      case "columns":
        return [{ time: b.time, value: b.close, color: up ? rgbaC(state.cUp, state.cUpOpacity) : rgbaC(state.cDn, state.cDnOpacity) }];
      case "hlcarea":
        return [{ time: b.time, value: b.close }, { time: b.time, value: b.high }, { time: b.time, value: b.low }];
      case "line":
      case "linemk":
      case "step":
      case "area":
      case "baseline":
        return [{ time: b.time, value: b.close }];
    }
    return [];
  }
  function buildAlts() {
    state.chartAlts.forEach((s) => {
      try {
        chart.removeSeries(s);
      } catch (err) {
        log.warn("chart-type", err);
      }
    });
    state.chartAlts = [];
    const pf = series.options().priceFormat, c = lineCfg.color, w2 = lineCfg.width, LT = LightweightCharts.LineType || {};
    const base = { priceFormat: pf, priceLineVisible: false, lastValueVisible: false };
    const line = (o) => chart.addSeries(LightweightCharts.LineSeries, Object.assign({ crosshairMarkerVisible: true }, base, o));
    switch (state.chartType) {
      case "bars":
        state.chartAlts = [chart.addSeries(LightweightCharts.BarSeries, Object.assign({ upColor: rgbaC(state.cUp, state.cUpOpacity), downColor: rgbaC(state.cDn, state.cDnOpacity), thinBars: false }, base))];
        break;
      case "line":
        state.chartAlts = [line({ color: c, lineWidth: w2 })];
        break;
      case "linemk":
        state.chartAlts = [line({ color: c, lineWidth: w2, pointMarkersVisible: true })];
        break;
      case "step":
        state.chartAlts = [line({ color: c, lineWidth: w2, lineType: LT.WithSteps ?? 1 })];
        break;
      case "area":
        state.chartAlts = [chart.addSeries(LightweightCharts.AreaSeries, Object.assign({ lineColor: c, lineWidth: w2, topColor: rgbaC(c, 28), bottomColor: rgbaC(c, 0), crosshairMarkerVisible: true }, base))];
        break;
      case "hlcarea":
        state.chartAlts = [
          chart.addSeries(LightweightCharts.AreaSeries, Object.assign({ lineColor: c, lineWidth: w2, topColor: rgbaC(c, 18), bottomColor: rgbaC(c, 0), crosshairMarkerVisible: false }, base)),
          line({ color: rgbaC(state.cUp, 100), lineWidth: 1, crosshairMarkerVisible: false }),
          line({ color: rgbaC(state.cDn, 100), lineWidth: 1, crosshairMarkerVisible: false })
        ];
        break;
      case "baseline":
        state.chartAlts = [chart.addSeries(LightweightCharts.BaselineSeries, Object.assign({
          baseValue: { type: "price", price: baselineMid() },
          lineWidth: w2,
          topLineColor: rgbaC(state.cUp, 100),
          bottomLineColor: rgbaC(state.cDn, 100),
          topFillColor1: rgbaC(state.cUp, 28),
          topFillColor2: rgbaC(state.cUp, 5),
          bottomFillColor1: rgbaC(state.cDn, 5),
          bottomFillColor2: rgbaC(state.cDn, 28)
        }, base))];
        break;
      case "columns":
        state.chartAlts = [chart.addSeries(LightweightCharts.HistogramSeries, Object.assign({}, base, {
          priceFormat: pf,
          /* columns start at the bottom of the pane; scale to the visible closes so the price axis is not stretched down to 0 */
          autoscaleInfoProvider: () => {
            const r = chart.timeScale().getVisibleLogicalRange();
            let lo = Infinity, hi = -Infinity;
            for (let i = Math.max(0, Math.floor(r ? r.from : 0)); i <= Math.min(state.data.length - 1, Math.ceil(r ? r.to : state.data.length)); i++) {
              const v = state.data[i].close;
              if (v < lo) lo = v;
              if (v > hi) hi = v;
            }
            if (!(hi >= lo)) return null;
            const pad = (hi - lo) * 0.1 || hi * 0.01;
            return { priceRange: { minValue: Math.max(0, lo - pad * 4), maxValue: hi + pad } };
          }
        }))];
        break;
    }
    series.applyOptions({ autoscaleInfoProvider: CANDLE_BASED.has(state.chartType) ? (base0) => base0() : () => null });
  }
  function baselineMid() {
    const tail = state.data.slice(-200);
    if (!tail.length) return 0;
    let lo = Infinity, hi = -Infinity;
    for (const b of tail) {
      if (b.close < lo) lo = b.close;
      if (b.close > hi) hi = b.close;
    }
    return (lo + hi) / 2;
  }
  function setBars(d2) {
    if (state.chartType === "ha") {
      state.haArr = [];
      for (let i = 0; i < d2.length; i++) state.haArr.push(haOf(state.haArr[i - 1], d2[i]));
    } else state.haArr = [];
    series.setData(d2.map((b, i) => candlePoint(b, d2[i - 1], i)));
    scheduleHeaderValues();
    if (!state.chartAlts.length) return;
    if (state.chartType === "baseline") state.chartAlts[0].applyOptions({ baseValue: { type: "price", price: baselineMid() } });
    const cols2 = state.chartAlts.map(() => []);
    d2.forEach((b, i) => altPoints(b, d2[i - 1]).forEach((pt, k) => cols2[k] && cols2[k].push(pt)));
    state.chartAlts.forEach((s, k) => s.setData(cols2[k]));
  }
  function updateBar(b) {
    const n = state.data.length, i = n - 1;
    if (!n || state.data[i].time !== b.time) return setBars(state.data);
    const prev = state.data[i - 1];
    if (state.chartType === "ha") {
      if (state.haArr.length !== n && state.haArr.length !== n - 1) return setBars(state.data);
      state.haArr[i] = haOf(state.haArr[i - 1], b);
    }
    series.update(candlePoint(b, prev, i));
    scheduleHeaderValues();
    altPoints(b, prev).forEach((pt, k) => state.chartAlts[k] && state.chartAlts[k].update(pt));
  }
  function restyleChart() {
    buildAlts();
    setBars(state.data);
    features.indicators && features.indicators.colors();
  }
  function setChartType(id) {
    if (!CHART_TYPES.some((t) => t[0] === id)) return;
    state.chartType = id;
    store.set(KEYS.chartType, id);
    restyleChart();
    syncTypeUi();
    window.dispatchEvent(new Event("charttypechange"));
  }
  addEventListener("storage", (e) => {
    if (e.key !== KEYS.chartType)
      return;
    const id = store.get(KEYS.chartType, "candles");
    if (id !== state.chartType && CHART_TYPES.some((t) => t[0] === id)) {
      state.chartType = id;
      restyleChart();
      syncTypeUi();
      window.dispatchEvent(new Event("charttypechange"));
    }
  });
  var btnType = $("btnType");
  var typeMenu = $("typemenu");
  function syncTypeUi() {
    btnType.innerHTML = typeIcon(state.chartType, 20);
    btnType.title = "Chart type: " + typeName(state.chartType);
    btnType.setAttribute("aria-label", "Chart type: " + typeName(state.chartType));
    typeMenu.innerHTML = CHART_TYPES.map(([id, name]) => `<button type="button" role="menuitemradio" data-type="${id}" aria-checked="${id === state.chartType}" class="${id === state.chartType ? "on" : ""}">${typeIcon(id, 20)}<span>${name}</span></button>`).join("");
  }
  function closeTypeMenu() {
    typeMenu.hidden = true;
    btnType.setAttribute("aria-expanded", "false");
  }
  function positionTypeMenu() {
    const main = $("main"), b = btnType.getBoundingClientRect(), m = main.getBoundingClientRect(), w2 = typeMenu.offsetWidth || 200, h = typeMenu.offsetHeight || 300;
    const left = Math.max(8, Math.min(b.left - m.left, main.clientWidth - w2 - 8));
    const below = b.bottom - m.top + 3;
    typeMenu.style.left = left + "px";
    typeMenu.style.top = (below + h <= main.clientHeight - 8 ? below : Math.max(8, b.top - m.top - h - 3)) + "px";
  }
  btnType.onclick = (e) => {
    e.stopPropagation();
    if (!typeMenu.hidden) return closeTypeMenu();
    $("imenu").hidden = true;
    $("btnInd").setAttribute("aria-expanded", "false");
    $("pop").hidden = true;
    typeMenu.hidden = false;
    positionTypeMenu();
    btnType.setAttribute("aria-expanded", "true");
  };
  typeMenu.onclick = (e) => {
    const b = e.target.closest("button[data-type]");
    if (!b) return;
    closeTypeMenu();
    setChartType(b.dataset.type);
  };
  document.addEventListener("pointerdown", (e) => {
    if (!typeMenu.hidden && !typeMenu.contains(e.target) && !btnType.contains(e.target)) closeTypeMenu();
  }, true);
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeTypeMenu();
  });
  addEventListener("resize", () => {
    if (!typeMenu.hidden) positionTypeMenu();
  });
  syncTypeUi();

  // src/data/candle-rollover.js
  appEvents.on(APP_EVENTS.CANDLE_ROLLOVER_DUE, () => rollover());
  function rollover() {
    const l = state.data[state.data.length - 1];
    if (l.time * 1e3 >= state.closeAt)
      return;
    const b = { time: state.closeAt / 1e3, open: l.close, high: l.close, low: l.close, close: l.close, v: 0 }, d2 = new Date(state.closeAt);
    b.T = state.tf === "1M" ? Date.UTC(d2.getUTCFullYear(), d2.getUTCMonth() + 1, 1) - 1 : state.closeAt + TFMS[state.tf] - 1;
    applyBar(b);
    state.lastClose = b.close;
    state.lastUp = true;
    state.closeAt = b.T + 1;
    features.indicators && features.indicators.tick();
  }

  // src/chart/countdown.js
  var cd = $("cd");
  var cdPrice = $("cdPrice");
  var cdTime = $("cdTime");
  var cdTxt = "";
  var livePriceTxt = "";
  var cdY = -1;
  var p2 = (n) => String(n).padStart(2, "0");
  function fmtCD(ms) {
    let s = Math.floor(Math.max(0, ms) / 1e3);
    const d2 = Math.floor(s / 86400);
    s %= 86400;
    const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), longFrame = (TFMS[state.tf] || 0) > 864e5;
    return (d2 ? d2 + "d " : "") + (d2 || h ? p2(h) + ":" : "") + p2(m) + (longFrame ? "" : ":" + p2(s % 60));
  }
  var jumpEl = $("jumpNow");
  var cwEl = $("cw");
  var cwH = 0;
  if (typeof ResizeObserver === "function") new ResizeObserver(() => {
    cwH = cwEl.clientHeight;
  }).observe(cwEl);
  function loop() {
    requestAnimationFrame(loop);
    const jump = jumpEl, priceW = chart.priceScale("right").width(), jumpRight = priceW + 8;
    const ts = chart.timeScale();
    const timeAxisH = ts.height() || 28;
    if (jump) {
      const range = ts.getVisibleLogicalRange();
      const latest = range && state.data.length ? ts.timeToIndex(state.data[state.data.length - 1].time) : null;
      const canReset = latest != null && (latest < range.from || latest > range.to);
      if (jump.disabled === canReset) jump.disabled = !canReset;
    }
    const jumpBottom = timeAxisH + 6;
    if (jump && jump.dataset.right !== String(jumpRight)) {
      jump.style.right = jumpRight + "px";
      jump.dataset.right = String(jumpRight);
    }
    if (jump && jump.dataset.bottom !== String(jumpBottom)) {
      jump.style.bottom = `calc(var(--tb-b, 0px) + ${jumpBottom}px)`;
      jump.dataset.bottom = String(jumpBottom);
    }
    features.indicators && features.indicators.frame();
    const replaying = !!(features.replay && features.replay.on());
    if (state.skewOk && state.closeAt && state.data.length && !replaying) {
      const late = Date.now() + state.skew - state.closeAt;
      if (late >= 300 && late < 5e3)
        appEvents.emit(APP_EVENTS.CANDLE_ROLLOVER_DUE);
    }
    if (replaying || state.lastClose == null || !state.closeAt) {
      cd.style.display = "none";
      return;
    }
    const y = series.priceToCoordinate(state.lastClose), H = cwH || (cwH = cwEl.clientHeight);
    if (y == null || y < 12 || y > H - 50) {
      cd.style.display = "none";
      return;
    }
    const txt = fmtCD(state.closeAt - (Date.now() + state.skew)), col = state.lastUp ? state.cUp : state.cDn;
    if (cd.style.display !== "flex")
      cd.style.display = "flex";
    if (txt !== cdTxt) {
      cdTxt = txt;
      cdTime.textContent = txt;
    }
    const live = state.map[state.sym], priceTxt2 = live ? fmt(live) : String(state.lastClose);
    if (priceTxt2 !== livePriceTxt) {
      livePriceTxt = priceTxt2;
      cdPrice.textContent = priceTxt2;
    }
    if (col !== state.cdCol) {
      state.cdCol = col;
      series.applyOptions({ priceLineVisible: true, lastValueVisible: false, priceLineColor: col });
      cd.style.background = `color-mix(in srgb, ${col} 16%, rgba(13,16,23,.96))`;
      cd.style.borderColor = `color-mix(in srgb, ${col} 48%, #343b4b)`;
      cd.style.color = col;
    }
    if (priceW > 0 && cd.style.width !== priceW + "px")
      cd.style.width = priceW + "px";
    const yy = Math.round(y + 10);
    if (yy !== cdY) {
      cdY = yy;
      cd.style.transform = `translateY(${yy}px)`;
    }
  }
  $("jumpNow").addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    resetChartView();
  });
  requestAnimationFrame(loop);

  // src/core/page-lifetime.js
  var factories = /* @__PURE__ */ new Set();
  var visit = new AbortController();
  window.addEventListener("pagehide", (event) => {
    visit?.abort();
    visit = null;
    if (!event.persisted) factories.clear();
  });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted || visit) return;
    visit = new AbortController();
    for (const mount of factories) mount(visit.signal);
  });
  function onVisit(mount) {
    factories.add(mount);
    if (visit) mount(visit.signal);
  }
  function visitInterval(fn2, ms) {
    onVisit((signal) => {
      const id = setInterval(fn2, ms);
      signal.addEventListener("abort", () => clearInterval(id), { once: true });
    });
  }
  function visitListener(target, type, listener) {
    onVisit((signal) => target.addEventListener(type, listener, { signal }));
  }

  // src/alerts/alert-conditions.js
  var ALERT_EXCHANGE_NAME = "BINANCE";
  var MS_PER_SECOND = 1e3;
  var MS_PER_MINUTE = 60 * MS_PER_SECOND;
  var MS_PER_HOUR = 60 * MS_PER_MINUTE;
  var MS_PER_DAY = 24 * MS_PER_HOUR;
  var MS_PER_WEEK = 7 * MS_PER_DAY;
  var EPOCH_TO_FIRST_MONDAY_MS = 4 * MS_PER_DAY;
  var ALERT_TIMEFRAMES = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "8h", "12h", "1d", "3d", "1w", "1M"];
  var ALERT_INTERVAL_MS = {
    "1m": MS_PER_MINUTE,
    "3m": 3 * MS_PER_MINUTE,
    "5m": 5 * MS_PER_MINUTE,
    "15m": 15 * MS_PER_MINUTE,
    "30m": 30 * MS_PER_MINUTE,
    "1h": MS_PER_HOUR,
    "2h": 2 * MS_PER_HOUR,
    "4h": 4 * MS_PER_HOUR,
    "6h": 6 * MS_PER_HOUR,
    "8h": 8 * MS_PER_HOUR,
    "12h": 12 * MS_PER_HOUR,
    "1d": MS_PER_DAY,
    "3d": 3 * MS_PER_DAY,
    "1w": MS_PER_WEEK
  };
  var rollingMoves = /* @__PURE__ */ new WeakMap();
  var MAX_SAVED_ROLLING_POINTS = 48;
  var ROLLING_FUTURE_TOLERANCE_MS = MS_PER_MINUTE;
  function resetRollingMove(a) {
    rollingMoves.set(a, { points: [], head: 0, held: false });
  }
  function evaluateRollingMove(a, price, now) {
    let w2 = rollingMoves.get(a);
    if (!w2 || now < w2.time) {
      w2 = { points: [], head: 0, held: false };
      rollingMoves.set(a, w2);
    }
    let cutoff = now - ALERT_INTERVAL_MS[a.moveInterval];
    if (a.moveInterval === "1M") {
      const d2 = new Date(now), day = d2.getUTCDate();
      d2.setUTCDate(1);
      d2.setUTCMonth(d2.getUTCMonth() - 1);
      const last = new Date(Date.UTC(d2.getUTCFullYear(), d2.getUTCMonth() + 1, 0)).getUTCDate();
      d2.setUTCDate(Math.min(day, last));
      cutoff = +d2;
    }
    const q = w2.points, up = a.condition === "moving_up_pct";
    while (w2.head < q.length && q[w2.head].time < cutoff) w2.head++;
    const reference = q[w2.head]?.price;
    const qualifies = (value) => reference !== void 0 && (up ? value >= reference + reference * a.amount / 100 : value <= reference - reference * a.amount / 100);
    const state2 = qualifies(price), crossed = state2 && !(w2.held && qualifies(w2.last));
    while (q.length > w2.head && (up ? q[q.length - 1].price >= price : q[q.length - 1].price <= price)) q.pop();
    q.push({ time: now, price });
    if (w2.head > 128 && w2.head * 2 >= q.length) {
      w2.points = q.slice(w2.head);
      w2.head = 0;
    }
    w2.held = state2;
    w2.last = price;
    w2.time = now;
    return { state: state2, crossed };
  }
  var rollingMoveSignature = (a) => [a.condition, a.moveInterval, a.amount, a.crossingSince ?? 0].join("|");
  var thinRollingPoints = (points) => {
    if (points.length <= MAX_SAVED_ROLLING_POINTS) return points;
    const step = (points.length - 1) / (MAX_SAVED_ROLLING_POINTS - 1);
    return Array.from({ length: MAX_SAVED_ROLLING_POINTS }, (_, i) => points[Math.round(i * step)]);
  };
  function exportRollingMove(a) {
    const w2 = rollingMoves.get(a);
    if (!w2) return void 0;
    const live = w2.points.slice(w2.head);
    if (!live.length) return null;
    return { signature: rollingMoveSignature(a), held: w2.held, last: w2.last, time: w2.time, points: thinRollingPoints(live).map((p) => [p.time, p.price]) };
  }
  function isRollingSnapshot(a, snapshot, now) {
    if (!snapshot || typeof snapshot !== "object" || snapshot.signature !== rollingMoveSignature(a) || typeof snapshot.held !== "boolean") return false;
    if (!isUsablePrice(snapshot.last) || !Number.isFinite(snapshot.time) || snapshot.time > now + ROLLING_FUTURE_TOLERANCE_MS) return false;
    const points = snapshot.points;
    if (!Array.isArray(points) || !points.length || points.length > MAX_SAVED_ROLLING_POINTS) return false;
    const rising = a.condition === "moving_up_pct";
    let previous;
    for (const point of points) {
      if (!Array.isArray(point) || point.length !== 2) return false;
      const [time, price] = point;
      if (!Number.isFinite(time) || !isUsablePrice(price) || time > snapshot.time) return false;
      if (previous && (time < previous[0] || (rising ? price <= previous[1] : price >= previous[1]))) return false;
      previous = point;
    }
    return true;
  }
  function importRollingMove(a, snapshot, now) {
    if (rollingMoves.has(a) || !isRollingSnapshot(a, snapshot, now)) return false;
    rollingMoves.set(a, { points: snapshot.points.map(([time, price]) => ({ time, price })), head: 0, held: snapshot.held, last: snapshot.last, time: Math.min(snapshot.time, now) });
    return true;
  }
  function transferRollingMove(from, to) {
    const w2 = from && rollingMoves.get(from);
    if (w2 && !rollingMoves.has(to) && rollingMoveSignature(from) === rollingMoveSignature(to)) rollingMoves.set(to, w2);
  }
  var MONTHS_PER_YEAR = 12;
  var PERCENT = 100;
  var LEGACY_LEVEL_CONDITION = "level";
  var PRICE_ALERT_CONDITIONS = [
    { id: "crossing", label: "Crossing", inputs: "level" },
    { id: "moving_up_pct", label: "Moving up %", inputs: "percent" },
    { id: "moving_down_pct", label: "Moving down %", inputs: "percent" }
  ];
  var PRICE_CONDITION_BY_ID = Object.fromEntries(PRICE_ALERT_CONDITIONS.map((c) => [c.id, c]));
  var priceConditionDef = (id) => PRICE_CONDITION_BY_ID[id] || null;
  var isValidPriceCondition = (id) => id === LEGACY_LEVEL_CONDITION || id in PRICE_CONDITION_BY_ID;
  var isMovingCondition = (id) => priceConditionDef(id)?.inputs === "percent";
  var ALERT_TRIGGERS = ["once", "every"];
  var ALERT_TRIGGER_LABELS = { once: "Only once", every: "Every time" };
  var INDICATOR_ALERT_TRIGGERS = ["once", "every"];
  var INDICATOR_TRIGGER_LABELS = { once: "Only once", every: "Every time" };
  var ALERT_SOUND_IDS = ["chime", "beep", "bell", "alarm", "pulse"];
  var ALERT_NOTIFICATION_CHANNELS = ["popup", "toast", "sound", "browser", "app", "plain"];
  var normalizedAlertChannels = (channels) => {
    const valid = channels.filter((x) => ALERT_NOTIFICATION_CHANNELS.includes(x));
    return valid.length ? valid : ["toast"];
  };
  var DEFAULT_ALERT_NOTIFICATIONS = ["toast", "sound"];
  var ALERT_MESSAGE_PLACEHOLDERS = ["ticker", "exchange", "condition", "close", "price", "interval", "time", "timenow", "name"];
  var LEGACY_EMPTY_PLACEHOLDERS = { price2: "" };
  function alertBarIndex(interval, ms) {
    if (interval === "1M") {
      const d2 = new Date(ms);
      return d2.getUTCFullYear() * MONTHS_PER_YEAR + d2.getUTCMonth();
    }
    if (interval === "1w") return Math.floor((ms - EPOCH_TO_FIRST_MONDAY_MS) / MS_PER_WEEK);
    const step = ALERT_INTERVAL_MS[interval] || MS_PER_MINUTE;
    return Math.floor(ms / step);
  }
  var MAX_ALERT_CANDLES = 1e4;
  var isUsablePrice = (value) => Number.isFinite(value) && value > 0;
  var isAlertTimeframe = (id) => ALERT_TIMEFRAMES.includes(id);
  var ALERT_CANDLE_COUNT_ERROR = `Candles must be a whole number, 1 to ${MAX_ALERT_CANDLES}.`;
  var isValidCandleCount = (count) => Number.isInteger(count) && count >= 1 && count <= MAX_ALERT_CANDLES;
  function movingAmountError(condition, amount) {
    if (!isUsablePrice(amount)) return "Enter an amount above 0.";
    if (condition === "moving_down_pct" && amount >= PERCENT) return "A percentage drop must be below 100%.";
    return null;
  }
  var hasCandleWindow = (a) => Number.isInteger(a.candles) && Number.isInteger(a.windowStartBar) && isAlertTimeframe(a.candleInterval);
  var alertCandleWindowStart = (interval, now) => alertBarIndex(interval, now);
  var lastEligibleCandle = (a) => a.windowStartBar + a.candles;
  var alertCandleWindowElapsed = (a, now) => hasCandleWindow(a) && alertBarIndex(a.candleInterval, now) > lastEligibleCandle(a);
  var MAX_ALERT_PARAMS = 8;
  function resolveIndicatorAlertParams(defs, given) {
    const out = {}, src = isPlainObjectValue(given) ? given : {}, known = new Set((defs || []).map((x) => x.k));
    for (const key of Object.keys(src)) if (!known.has(key)) return { ok: false, error: `Unknown alert option "${key}".` };
    for (const x of defs || []) {
      const raw = src[x.k] === void 0 ? x.def : src[x.k], v = typeof raw === "number" ? raw : NaN;
      if (!Number.isFinite(v) || v < x.min || v > x.max) return { ok: false, error: `${x.l} must be a number from ${x.min} to ${x.max}.` };
      out[x.k] = v;
    }
    return { ok: true, params: out };
  }
  var isPlainObjectValue = (value) => !!value && typeof value === "object" && !Array.isArray(value);
  function priceConditionHolds(spec, price) {
    const { condition, price: level, base, amount, dir } = spec;
    switch (condition) {
      case LEGACY_LEVEL_CONDITION:
        return dir === "up" ? price >= level : price <= level;
      case "moving_up_pct":
        return price >= base * (1 + amount / PERCENT);
      case "moving_down_pct":
        return price <= base * (1 - amount / PERCENT);
      default:
        return null;
    }
  }
  var priceCrossesLevel = (level, previous, current2) => previous < level && current2 >= level || previous > level && current2 <= level;
  function candleProvesCrossing(level, open, high, low, close) {
    if (![level, open, high, low, close].every((v) => Number.isFinite(v) && v > 0) || low > Math.min(open, close) || high < Math.max(open, close)) return false;
    const up = open < level && high >= level || low < level && close >= level;
    const down = open > level && low <= level || high > level && close <= level;
    return up || down || low < level && high > level;
  }
  function evaluatePriceTick(spec, previous, current2) {
    if (spec.condition === "crossing") {
      const crossed = priceCrossesLevel(spec.price, previous, current2);
      return { state: crossed, crossed };
    }
    const state2 = priceConditionHolds(spec, current2);
    return { state: state2, crossed: state2 && !priceConditionHolds(spec, previous) };
  }
  function alertChartLevels(a) {
    if (a.moveInterval || a.kind === "indicator" || a.kind === "drawing") return [];
    const condition = a.condition || LEGACY_LEVEL_CONDITION;
    if (isMovingCondition(condition)) {
      const up = condition === "moving_up_pct", delta = a.base * a.amount / PERCENT;
      return [{ price: up ? a.base + delta : a.base - delta, label: up ? "\u2191" : "\u2193" }];
    }
    return [{ price: a.price, field: "price", label: a.dir === "down" ? "\u2193" : "\u2191" }];
  }
  var DRAWING_ALERT_TYPES = ["hline", "hray", "trend", "arrow", "vline", "rect", "pchannel"];
  var DRAWING_TYPE_LABELS = { hline: "Horizontal line", hray: "Horizontal ray", trend: "Trend line", arrow: "Arrow", vline: "Vertical line", rect: "Rectangle", pchannel: "Parallel channel" };
  var LINE_DRAWING_CONDITIONS = [{ id: "crossing", label: "Crossing" }, { id: "crossing_up", label: "Crossing up" }, { id: "crossing_down", label: "Crossing down" }];
  var SHAPE_DRAWING_CONDITIONS = [{ id: "entering", label: "Entering" }, { id: "exiting", label: "Exiting" }, { id: "inside", label: "Inside" }, { id: "outside", label: "Outside" }];
  var TIME_DRAWING_CONDITIONS = [{ id: "crossing", label: "Time reached" }];
  function drawingAlertConditions(type) {
    if (type === "vline") return TIME_DRAWING_CONDITIONS;
    if (type === "rect" || type === "pchannel") return SHAPE_DRAWING_CONDITIONS;
    return DRAWING_ALERT_TYPES.includes(type) ? LINE_DRAWING_CONDITIONS : [];
  }
  var isValidDrawingCondition = (type, id) => drawingAlertConditions(type).some((c) => c.id === id);
  var isDrawingAlertable = (drawing) => !!drawing && DRAWING_ALERT_TYPES.includes(drawing.type) && Array.isArray(drawing.points) && drawing.points.length >= (drawing.type === "pchannel" ? 3 : ["trend", "arrow", "rect"].includes(drawing.type) ? 2 : 1);
  if (typeof window !== "undefined") window.isDrawingAlertable = isDrawingAlertable;
  function lineValueAt(from, to, timeSec) {
    const run = to.time - from.time;
    return run === 0 ? null : from.price + (to.price - from.price) * (timeSec - from.time) / run;
  }
  function isWithinExtent(drawing, timeSec) {
    const times = drawing.points.slice(0, 2).map((p) => p.time), style = drawing.style || {};
    if (!style.extL && timeSec < Math.min(...times)) return false;
    return !!style.extR || timeSec <= Math.max(...times);
  }
  function drawingAlertLevel(drawing, timeSec) {
    if (!isDrawingAlertable(drawing)) return null;
    const [a, b, q] = drawing.points;
    switch (drawing.type) {
      case "hline":
        return { kind: "line", value: a.price };
      case "hray":
        return timeSec >= a.time ? { kind: "line", value: a.price } : null;
      case "vline":
        return { kind: "time", time: a.time };
      case "arrow":
      case "trend": {
        if (!isWithinExtent(drawing, timeSec)) return null;
        const value = lineValueAt(a, b, timeSec);
        return value === null ? null : { kind: "line", value };
      }
      case "rect":
        if (timeSec < Math.min(a.time, b.time) || timeSec > Math.max(a.time, b.time)) return null;
        return { kind: "band", ...bandOf(a.price, b.price) };
      case "pchannel": {
        if (!isWithinExtent(drawing, timeSec)) return null;
        const base = lineValueAt(a, b, timeSec), anchor = lineValueAt(a, b, q.time);
        if (base === null || anchor === null) return null;
        return { kind: "band", ...bandOf(base, base + (q.price - anchor)) };
      }
      default:
        return null;
    }
  }
  var bandOf = (x, y) => ({ low: Math.min(x, y), high: Math.max(x, y) });
  var isInsideBand = (price, band) => !!band && price >= band.low && price <= band.high;
  function evaluateDrawingTick(drawing, condition, previous, current2) {
    const before = drawingAlertLevel(drawing, previous.time), now = drawingAlertLevel(drawing, current2.time);
    if (!now) return { state: false, crossed: false };
    if (now.kind === "time") {
      const crossed = previous.time < now.time && current2.time >= now.time;
      return { state: crossed, crossed };
    }
    if (now.kind === "line") {
      if (!before || before.kind !== "line") return { state: false, crossed: false };
      const priorGap = previous.price - before.value, currentGap = current2.price - now.value;
      const up = priorGap < 0 && currentGap >= 0, down = priorGap > 0 && currentGap <= 0;
      const crossed = condition === "crossing_up" ? up : condition === "crossing_down" ? down : up || down;
      return { state: crossed, crossed };
    }
    const wasInside = isInsideBand(previous.price, before), isInside = isInsideBand(current2.price, now);
    if (condition === "entering") {
      const crossed = !wasInside && isInside;
      return { state: crossed, crossed };
    }
    if (condition === "exiting") {
      const crossed = wasInside && !isInside;
      return { state: crossed, crossed };
    }
    const state2 = condition === "outside" ? !isInside : isInside;
    const wasState = condition === "outside" ? !!before && !wasInside : wasInside;
    return { state: state2, crossed: state2 && !wasState };
  }
  var conditionLabel = (a) => {
    if (a.kind === "drawing") return (drawingAlertConditions(a.drawingType).find((c) => c.id === a.condition) || {}).label || a.condition;
    const def = priceConditionDef(a.condition);
    return def ? def.label : a.dir === "down" ? "Crossing down" : "Crossing up";
  };
  function alertConditionSummary(a, fmt2) {
    if (a.kind === "indicator") return a.name || `${a.indicator} ${a.signal}`;
    if (a.kind === "drawing") return `${conditionLabel(a)} \xB7 ${DRAWING_TYPE_LABELS[a.drawingType] || "Drawing"}`;
    const condition = a.condition || LEGACY_LEVEL_CONDITION;
    if (condition === LEGACY_LEVEL_CONDITION) return `${a.dir === "up" ? "\u2265" : "\u2264"} ${fmt2(a.s, a.price)}`;
    const def = priceConditionDef(condition);
    if (def.inputs === "percent") return `${def.label} ${a.amount}%${a.moveInterval ? ` within ${a.moveInterval}` : ""}`;
    return `${def.label} ${fmt2(a.s, a.price)}`;
  }
  var alertDisplayTitle = (a, fmt2) => a.title || `${a.s} \xB7 ${alertConditionSummary(a, fmt2)}`;
  var defaultAlertMessage = (a) => a.kind === "indicator" ? `${a.name || a.indicator}, {{exchange}}:{{ticker}}` : `{{ticker}} {{condition}}`;
  function formatAlertMessage(template, values) {
    return String(template).replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, key) => Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : whole);
  }
  function alertLevelPrice(a) {
    if (a.kind === "indicator" || a.kind === "drawing") return NaN;
    const levels = alertChartLevels(a);
    return levels.length ? levels[0].price : NaN;
  }
  function alertMessageValues(a, fmt2, now) {
    const stamp = (ms) => new Date(ms).toISOString();
    return {
      ticker: a.s,
      exchange: ALERT_EXCHANGE_NAME,
      condition: alertConditionSummary(a, fmt2),
      name: a.title || "",
      close: Number.isFinite(a.hit) ? fmt2(a.s, a.hit) : "",
      price: Number.isFinite(alertLevelPrice(a)) ? fmt2(a.s, alertLevelPrice(a)) : "",
      interval: a.moveInterval || a.interval || a.candleInterval || "",
      time: stamp(a.lastTriggered || a.fired || now),
      timenow: stamp(now),
      ...LEGACY_EMPTY_PLACEHOLDERS
    };
  }
  var alertNotificationText = (a, fmt2, now) => formatAlertMessage(a.message || defaultAlertMessage(a), alertMessageValues(a, fmt2, now));

  // src/alerts/alert-storage.js
  var ALERT_KEY = KEYS.alerts;
  var ALERT_LOG_KEY = KEYS.alertLog;
  var DRAWINGS_KEY_PREFIX = KEYS.drawingsPrefix;
  var ALERT_SCHEMA_KEY = KEYS.alertSchema;
  var ALERT_BACKUP_KEY = KEYS.alertsBackup;
  var ALERT_REJECTED_KEY = KEYS.alertsRejected;
  var ALERT_ROLLING_KEY = KEYS.alertRolling;
  var MAX_ROLLING_STORE_CHARS = 6e5;
  var ALERT_SCHEMA_VERSION = 2;
  var MAX_FIRED_ALERTS = 1e3;
  var MAX_ALERT_LOG_ENTRIES = 300;
  var MAX_REJECTED_ALERTS = 100;
  var MAX_ALERT_MESSAGE_LENGTH = 240;
  var MAX_ALERT_TITLE_LENGTH = 80;
  var MAX_ALERT_SETTINGS_CHARS = 4e3;
  var MAX_ALERT_IMPORT_CHARS = 1e6;
  var ALERT_EXPORT_VERSION = 1;
  var ALERT_SYMBOL_RE = /^[\p{L}\p{M}\p{N}_./#-]{1,50}$/u;
  var ALERT_ID_RE = /^[a-z0-9]{4,24}$/;
  var DRAWING_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  var INDICATOR_NAME_RE = /^[A-Za-z0-9_]{1,40}$/;
  var ALERT_EVERY_COOLDOWN_MS = 5e3;
  var ALERT_END_REASONS = ["triggered", "expired", "missed", "drawing_removed"];
  var ALERT_STORAGE_FULL_MESSAGE = "Alert not saved: storage full or blocked.";
  var ALERT_COMMON_FIELDS = ["watchlistId", "id", "kind", "s", "created", "fired", "endReason", "hit", "paused", "trigger", "title", "message", "notifications", "sound", "lastPrice", "lastTime", "lastTriggered", "triggerCount", "cooldownMs"];
  var PRICE_ALERT_FIELDS = ["crossingSince", "condition", "price", "base", "amount", "moveInterval", "dir", "candles", "candleInterval", "windowStartBar"];
  var DRAWING_ALERT_FIELDS = ["drawingId", "drawingType", "condition"];
  var INDICATOR_ALERT_FIELDS = ["closeOnly", "indicator", "signal", "interval", "name", "settings", "params", "lastBar"];
  var isPriceAlert = (a) => a.kind === void 0 || a.kind === "price";
  var isIndicatorAlert = (a) => a.kind === "indicator";
  var isDrawingAlert = (a) => a.kind === "drawing";
  var isOptionalFinite = (value) => value === void 0 || Number.isFinite(value);
  var isPlainObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);
  var chartIntervalOrDefault = () => typeof state.tf === "string" && isAlertTimeframe(state.tf) ? state.tf : "1m";
  var cloneJson = (value) => JSON.parse(JSON.stringify(value));
  var alertStorageListeners = [];
  function reportAlertStorageProblem(message) {
    log.warn("alert-storage", message);
    for (const fn2 of alertStorageListeners) {
      try {
        fn2(message);
      } catch (err) {
        log.warn("alert-storage-listener", err);
      }
    }
  }
  function upgradeLegacyAlert(raw) {
    if (!isPlainObject(raw)) return raw;
    const a = { ...raw };
    if (a.trigger === "bar" || a.trigger === "minute") a.trigger = "every";
    delete a.expiresAt;
    if (!isIndicatorAlert(a)) delete a.interval;
    if (isPriceAlert(a) && a.dir === void 0 && isMovingCondition(a.condition)) a.dir = a.condition && a.condition.startsWith("moving_down") ? "down" : "up";
    if (isPriceAlert(a) && isMovingCondition(a.condition)) {
      if (a.candleDeadline !== void 0 || a.candles !== void 0 && a.windowStartBar === void 0) {
        if (isValidCandleCount(a.candles)) {
          a.candleInterval = isAlertTimeframe(a.candleInterval) ? a.candleInterval : chartIntervalOrDefault();
          a.windowStartBar = alertCandleWindowStart(a.candleInterval, Date.now());
        }
        delete a.candleDeadline;
      }
      if (isUsablePrice(a.base)) a.price = a.base;
    }
    return a;
  }
  function validateAlert(a) {
    if (!isPlainObject(a)) return "not an object";
    if (typeof a.id !== "string" || !ALERT_ID_RE.test(a.id)) return "invalid id";
    if (a.watchlistId !== void 0 && (typeof a.watchlistId !== "string" || !ALERT_ID_RE.test(a.watchlistId))) return "invalid watchlist id";
    if (typeof a.s !== "string" || !ALERT_SYMBOL_RE.test(a.s)) return "invalid symbol";
    if (a.closeOnly !== void 0 && typeof a.closeOnly !== "boolean") return "invalid close option";
    if (!isOptionalFinite(a.crossingSince)) return "invalid crossing baseline";
    if (!Number.isFinite(a.created) || !Number.isFinite(a.fired) || a.fired < 0) return "invalid timestamps";
    if (!isOptionalFinite(a.hit) || !isOptionalFinite(a.lastPrice) || !isOptionalFinite(a.lastTime) || !isOptionalFinite(a.lastTriggered) || !isOptionalFinite(a.lastBar)) return "invalid runtime value";
    if (a.triggerCount !== void 0 && !(Number.isInteger(a.triggerCount) && a.triggerCount >= 0)) return "invalid trigger count";
    if (a.paused !== void 0 && typeof a.paused !== "boolean") return "invalid paused flag";
    if (a.cooldownMs !== void 0 && !(Number.isSafeInteger(a.cooldownMs) && a.cooldownMs >= 0)) return "invalid cooldown";
    if (a.endReason !== void 0 && !ALERT_END_REASONS.includes(a.endReason)) return "invalid end reason";
    if (a.trigger !== void 0 && !ALERT_TRIGGERS.includes(a.trigger)) return "unsupported trigger";
    if (a.title !== void 0 && typeof a.title !== "string") return "invalid title";
    if (a.message !== void 0 && typeof a.message !== "string") return "invalid message";
    if (a.sound !== void 0 && !ALERT_SOUND_IDS.includes(a.sound)) return "unknown sound";
    if (a.notifications !== void 0 && !(Array.isArray(a.notifications) && a.notifications.every((x) => typeof x === "string"))) return "invalid notifications";
    if (a.kind !== void 0 && !["price", "drawing", "indicator"].includes(a.kind)) return "unknown alert kind";
    if (isIndicatorAlert(a)) return indicatorShapeError(a);
    if (isDrawingAlert(a)) return drawingShapeError(a);
    return priceShapeError(a);
  }
  function indicatorShapeError(a) {
    if (typeof a.indicator !== "string" || !INDICATOR_NAME_RE.test(a.indicator)) return "invalid indicator name";
    if (typeof a.signal !== "string" || !INDICATOR_NAME_RE.test(a.signal)) return "invalid indicator signal";
    if (!isAlertTimeframe(a.interval)) return "unsupported timeframe";
    if (a.settings !== void 0 && !isPlainObject(a.settings)) return "invalid indicator settings";
    if (a.params !== void 0 && !(isPlainObject(a.params) && Object.keys(a.params).length <= MAX_ALERT_PARAMS && Object.values(a.params).every(Number.isFinite))) return "invalid indicator alert options";
    return null;
  }
  function drawingShapeError(a) {
    if (typeof a.drawingId !== "string" || !DRAWING_ID_RE.test(a.drawingId)) return "invalid drawing id";
    if (!DRAWING_ALERT_TYPES.includes(a.drawingType)) return "unsupported drawing type";
    return isValidDrawingCondition(a.drawingType, a.condition) ? null : "unsupported drawing condition";
  }
  function priceShapeError(a) {
    if (a.moveInterval !== void 0 && (!["moving_up_pct", "moving_down_pct"].includes(a.condition) || !isAlertTimeframe(a.moveInterval) || a.candles !== void 0)) return "invalid rolling interval";
    const waitingForPrice = a.moveInterval && a.price === void 0 && a.base === void 0;
    if (!waitingForPrice && !isUsablePrice(a.price)) return "invalid price";
    if (a.dir !== "up" && a.dir !== "down") return "invalid direction";
    if (a.condition === void 0) return a.candles === void 0 ? null : "candles need a moving condition";
    if (!isValidPriceCondition(a.condition)) return "unsupported condition";
    if (isMovingCondition(a.condition)) {
      if (!waitingForPrice && !isUsablePrice(a.base) || !isUsablePrice(a.amount)) return "invalid moving alert amount or reference price";
      if (a.candles === void 0) return a.candleInterval === void 0 && a.windowStartBar === void 0 ? null : "window fields without candles";
      if (a.condition !== "moving_up_pct") return "only Moving up % has a candle window";
      if (!isValidCandleCount(a.candles) || !isAlertTimeframe(a.candleInterval) || !Number.isInteger(a.windowStartBar)) return "invalid candle window";
      return null;
    }
    return a.candles === void 0 ? null : "candles need a moving condition";
  }
  function normalizeAlertState(a) {
    if (a.fired > 0) {
      delete a.paused;
      if (!ALERT_END_REASONS.includes(a.endReason)) a.endReason = "triggered";
    } else {
      delete a.endReason;
      if (a.paused === false) delete a.paused;
    }
    if (a.triggerCount === void 0 && a.lastTriggered !== void 0) a.triggerCount = 1;
    return a;
  }
  function sanitizeAlert(raw) {
    if (!isPlainObject(raw)) return { error: "not an object" };
    const source = upgradeLegacyAlert(raw);
    const kindFields = isIndicatorAlert(source) ? INDICATOR_ALERT_FIELDS : isDrawingAlert(source) ? DRAWING_ALERT_FIELDS : PRICE_ALERT_FIELDS;
    const clean2 = {};
    for (const field of [...ALERT_COMMON_FIELDS, ...kindFields]) if (source[field] !== void 0) clean2[field] = source[field];
    if (typeof clean2.title === "string") clean2.title = clean2.title.trim().slice(0, MAX_ALERT_TITLE_LENGTH);
    if (typeof clean2.message === "string") clean2.message = clean2.message.slice(0, MAX_ALERT_MESSAGE_LENGTH);
    if (!clean2.title) delete clean2.title;
    if (Array.isArray(clean2.notifications)) clean2.notifications = normalizedAlertChannels(clean2.notifications);
    if (clean2.params !== void 0) clean2.params = cloneJson(clean2.params);
    if (clean2.settings !== void 0) {
      if (!isPlainObject(clean2.settings) || JSON.stringify(clean2.settings).length > MAX_ALERT_SETTINGS_CHARS) return { error: "invalid indicator settings" };
      clean2.settings = cloneJson(clean2.settings);
    }
    const error = validateAlert(clean2);
    return error ? { error } : { alert: normalizeAlertState(clean2) };
  }
  var isValidLogEntry = (e) => isPlainObject(e) && typeof e.id === "string" && typeof e.s === "string" && typeof e.text === "string" && Number.isFinite(e.time);
  var sanitizeLogList = (list) => Array.isArray(list) ? list.filter(isValidLogEntry).slice(0, MAX_ALERT_LOG_ENTRIES) : [];
  function sanitizeAlertList(list) {
    const alertsOut = [], rejected = [], seen = /* @__PURE__ */ new Set(), settings = /* @__PURE__ */ new Map();
    for (const item of Array.isArray(list) ? list : []) {
      const result = sanitizeAlert(item);
      if (!result.alert) {
        rejected.push({ item, error: result.error });
        continue;
      }
      if (seen.has(result.alert.id)) {
        rejected.push({ item, error: "duplicate id" });
        continue;
      }
      seen.add(result.alert.id);
      if (result.alert.settings) {
        const key = JSON.stringify(result.alert.settings);
        if (!settings.has(key)) settings.set(key, result.alert.settings);
        result.alert.settings = settings.get(key);
      }
      alertsOut.push(result.alert);
    }
    return { alerts: alertsOut, rejected };
  }
  function readStoredAlerts() {
    const raw = store.get(ALERT_KEY, []);
    const result = sanitizeAlertList(raw);
    return { ...result, unreadable: !Array.isArray(raw) };
  }
  var readStoredAlertLog = () => sanitizeLogList(store.get(ALERT_LOG_KEY, []));
  function quarantineAlerts(rejected) {
    if (!rejected.length) return;
    const kept = store.get(ALERT_REJECTED_KEY, []);
    const entries = rejected.map((r) => ({ at: Date.now(), error: r.error, item: r.item }));
    const merged = [...entries, ...Array.isArray(kept) ? kept : []].slice(0, MAX_REJECTED_ALERTS);
    if (store.set(ALERT_REJECTED_KEY, merged) === false) reportAlertStorageProblem(`${rejected.length} invalid alert(s) could not be isolated.`);
    else reportAlertStorageProblem(`${rejected.length} invalid alert(s) moved to "${ALERT_REJECTED_KEY}".`);
  }
  function readStoredRollingMoves() {
    const raw = store.get(ALERT_ROLLING_KEY, {});
    return isPlainObject(raw) ? raw : {};
  }
  function writeStoredRollingMoves(moves) {
    const kept = {};
    let size = 2;
    for (const [id, snapshot] of Object.entries(moves)) {
      const cost = id.length + JSON.stringify(snapshot).length + 4;
      if (size + cost > MAX_ROLLING_STORE_CHARS) continue;
      kept[id] = snapshot;
      size += cost;
    }
    return store.set(ALERT_ROLLING_KEY, kept) !== false;
  }
  function dropStoredRollingMoves() {
    return Object.keys(readStoredRollingMoves()).length > 0 && store.set(ALERT_ROLLING_KEY, {}) !== false;
  }
  function migrateAlertStorage() {
    const version = store.get(ALERT_SCHEMA_KEY, 1);
    if (Number.isInteger(version) && version >= ALERT_SCHEMA_VERSION) return { migrated: false };
    const raw = store.get(ALERT_KEY, null);
    if (!Array.isArray(raw) || !raw.length) {
      store.set(ALERT_SCHEMA_KEY, ALERT_SCHEMA_VERSION);
      return { migrated: false };
    }
    if (store.set(ALERT_BACKUP_KEY, { version, savedAt: Date.now(), alerts: raw }) === false) {
      reportAlertStorageProblem("No backup space. Alerts still work; upgrade retries on restart.");
      return { migrated: false, failed: true };
    }
    const upgraded = sanitizeAlertList(raw);
    const wrote = store.set(ALERT_KEY, upgraded.alerts) !== false;
    const check = wrote ? store.get(ALERT_KEY, null) : null;
    const verified = Array.isArray(check) && check.length === upgraded.alerts.length && upgraded.alerts.length + upgraded.rejected.length === raw.length;
    if (!verified) {
      store.set(ALERT_KEY, raw);
      reportAlertStorageProblem("Upgrade reverted. Alerts unchanged.");
      return { migrated: false, failed: true };
    }
    quarantineAlerts(upgraded.rejected);
    store.set(ALERT_SCHEMA_KEY, ALERT_SCHEMA_VERSION);
    return { migrated: true, kept: upgraded.alerts.length, rejected: upgraded.rejected.length };
  }
  var alertStorageSeen = { alerts: null, log: null };
  var serializeForStorage = (value) => JSON.stringify(value);
  function writeAlertKey(key, slot, value) {
    const text2 = serializeForStorage(value);
    if (alertStorageSeen[slot] === text2) return true;
    if (store.set(key, value) === false) return false;
    alertStorageSeen[slot] = text2;
    return true;
  }
  var rememberStoredAlerts = (list) => {
    alertStorageSeen.alerts = serializeForStorage(list);
  };
  var rememberStoredLog = (list) => {
    alertStorageSeen.log = serializeForStorage(list);
  };
  function alertListChangedElsewhere() {
    if (alertStorageSeen.alerts === null) return false;
    return serializeForStorage(store.get(ALERT_KEY, [])) !== alertStorageSeen.alerts;
  }
  var ALERT_QUOTA_STEPS = [{ fired: 300, log: 150 }, { fired: 50, log: 50 }, { fired: 0, log: 0 }];
  var withoutOldFired = (list, keep) => {
    const keepIds = new Set(list.filter((a) => a.fired).sort((x, y) => y.fired - x.fired).slice(0, keep).map((a) => a.id));
    return list.filter((a) => !a.fired || keepIds.has(a.id));
  };
  function writeAlertState(alertList, logList) {
    const previous = store.get(ALERT_KEY, []);
    let nextAlerts = alertList, nextLog = logList, trimmed = false;
    let wroteAlerts = writeAlertKey(ALERT_KEY, "alerts", nextAlerts);
    if (!wroteAlerts && dropStoredRollingMoves()) wroteAlerts = writeAlertKey(ALERT_KEY, "alerts", nextAlerts);
    for (const step of ALERT_QUOTA_STEPS) {
      if (wroteAlerts) break;
      nextAlerts = withoutOldFired(nextAlerts, step.fired);
      trimmed = true;
      wroteAlerts = writeAlertKey(ALERT_KEY, "alerts", nextAlerts);
    }
    let wroteLog = wroteAlerts && writeAlertKey(ALERT_LOG_KEY, "log", nextLog);
    for (const step of ALERT_QUOTA_STEPS) {
      if (!wroteAlerts || wroteLog) break;
      if (step.log === 0 && logList.length) break;
      nextLog = nextLog.slice(0, step.log);
      trimmed = true;
      wroteLog = writeAlertKey(ALERT_LOG_KEY, "log", nextLog);
    }
    if (wroteAlerts && !wroteLog) {
      writeAlertKey(ALERT_KEY, "alerts", previous);
      rememberStoredAlerts(previous);
    }
    const ok = wroteAlerts && wroteLog;
    if (!ok) reportAlertStorageProblem(ALERT_STORAGE_FULL_MESSAGE);
    else if (trimmed) reportAlertStorageProblem("Storage low. Oldest alert history removed.");
    return { ok, alerts: nextAlerts, log: nextLog, trimmed };
  }

  // src/alerts/alert-leader.js
  var ALERT_LOCK_NAME = (globalThis.tradingScope || "") + "tv-alert-engine";
  var ALERT_LEASE_KEY = KEYS.alertLeader;
  var ALERT_LEASE_MS = 6e3;
  var ALERT_LEASE_BEAT_MS = 2e3;
  var ALERT_LEASE_VERIFY_MS = 60;
  var alertTabId = "t" + Date.now().toString(36) + Math.floor(Math.random() * 1e9).toString(36);
  var alertLeaderFlag = typeof navigator === "undefined";
  var alertElectionStarted = false;
  var alertLeaderListeners = [];
  var leaseValidUntil = Infinity;
  var alertIsLeader = () => PANE === 0 && alertLeaderFlag && Date.now() < leaseValidUntil;
  function setAlertLeader(isLeader) {
    if (alertLeaderFlag === isLeader) return;
    alertLeaderFlag = isLeader;
    for (const fn2 of alertLeaderListeners) {
      try {
        fn2(isLeader);
      } catch (err) {
        log.warn("alert-leader-listener", err);
      }
    }
  }
  var verifyTimer;
  function claimLease() {
    const lease = store.get(ALERT_LEASE_KEY, null), now = Date.now();
    const mine = isPlainObject(lease) && lease.id === alertTabId;
    const free = !isPlainObject(lease) || !(lease.until > now);
    if (!mine && !free) {
      setAlertLeader(false);
      return;
    }
    leaseValidUntil = now + ALERT_LEASE_MS;
    if (store.set(ALERT_LEASE_KEY, { id: alertTabId, until: leaseValidUntil }) === false) {
      leaseValidUntil = 0;
      setAlertLeader(false);
      return;
    }
    clearTimeout(verifyTimer);
    if (!alertLeaderFlag) verifyTimer = setTimeout(verifyLease, ALERT_LEASE_VERIFY_MS);
  }
  function verifyLease() {
    const lease = store.get(ALERT_LEASE_KEY, null);
    setAlertLeader(isPlainObject(lease) && lease.id === alertTabId && lease.until > Date.now());
  }
  function startLeaseElection(signal) {
    claimLease();
    const beat = setInterval(claimLease, ALERT_LEASE_BEAT_MS);
    window.addEventListener("storage", (e) => {
      if (e.key === ALERT_LEASE_KEY) claimLease();
    }, { signal });
    signal.addEventListener("abort", () => {
      clearInterval(beat);
      clearTimeout(verifyTimer);
      setAlertLeader(false);
      const lease = store.get(ALERT_LEASE_KEY, null);
      if (isPlainObject(lease) && lease.id === alertTabId) store.set(ALERT_LEASE_KEY, null);
    }, { once: true });
  }
  function startAlertLeaderElection() {
    if (PANE || alertElectionStarted || typeof navigator === "undefined") return;
    alertElectionStarted = true;
    onVisit((signal) => {
      if (!navigator.locks?.request) return startLeaseElection(signal);
      navigator.locks.request(ALERT_LOCK_NAME, { mode: "exclusive", signal }, async () => {
        if (signal.aborted) return;
        setAlertLeader(true);
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
        setAlertLeader(false);
      }).catch((err) => {
        if (!signal.aborted) {
          log.warn("alert-leader-lock", err);
          startLeaseElection(signal);
        }
      });
    });
  }

  // src/alerts/alert-log.js
  var alertLogEntries = () => state.alertLog.slice(0, MAX_ALERT_LOG_ENTRIES);
  function appendAlertLogEntries(entries) {
    const known = new Set(state.alertLog.map((e) => e.eventKey).filter(Boolean));
    const fresh = entries.filter((e) => !known.has(e.eventKey));
    state.alertLog = [...fresh.reverse(), ...state.alertLog].slice(0, MAX_ALERT_LOG_ENTRIES);
  }
  function keepNewestFiredAlerts() {
    const keep = new Set(firedAlerts().slice(0, MAX_FIRED_ALERTS).map((a) => a.id));
    state.alerts = state.alerts.filter((a) => !a.fired || keep.has(a.id));
  }
  var newAlertId = () => "a" + Date.now().toString(36) + Math.floor(Math.random() * 1e9).toString(36);
  var alertEventBase = (a, reason, now, eventKey) => ({ id: newAlertId(), eventKey, alertId: a.id, s: a.s, kind: a.kind || "price", reason, time: now });
  var stopEventText = (a, reason) => reason === "expired" ? `Expired: ${alertConditionSummary(a, alertPriceText)} was not reached within ${a.candles} candles (${a.candleInterval})` : reason === "missed" ? "Stopped: the vertical line passed while the alert engine was offline." : `Stopped: the drawing of this alert was deleted \xB7 ${alertConditionSummary(a, alertPriceText)}`;
  function stopAlert(a, reason, now) {
    a.fired = now;
    a.endReason = reason;
    delete a.paused;
    return { alert: a, event: { ...alertEventBase(a, reason, now, `${a.id}:${reason}:${now}`), title: alertDisplayTitle(a, alertPriceText), text: stopEventText(a, reason) } };
  }
  function rebaseMovingAlert(a, price, now) {
    a.base = price;
    a.price = price;
    if (hasCandleWindow(a)) a.windowStartBar = alertCandleWindowStart(a.candleInterval, now);
  }
  function fireAlert(a, price, now, extra = {}) {
    const count = (a.triggerCount || 0) + 1;
    const view = { ...a, ...extra, hit: price, lastTriggered: now, triggerCount: count };
    const event = {
      ...alertEventBase(a, "triggered", now, `${a.id}:${count}`),
      hit: price,
      title: alertDisplayTitle(view, alertPriceText),
      text: alertNotificationText(view, alertPriceText, now)
    };
    Object.assign(a, extra);
    a.hit = price;
    a.lastTriggered = now;
    a.triggerCount = count;
    if (a.trigger === "every") {
      if (isMovingCondition(a.condition) && !a.moveInterval) rebaseMovingAlert(a, price, now);
    } else {
      a.fired = now;
      a.endReason = "triggered";
      delete a.paused;
    }
    return { alert: a, event };
  }
  function claimAlertEntries(entries) {
    if (!alertListChangedElsewhere()) return entries;
    const stored = readStoredAlerts();
    if (stored.unreadable) return entries;
    const byId = new Map(stored.alerts.map((a) => [a.id, a])), known = new Map(state.alerts.map((a) => [a.id, a]));
    const accepted = [];
    for (const entry of entries) {
      const current2 = byId.get(entry.alert.id), triggered = entry.event.reason === "triggered";
      if (!current2 || current2.fired || triggered && current2.paused) continue;
      if (triggered && (current2.triggerCount || 0) >= entry.alert.triggerCount) continue;
      byId.set(current2.id, entry.alert);
      accepted.push(entry);
    }
    state.alerts = [...byId.values()].map((a) => {
      const mine = known.get(a.id);
      if (mine && mine !== a && mine.lastPrice !== void 0 && a.lastPrice === void 0) {
        a.lastPrice = mine.lastPrice;
        a.lastTime = mine.lastTime;
      }
      return a;
    });
    state.alertLog = readStoredAlertLog();
    return accepted;
  }
  function commitAlertEntries(entries, { writeLog = true } = {}) {
    if (!entries.length) return;
    const accepted = claimAlertEntries(entries);
    invalidateAlertIndex();
    if (!accepted.length) {
      markAlertStorageSeen();
      emitAlertsChanged();
      return;
    }
    if (writeLog) appendAlertLogEntries(accepted.map((e) => e.event));
    keepNewestFiredAlerts();
    if (!persistAlerts().ok) {
      reloadAlertsFromStorage();
      return;
    }
    notifyAlertsFired(accepted.filter((e) => e.event.reason === "triggered"));
  }

  // src/indicators/core/kit.js
  var INDREG = /* @__PURE__ */ (function() {
    const mods = {};
    return { register(t, m) {
      mods[t] = m;
    }, get: (t) => mods[t], types: () => Object.keys(mods) };
  })();
  var INDKIT = /* @__PURE__ */ (function() {
    const SRCS = ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4", "hlcc4"];
    const LSTY = ["Solid", "Dotted", "Dashed", "Large dashed"], LSTY_N = { Solid: 0, Dotted: 1, Dashed: 2, "Large dashed": 3 };
    const LEN = { k: "len", l: "Length", t: "n", min: 1, max: 500, step: 1 }, SRCF = { k: "src", l: "Source", t: "s", o: SRCS }, COL = { k: "color", l: "Color", t: "c" }, WID = { k: "w", l: "Thickness", t: "n", min: 1, max: 5, step: 1 };
    const OFFF = { k: "off", l: "Offset", t: "n", min: -500, max: 500, step: 1 };
    const tabOf = (f) => f.tab || (f.t === "c" || f.t === "b" && /^show/.test(f.k) || /Style$/.test(f.k) || f.k === "w" || f.k === "op" ? "style" : "inputs");
    const rgba = (h, a) => {
      const hex = /^#[0-9a-f]{6}$/i.test(String(h)) ? String(h) : "#888888";
      const n = parseInt(hex.slice(1), 16);
      const alpha = Math.max(0, Math.min(1, Number(a) || 0));
      return alpha === 0 ? "rgba(0,0,0,0)" : `rgba(${n >> 16},${n >> 8 & 255},${n & 255},${alpha})`;
    };
    const opac = (p, k) => Math.max(0, Math.min(100, +(p[k + "Opacity"] ?? 100))) / 100;
    const colorAlpha = (p, k) => rgba(p[k], opac(p, k));
    const srcv = (b, s) => s === "open" ? b.open : s === "high" ? b.high : s === "low" ? b.low : s === "hl2" ? (b.high + b.low) / 2 : s === "hlc3" ? (b.high + b.low + b.close) / 3 : s === "ohlc4" ? (b.open + b.high + b.low + b.close) / 4 : s === "hlcc4" ? (b.high + b.low + 2 * b.close) / 4 : b.close;
    const cmp = (v) => v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e3 ? (v / 1e3).toFixed(2) + "K" : v.toFixed(2);
    const fv = (v) => v.toFixed(state.map[state.sym] ? state.map[state.sym].dec : 2);
    const line = (o) => chart.addSeries(LightweightCharts.LineSeries, Object.assign({ priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, o));
    const findTime = (d2, t) => {
      let lo = 0, hi = d2.length - 1;
      while (lo <= hi) {
        const m = lo + hi >> 1;
        if (d2[m].time === t) return m;
        d2[m].time < t ? lo = m + 1 : hi = m - 1;
      }
      return -1;
    };
    const validAnchor = (a) => !!a && Number.isFinite(a.time) && Number.isFinite(a.value);
    const anchorAt = (ind, d2) => {
      if (!ind || !ind.anchor) return -1;
      if (!validAnchor(ind.anchor)) {
        ind.anchor = null;
        return -1;
      }
      const i = findTime(d2, ind.anchor.time);
      if (i < 0) ind.anchor = null;
      return i;
    };
    const setAnchor = (ind, d2, idx, value) => {
      if (ind && ind.settled && !ind.anchor && idx >= 0 && idx < d2.length && Number.isFinite(value)) ind.anchor = { time: d2[idx].time, value };
    };
    const validBar = (b) => !!b && Number.isFinite(b.time) && Number.isFinite(b.open) && Number.isFinite(b.high) && Number.isFinite(b.low) && Number.isFinite(b.close);
    const cleanBars = (d2) => {
      for (let i = 0; i < d2.length; i++) if (!validBar(d2[i])) return d2.filter(validBar);
      return d2;
    };
    const TEXT_LIGHT = "#ffffff", TEXT_DARK = "#131722", MIN_LIGHT_CONTRAST = 3.5;
    const channelLuminance = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const luminance = (r, g2, b) => 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g2) + 0.0722 * channelLuminance(b);
    const parseRgb = (c) => {
      const hex = /^#([0-9a-f]{6})$/i.exec(String(c));
      if (hex) {
        const n = parseInt(hex[1], 16);
        return [n >> 16, n >> 8 & 255, n & 255];
      }
      const fn2 = /^rgba?\(\s*(\d{1,3})[,\s]+(\d{1,3})[,\s]+(\d{1,3})/i.exec(String(c));
      return fn2 ? [+fn2[1], +fn2[2], +fn2[3]] : null;
    };
    const readableText = (background) => {
      const rgb = parseRgb(background);
      if (!rgb) return TEXT_LIGHT;
      const bg = luminance(...rgb) + 0.05;
      const lightContrast = 1.05 / bg, darkContrast = bg / (luminance(...parseRgb(TEXT_DARK)) + 0.05);
      return lightContrast >= MIN_LIGHT_CONTRAST || lightContrast >= darkContrast ? TEXT_LIGHT : TEXT_DARK;
    };
    return { readableText, anchorAt, setAnchor, validBar, cleanBars, SRCS, LEN, SRCF, COL, WID, OFFF, LSTY, LSTY_N, tabOf, rgba, opac, colorAlpha, srcv, cmp, fv, line };
  })();

  // src/alerts/alert-normalize.js
  function parseAlertPrice(text2) {
    const ascii = String(text2).replace(/[۰-۹]/g, (c) => c.charCodeAt(0) - 1776).replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 1632).replace(/٫/g, ".").replace(/[,٬\s]/g, "");
    return /^\d+(\.\d+)?$/.test(ascii) ? Number(ascii) : NaN;
  }
  function normalizeAlertSymbol(symbol) {
    if (typeof symbol !== "string") return null;
    const normalized = symbol.trim().toUpperCase();
    return ALERT_SYMBOL_RE.test(normalized) ? normalized : null;
  }
  var isKnownAlertSymbol = (symbol) => !!state.map[symbol];
  var alertMessageText = (options, fallback) => typeof options.message === "string" ? options.message.slice(0, MAX_ALERT_MESSAGE_LENGTH) : fallback;
  var alertChannels = (options) => Array.isArray(options.notifications) ? normalizedAlertChannels(options.notifications) : [...DEFAULT_ALERT_NOTIFICATIONS];
  var alertTitleText = (options) => typeof options.title === "string" ? options.title.trim().slice(0, MAX_ALERT_TITLE_LENGTH) : "";
  var livePrice = (symbol) => Number(state.map[symbol] && state.map[symbol].p);
  var upOrDown = (condition, price, last) => condition === "moving_up_pct" ? "up" : condition === "moving_down_pct" ? "down" : price > last ? "up" : "down";
  function commonAlertFields(options, fallbackMessage) {
    const title = alertTitleText(options);
    return {
      ...typeof options.closeOnly === "boolean" ? { closeOnly: options.closeOnly } : {},
      trigger: options.trigger === void 0 ? "once" : options.trigger,
      message: alertMessageText(options, fallbackMessage),
      notifications: alertChannels(options),
      ...title ? { title } : {},
      ...ALERT_SOUND_IDS.includes(options.sound) ? { sound: options.sound } : {}
    };
  }
  var triggerError = (options, allowed) => options.trigger === void 0 || allowed.includes(options.trigger) ? null : 'Unsupported trigger: choose "Only once" or "Every time".';
  var alertIntervalError = (options) => options.interval === void 0 || isAlertTimeframe(options.interval) ? null : "Choose a supported Binance Futures timeframe.";
  var barIntervalFor = (options) => isAlertTimeframe(options.interval) ? options.interval : chartIntervalOrDefault();
  function buildPriceAlertFields(symbol, price, options, last, ignoreId = "") {
    const condition = options.condition === void 0 ? LEGACY_LEVEL_CONDITION : options.condition;
    if (!isValidPriceCondition(condition)) return { ok: false, error: "Unsupported alert condition." };
    const sameCondition = (x) => x.id !== ignoreId && isPriceAlert(x) && x.s === symbol && (x.condition || LEGACY_LEVEL_CONDITION) === condition;
    if (isMovingCondition(condition)) return buildMovingAlertFields(condition, options, last, sameCondition);
    if (options.candles !== void 0 && options.candles !== null) return { ok: false, error: "Candles only applies to Moving up %." };
    if (!isUsablePrice(price)) return { ok: false, error: "Enter a price above 0." };
    if (condition === LEGACY_LEVEL_CONDITION && price === last) return { ok: false, error: "That is the current price." };
    if (pendingAlerts().some((x) => sameCondition(x) && x.price === price)) return { ok: false, error: "This alert already exists." };
    const fields = { price, dir: upOrDown(condition, price, last) };
    return { ok: true, fields: options.condition === void 0 ? fields : { condition, ...fields } };
  }
  function buildMovingAlertFields(condition, options, last, sameCondition) {
    const amountError = movingAmountError(condition, options.amount);
    if (amountError) return { ok: false, error: amountError };
    const fields = { condition, price: last, base: last, amount: options.amount, dir: upOrDown(condition, last, last) };
    if (options.candles == null) {
      fields.moveInterval = barIntervalFor(options);
      if (!Object.values(TFS).includes(fields.moveInterval)) return { ok: false, error: "Choose a chart interval." };
    }
    if (options.candles !== void 0 && options.candles !== null) {
      if (condition !== "moving_up_pct") return { ok: false, error: "Candles only applies to Moving up %." };
      if (!isValidCandleCount(options.candles)) return { ok: false, error: ALERT_CANDLE_COUNT_ERROR };
      const interval = barIntervalFor(options);
      Object.assign(fields, { candles: options.candles, candleInterval: interval, windowStartBar: alertCandleWindowStart(interval, alertNow()) });
    }
    if (pendingAlerts().some((x) => sameCondition(x) && x.amount === fields.amount && x.candles === fields.candles && x.moveInterval === fields.moveInterval && x.candleInterval === fields.candleInterval)) return { ok: false, error: "This alert already exists." };
    return { ok: true, fields };
  }
  function addWatchlistPercentAlerts(symbolInputs, options) {
    const symbols = [...new Set(symbolInputs.map(normalizeAlertSymbol))];
    if (!symbols.length) return { ok: false, error: "The watchlist is empty." };
    if (symbols.some((s) => !s || !isKnownAlertSymbol(s))) return { ok: false, error: "Unknown symbol." };
    const { condition, amount, interval: moveInterval } = options;
    if (!["moving_up_pct", "moving_down_pct"].includes(condition) || !Object.values(TFS).includes(moveInterval)) return { ok: false, error: "Choose a percentage move and chart interval." };
    const invalid = movingAmountError(condition, amount) || triggerError(options, ALERT_TRIGGERS);
    if (invalid) return { ok: false, error: invalid };
    return runAlertTransaction(() => {
      const wanted2 = new Set(symbols), created = Date.now(), common = commonAlertFields(options, "{{ticker}} {{condition}}");
      let watchlistId;
      for (const a of pendingAlerts()) if (isPriceAlert(a) && a.condition === condition && a.amount === amount && a.moveInterval === moveInterval) {
        wanted2.delete(a.s);
        watchlistId ||= matchingWatchlistId(a, common);
      }
      watchlistId ||= newAlertId();
      for (const s of wanted2) {
        const last = livePrice(s), priced = isUsablePrice(last);
        const a = {
          id: newAlertId(),
          watchlistId,
          kind: "price",
          s,
          condition,
          amount,
          moveInterval,
          created,
          fired: 0,
          dir: condition === "moving_up_pct" ? "up" : "down",
          ...priced ? { price: last, base: last, lastPrice: last } : {},
          ...common
        };
        if (priced) evaluateRollingMove(a, last, alertNow());
        state.alerts.push(a);
      }
      return { ok: true, noop: !wanted2.size, added: [...wanted2], skipped: symbols.length - wanted2.size };
    });
  }
  function addAlert(symbolInput, price, options = {}) {
    const symbol = normalizeAlertSymbol(symbolInput);
    if (!symbol) return { ok: false, error: "Unknown symbol." };
    const last = livePrice(symbol);
    if (!isMovingCondition(options.condition) && !isUsablePrice(price)) return { ok: false, error: "Enter a price above 0." };
    if (!isUsablePrice(last)) return { ok: false, error: "No live price for this symbol yet." };
    const invalid = triggerError(options, ALERT_TRIGGERS) || alertIntervalError(options);
    if (invalid) return { ok: false, error: invalid };
    return runAlertTransaction(() => {
      const built = buildPriceAlertFields(symbol, price, options, last);
      if (!built.ok) return built;
      state.alerts.push({
        id: newAlertId(),
        kind: "price",
        s: symbol,
        ...built.fields,
        created: Date.now(),
        fired: 0,
        lastPrice: last,
        ...commonAlertFields(options, `${symbol} price alert, {{exchange}}:{{ticker}}`)
      });
      if (built.fields.moveInterval) evaluateRollingMove(state.alerts[state.alerts.length - 1], last, alertNow());
      return { ok: true };
    });
  }
  function addDrawingAlert(symbolInput, drawing, condition, options = {}) {
    const symbol = normalizeAlertSymbol(symbolInput);
    if (!symbol) return { ok: false, error: "Unknown symbol." };
    if (!isDrawingAlertable(drawing) || typeof drawing.id !== "string" || !DRAWING_ID_RE.test(drawing.id)) return { ok: false, error: "This drawing cannot trigger alerts." };
    if (!isValidDrawingCondition(drawing.type, condition)) return { ok: false, error: "Unsupported alert condition for this drawing." };
    if (!alertableDrawings(symbol).some((d2) => d2.id === drawing.id)) return { ok: false, error: `This drawing no longer exists on ${symbol}.` };
    const last = livePrice(symbol);
    if (!isUsablePrice(last)) return { ok: false, error: "No live price for this symbol yet." };
    const invalid = triggerError(options, ALERT_TRIGGERS);
    if (invalid) return { ok: false, error: invalid };
    return runAlertTransaction(() => {
      if (pendingAlerts().some((a) => isDrawingAlert(a) && a.s === symbol && a.drawingId === drawing.id && a.condition === condition)) return { ok: false, error: "This alert already exists." };
      state.alerts.push({
        id: newAlertId(),
        kind: "drawing",
        s: symbol,
        drawingId: drawing.id,
        drawingType: drawing.type,
        condition,
        created: Date.now(),
        fired: 0,
        lastPrice: last,
        lastTime: alertNow() / MS_PER_SECOND,
        ...commonAlertFields(options, "{{ticker}} {{condition}}")
      });
      return { ok: true };
    });
  }
  var indicatorRegistry = () => INDREG;
  var indicatorRequiresClose = (indicator) => indicatorRegistry()?.get(indicator)?.closeOnly === true;
  function indicatorConfigError(indicator, signal, params) {
    const registry = indicatorRegistry();
    if (!registry) return null;
    const module = registry.get(indicator);
    if (!module) return "Unknown indicator.";
    const def = indicatorConditionDef(indicator, signal);
    if (!def) return "Unsupported indicator condition.";
    const resolved = resolveIndicatorAlertParams(def.params, params);
    return resolved.ok ? null : resolved.error;
  }
  var stableAlertJson = (value) => JSON.stringify(value, (_, v) => isPlainObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v);
  function matchingWatchlistId(a, common) {
    return a.watchlistId && ["title", "message", "trigger", "sound", "notifications", "closeOnly"].every((k) => stableAlertJson(a[k] || null) === stableAlertJson(common[k] || null)) ? a.watchlistId : void 0;
  }
  var sameIndicatorConfig = (a, symbol, indicator, signal, interval, settings, params) => isIndicatorAlert(a) && a.s === symbol && a.indicator === indicator && a.signal === signal && a.interval === interval && stableAlertJson(a.settings || {}) === stableAlertJson(settings || {}) && stableAlertJson(a.params || {}) === stableAlertJson(params || {});
  var indicatorConditionDef = (indicator, signal) => {
    const registry = indicatorRegistry(), module = registry ? registry.get(indicator) : null;
    return module && Array.isArray(module.alerts) ? module.alerts.find((x) => x.id === signal) || null : null;
  };
  function addIndicatorAlert(symbolInput, indicator, signal, options = {}) {
    return addIndicatorAlerts([symbolInput], indicator, signal, options, false);
  }
  function addIndicatorAlerts(symbolInputs, indicator, signal, options = {}, bulk = true) {
    const symbols = [...new Set(symbolInputs.map(normalizeAlertSymbol))];
    if (!symbols.length) return { ok: false, error: "Watchlist is empty." };
    if (symbols.some((s) => !s || !isKnownAlertSymbol(s))) return { ok: false, error: "Unknown symbol." };
    const registry = indicatorRegistry(), module = registry ? registry.get(indicator) : null;
    const condition = indicatorConditionDef(indicator, signal);
    if (!condition || condition.hidden) return { ok: false, error: "Unsupported indicator condition." };
    const interval = options.interval || chartIntervalOrDefault();
    if (!isAlertTimeframe(interval)) return { ok: false, error: "Choose a supported Binance Futures timeframe." };
    const invalid = triggerError(options, INDICATOR_ALERT_TRIGGERS);
    if (invalid) return { ok: false, error: invalid };
    const settings = isPlainObject(options.settings) ? cloneJson(options.settings) : {};
    if (typeof condition.available === "function" && !condition.available({ ...module.defaults, ...settings })) return { ok: false, error: "Needs a different indicator setting (e.g. smoothing on)." };
    const resolved = resolveIndicatorAlertParams(condition.params, options.params);
    if (!resolved.ok) return resolved;
    const params = resolved.params;
    const result = runAlertTransaction(() => {
      const wanted2 = new Set(symbols), common = { ...commonAlertFields(options, `${module.name} ${signal}, {{exchange}}:{{ticker}}`), ...indicatorRequiresClose(indicator) ? { closeOnly: true } : {} };
      let watchlistId;
      for (const a of pendingAlerts()) {
        if (wanted2.has(a.s) && sameIndicatorConfig(a, a.s, indicator, signal, interval, settings, params)) {
          wanted2.delete(a.s);
          if (bulk) watchlistId ||= matchingWatchlistId(a, common);
        }
      }
      if (!bulk && !wanted2.size) return { ok: false, error: "This alert already exists." };
      if (bulk) watchlistId ||= newAlertId();
      for (const symbol of wanted2) state.alerts.push({
        ...watchlistId ? { watchlistId } : {},
        id: newAlertId(),
        kind: "indicator",
        s: symbol,
        indicator,
        signal,
        interval,
        name: `${module.name} \xB7 ${condition.label || signal}`,
        settings,
        params,
        ...common,
        created: Date.now(),
        fired: 0,
        lastBar: 0
      });
      return { ok: true, noop: !wanted2.size, added: [...wanted2], skipped: symbols.length - wanted2.size };
    });
    if (result.ok) for (const symbol of result.added) primeIndicatorAlert(symbol, interval);
    return result;
  }

  // src/alerts/alert-indicator.js
  var drawingsCache = /* @__PURE__ */ new Map();
  function drawingsOfSymbol(symbol) {
    const now = performance.now();
    const cached = drawingsCache.get(symbol);
    if (cached && now - cached.at < DRAWINGS_CACHE_MS) return cached.items;
    const raw = store.get(DRAWINGS_KEY_PREFIX + symbol, []);
    const items = Array.isArray(raw) ? raw.filter(isDrawingAlertable) : [];
    if (drawingsCache.size >= DRAWINGS_CACHE_MAX) drawingsCache.clear();
    drawingsCache.set(symbol, { at: now, items });
    return items;
  }
  var alertableDrawings = (symbol) => {
    drawingsCache.delete(symbol);
    return drawingsOfSymbol(symbol);
  };
  var findAlertDrawing = (a) => drawingsOfSymbol(a.s).find((d2) => d2.id === a.drawingId) || null;
  function storedDrawingIds(symbol) {
    const raw = store.get(DRAWINGS_KEY_PREFIX + symbol, null);
    return Array.isArray(raw) ? new Set(raw.filter((d2) => isPlainObject(d2) && typeof d2.id === "string").map((d2) => d2.id)) : null;
  }
  function reconcileDrawingAlerts(symbols) {
    if (!alertEngineRuns()) return;
    const now = alertNow(), stopped = [];
    for (const symbol of new Set(symbols)) {
      const ids = storedDrawingIds(symbol);
      if (!ids) continue;
      for (const a of indexedAlerts(symbol)) if (isDrawingAlert(a) && !a.fired && !ids.has(a.drawingId)) stopped.push(stopAlert(a, "drawing_removed", now));
    }
    commitAlertEntries(stopped);
  }
  var reconcileAllDrawingAlerts = () => reconcileDrawingAlerts(state.alerts.filter((a) => isDrawingAlert(a) && !a.fired).map((a) => a.s));
  var indicatorAlertData = /* @__PURE__ */ new Map();
  var indicatorAlertLoads = /* @__PURE__ */ new Set();
  var indicatorAlertRetryAt = /* @__PURE__ */ new Map();
  var indicatorAlertGeneration = 0;
  function indicatorAlertHistoryLimit(relevant) {
    const needs = relevant.map((a) => {
      const registry = indicatorRegistry(), module = registry && registry.get(a.indicator);
      if (!module) return INDICATOR_ALERT_MIN_CANDLES;
      const params = { ...module.defaults, ...a.settings };
      if (a.indicator === "volume") params.showMA = true;
      try {
        return module.need(params);
      } catch (err) {
        log.warn("indicator-alert-need", err);
        return INDICATOR_ALERT_MIN_CANDLES;
      }
    });
    return Math.min(INDICATOR_ALERT_MAX_CANDLES, Math.max(INDICATOR_ALERT_MIN_CANDLES, ...needs) + 10);
  }
  var isUsableCandle = (c) => isPlainObject(c) && [c.time, c.open, c.high, c.low, c.close].every(Number.isFinite);
  var queuedIndicatorLoads = /* @__PURE__ */ new Map();
  var MAX_PARALLEL_INDICATOR_LOADS = 4;
  async function primeIndicatorAlert(symbol, interval) {
    const key = indicatorAlertKey(symbol, interval);
    if (!alertEngineRuns() || indicatorAlertData.has(key) || indicatorAlertLoads.has(key)) return;
    if (Date.now() < (indicatorAlertRetryAt.get(key) || 0)) return;
    const relevant = indicatorAlertsFor(symbol, interval);
    if (!relevant.length) return;
    if (indicatorAlertLoads.size >= MAX_PARALLEL_INDICATOR_LOADS) {
      queuedIndicatorLoads.set(key, [symbol, interval]);
      return;
    }
    indicatorAlertLoads.add(key);
    const generation = indicatorAlertGeneration;
    let reload = false;
    try {
      const limit = indicatorAlertHistoryLimit(relevant);
      const raw = await getJ(EXCHANGE.klinesUrl({ symbol, interval, limit }));
      if (!Array.isArray(raw) || !raw.length) throw new Error("No candle history returned");
      const candles = raw.map(candle).filter(isUsableCandle);
      if (!candles.length) throw new Error("No usable candles");
      if (generation !== indicatorAlertGeneration) reload = true;
      else {
        indicatorAlertData.set(key, candles);
        indicatorAlertRetryAt.delete(key);
        catchUpIndicatorAlerts(symbol, interval, candles);
      }
    } catch (err) {
      indicatorAlertRetryAt.set(key, Date.now() + INDICATOR_ALERT_RETRY_MS);
      reportIndicatorHealth(relevant, "History unavailable \xB7 retrying");
      log.warn("indicator-alert-history", err);
    } finally {
      indicatorAlertLoads.delete(key);
      while (queuedIndicatorLoads.size && indicatorAlertLoads.size < MAX_PARALLEL_INDICATOR_LOADS) {
        const [nextKey, pair] = queuedIndicatorLoads.entries().next().value;
        queuedIndicatorLoads.delete(nextKey);
        primeIndicatorAlert(...pair);
      }
    }
    if (reload) primeIndicatorAlert(symbol, interval);
  }
  function resetIndicatorAlertData() {
    indicatorAlertGeneration += 1;
    indicatorAlertData.clear();
    indicatorAlertRetryAt.clear();
    if (alertEngineRuns()) indicatorAlertStreams().map((key) => key.split("|")).forEach(([symbol, interval]) => primeIndicatorAlert(symbol, interval));
  }
  function pruneIndicatorAlertData() {
    if (!indicatorAlertData.size) return;
    if (!state.alertIndex) rebuildAlertIndex();
    const needed = new Set(state.alertStreamCache);
    for (const key of [...indicatorAlertData.keys()]) if (!needed.has(key)) {
      indicatorAlertData.delete(key);
      indicatorAlertRetryAt.delete(key);
    }
  }
  function mergeIndicatorAlertCandle(candles, next) {
    const last = candles[candles.length - 1];
    if (last.time === next.time) candles[candles.length - 1] = next;
    else if (next.time > last.time) candles.push(next);
    else return false;
    if (candles.length > INDICATOR_ALERT_TRIM_AT) candles.splice(0, candles.length - INDICATOR_ALERT_MAX_CANDLES);
    return true;
  }
  var indicatorHealth = /* @__PURE__ */ new WeakMap();
  var indicatorStatus = (a) => indicatorHealth.get(a) || "";
  function reportIndicatorHealth(members, status) {
    let changed = false;
    for (const a of members) if (indicatorStatus(a) !== status) {
      indicatorHealth.set(a, status);
      changed = true;
    }
    if (changed) emitAlertsChanged();
  }
  function groupIndicatorAlerts(relevant) {
    const groups = /* @__PURE__ */ new Map();
    for (const a of relevant) {
      const settings = a.settings || {}, groupKey = a.indicator + "|" + a.signal + stableAlertJson(settings) + stableAlertJson(a.params || {});
      if (!groups.has(groupKey)) groups.set(groupKey, { config: { indicator: a.indicator, signal: a.signal, settings, params: a.params || {} }, members: [] });
      groups.get(groupKey).members.push(a);
    }
    for (const group of groups.values()) group.config.onStatus = (status) => reportIndicatorHealth(group.members, status);
    return [...groups.values()];
  }
  var waitsForClose = (a) => a.closeOnly === true || indicatorRequiresClose(a.indicator);
  var indicatorEngineReady = () => !PANE && typeof window !== "undefined" && features.indicators && typeof features.indicators.alertSignalsFor === "function";
  function checkSymbolIndicatorAlerts(symbol, interval, kline) {
    if (!alertEngineRuns() || !indicatorEngineReady() || !kline || typeof kline !== "object") return;
    const relevant = indicatorAlertsFor(symbol, interval);
    if (!relevant.length) return;
    const candles = indicatorAlertData.get(indicatorAlertKey(symbol, interval));
    if (!candles || !candles.length) {
      primeIndicatorAlert(symbol, interval);
      return;
    }
    const next = bar(kline);
    if (!isUsableCandle(next) || !mergeIndicatorAlertCandle(candles, next)) return;
    const now = alertNow();
    const current2 = candles[candles.length - 1], entries = [];
    const calcCache = /* @__PURE__ */ new Map();
    for (const { config, members } of groupIndicatorAlerts(relevant)) {
      if (kline.x !== true && members.every(waitsForClose)) continue;
      config.calcCache = calcCache;
      const signalIds = new Set(features.indicators.alertSignalsFor(candles, [config]).map((x) => x.signal));
      for (const a of members) {
        if (waitsForClose(a) && kline.x !== true || !signalIds.has(a.signal) || a.lastBar === current2.time) continue;
        entries.push(fireAlert(a, Number(current2.close), now, { lastBar: current2.time }));
      }
    }
    commitAlertEntries(entries);
  }
  function catchUpIndicatorAlerts(symbol, interval, candles) {
    if (!alertEngineRuns() || !indicatorEngineReady()) return;
    const relevant = indicatorAlertsFor(symbol, interval);
    if (!relevant.length) return;
    const now = alertNow(), nowBar = alertBarIndex(interval, now), entries = [];
    const lastIsClosed = alertBarIndex(interval, candles[candles.length - 1].time * MS_PER_SECOND) < nowBar;
    const lastClosed = candles.length - (lastIsClosed ? 1 : 2);
    for (const { config, members } of groupIndicatorAlerts(relevant)) {
      const waiting = new Set(members);
      for (let end = lastClosed; end >= Math.max(1, lastClosed - INDICATOR_CATCH_UP_CANDLES + 1) && waiting.size; end -= 1) {
        const closed = candles[end], closedBar = alertBarIndex(interval, closed.time * MS_PER_SECOND);
        const signalIds = new Set(features.indicators.alertSignalsFor(candles.slice(0, end + 1), [config]).map((x) => x.signal));
        for (const a of [...waiting]) {
          if (closed.time <= (a.lastBar || 0) || closedBar <= alertBarIndex(interval, a.created) || happenedBeforeAlertSession(closed.time * MS_PER_SECOND)) {
            waiting.delete(a);
            continue;
          }
          if (!signalIds.has(a.signal)) continue;
          waiting.delete(a);
          entries.push(fireAlert(a, Number(closed.close), now, { lastBar: closed.time }));
        }
      }
    }
    commitAlertEntries(entries);
  }

  // src/alerts/alert-state.js
  var ALERT_SWEEP_MS = 5e3;
  var INDICATOR_ALERT_MIN_CANDLES = 300;
  var INDICATOR_ALERT_MAX_CANDLES = 1500;
  var INDICATOR_ALERT_TRIM_AT = 1600;
  var INDICATOR_ALERT_RETRY_MS = 15e3;
  var INDICATOR_CATCH_UP_CANDLES = 5;
  var DRAWINGS_CACHE_MS = 1e3;
  var DRAWINGS_CACHE_MAX = 40;
  var EMPTY_ALERT_LIST = Object.freeze([]);
  var alertPriceText = (symbol, price) => {
    const decimals = state.map[symbol] ? state.map[symbol].dec : 2;
    return Number(price).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  };
  var alertNow = () => Date.now() + (typeof state.skewOk !== "undefined" && state.skewOk && Number.isFinite(state.skew) ? state.skew : 0);
  var alertEngineRuns = () => !PANE && alertIsLeader();
  var ALERT_SESSION_STARTED_AT = Date.now();
  var happenedBeforeAlertSession = (timeMs) => timeMs < ALERT_SESSION_STARTED_AT;
  var alertListeners = [];
  var alertFireListeners = [];
  function invalidateAlertIndex() {
    state.alertIndex = state.alertSymbolCache = state.alertStreamCache = null;
  }
  function emitAlertsChanged() {
    for (const fn2 of alertListeners) {
      try {
        fn2();
      } catch (err) {
        log.warn("alerts-listener", err);
      }
    }
  }
  function notifyAlertsFired(entries) {
    for (const entry of entries) for (const fn2 of alertFireListeners) {
      try {
        fn2(entry.alert, entry.event);
      } catch (err) {
        log.warn("alerts-fire-listener", err);
      }
    }
  }
  var pendingAlerts = () => state.alerts.filter((a) => !a.fired);
  var activeAlerts = () => state.alerts.filter((a) => !a.fired && !a.paused);
  var pausedAlerts = () => state.alerts.filter((a) => !a.fired && a.paused);
  var firedAlerts = () => state.alerts.filter((a) => a.fired).sort((a, b) => b.fired - a.fired);
  var indicatorAlertKey = (symbol, interval) => `${symbol}|${interval}`;
  function rebuildAlertIndex() {
    state.alertIndex = /* @__PURE__ */ new Map();
    const streams = /* @__PURE__ */ new Set(), symbols = /* @__PURE__ */ new Set();
    for (const a of state.alerts) {
      const key = isIndicatorAlert(a) ? indicatorAlertKey(a.s, a.interval) : a.s;
      if (!state.alertIndex.has(key)) state.alertIndex.set(key, []);
      state.alertIndex.get(key).push(a);
      if (a.fired || a.paused) continue;
      symbols.add(a.s);
      if (isIndicatorAlert(a)) streams.add(key);
    }
    state.alertSymbolCache = [...symbols];
    state.alertStreamCache = [...streams];
  }
  var indexedAlerts = (key) => {
    if (!state.alertIndex) rebuildAlertIndex();
    return state.alertIndex.get(key) || EMPTY_ALERT_LIST;
  };
  var alertSymbols = () => {
    if (!state.alertIndex) rebuildAlertIndex();
    return alertIsLeader() ? state.alertSymbolCache : [];
  };
  var indicatorAlertStreams = () => {
    if (!state.alertIndex) rebuildAlertIndex();
    return alertIsLeader() ? state.alertStreamCache : [];
  };
  var indicatorAlertsFor = (symbol, interval) => indexedAlerts(indicatorAlertKey(symbol, interval)).filter((a) => !a.fired && !a.paused);
  function markAlertStorageSeen() {
    rememberStoredAlerts(store.get(ALERT_KEY, []));
    rememberStoredLog(store.get(ALERT_LOG_KEY, []));
  }
  var withoutTickBaseline = (a) => {
    delete a.lastPrice;
    delete a.lastTime;
    return a;
  };
  function loadAlertState() {
    migrateAlertStorage();
    const stored = readStoredAlerts();
    state.alerts = stored.alerts.map(withoutTickBaseline);
    state.alertLog = readStoredAlertLog();
    invalidateAlertIndex();
    markAlertStorageSeen();
    if (stored.rejected.length) {
      quarantineAlerts(stored.rejected);
      writeAlertState(state.alerts, state.alertLog);
    }
  }
  function reloadAlertsFromStorage() {
    const known = new Map(state.alerts.map((a) => [a.id, a]));
    state.alerts = readStoredAlerts().alerts.map((a) => {
      const old = known.get(a.id);
      if (old && old.lastPrice !== void 0) {
        a.lastPrice = old.lastPrice;
        a.lastTime = old.lastTime;
      }
      transferRollingMove(old, a);
      return a;
    });
    state.alertLog = readStoredAlertLog();
    invalidateAlertIndex();
    markAlertStorageSeen();
    emitAlertsChanged();
  }
  function persistAlerts() {
    const written = writeAlertState(state.alerts, state.alertLog);
    if (!written.ok) return { ok: false };
    if (written.trimmed) {
      state.alerts = written.alerts;
      state.alertLog = written.log;
    }
    invalidateAlertIndex();
    pruneIndicatorAlertData();
    emitAlertsChanged();
    appEvents.emit(APP_EVENTS.STREAMS_CHANGED);
    return { ok: written.ok };
  }
  var snapshotAlertState = () => ({ alerts: JSON.stringify(state.alerts), log: JSON.stringify(state.alertLog) });
  function restoreAlertState(snapshot) {
    const known = new Map(state.alerts.map((a) => [a.id, a]));
    state.alerts = JSON.parse(snapshot.alerts);
    state.alertLog = JSON.parse(snapshot.log);
    for (const a of state.alerts) transferRollingMove(known.get(a.id), a);
    invalidateAlertIndex();
  }
  function runAlertTransaction(mutate) {
    if (alertListChangedElsewhere()) reloadAlertsFromStorage();
    const snapshot = snapshotAlertState();
    let result;
    try {
      result = mutate();
    } catch (err) {
      restoreAlertState(snapshot);
      log.warn("alert-transaction", err);
      return { ok: false, error: "The alert change could not be applied." };
    }
    if (!result.ok) {
      restoreAlertState(snapshot);
      return result;
    }
    if (result.noop) return result;
    if (!persistAlerts().ok) {
      restoreAlertState(snapshot);
      emitAlertsChanged();
      return { ok: false, error: ALERT_STORAGE_FULL_MESSAGE };
    }
    return result;
  }
  var ROLLING_SAVE_MS = 5e3;
  var isRollingMoveAlert = (a) => isPriceAlert(a) && !!a.moveInterval && !a.fired && !a.paused;
  var savedRollingFor = (id) => Object.hasOwn(savedRollingMoves, id) ? savedRollingMoves[id] : void 0;
  var savedRollingMoves = {};
  var savedRollingText = "{}";
  function loadRollingMoves(now = alertNow()) {
    savedRollingMoves = readStoredRollingMoves();
    savedRollingText = JSON.stringify(savedRollingMoves);
    for (const a of state.alerts) {
      if (!isRollingMoveAlert(a)) continue;
      const snapshot = savedRollingFor(a.id);
      if (snapshot && happenedBeforeAlertSession(snapshot.time)) continue;
      importRollingMove(a, snapshot, now);
    }
  }
  function saveRollingMoves() {
    const next = {};
    for (const a of state.alerts) {
      if (!isRollingMoveAlert(a)) continue;
      const live = exportRollingMove(a);
      const snapshot = live === void 0 ? savedRollingFor(a.id) : live;
      if (snapshot && snapshot.signature === rollingMoveSignature(a)) next[a.id] = snapshot;
    }
    const text2 = JSON.stringify(next);
    if (text2 === savedRollingText) return;
    if (writeStoredRollingMoves(next)) {
      savedRollingMoves = next;
      savedRollingText = text2;
    }
  }

  // src/alerts/alert-eval.js
  function priceAlertSpec(a) {
    return { condition: a.condition || LEGACY_LEVEL_CONDITION, price: a.price, base: a.base, amount: a.amount, dir: a.dir };
  }
  var drawingGeometry = /* @__PURE__ */ new WeakMap();
  function evaluateAlertTick(a, price, now) {
    if (isDrawingAlert(a)) {
      const drawing = findAlertDrawing(a);
      if (!drawing) return null;
      const signature = JSON.stringify(drawing.points);
      const previousGeometry = drawingGeometry.get(a);
      drawingGeometry.set(a, signature);
      if (previousGeometry !== void 0 && signature !== previousGeometry) return { state: false, crossed: false };
      const previous2 = { price: Number.isFinite(a.lastPrice) ? a.lastPrice : price, time: Number.isFinite(a.lastTime) ? a.lastTime : now / MS_PER_SECOND };
      return evaluateDrawingTick(drawing, a.condition, previous2, { price, time: now / MS_PER_SECOND });
    }
    if (a.moveInterval) return evaluateRollingMove(a, price, now);
    const previous = Number.isFinite(a.lastPrice) ? a.lastPrice : livePrice(a.s);
    return evaluatePriceTick(priceAlertSpec(a), Number.isFinite(previous) ? previous : price, price);
  }
  var triggerAllows = (a, { state: state2, crossed }) => a.trigger === "every" ? crossed : state2;
  function sweepElapsedAlertWindows(now = alertNow()) {
    if (!alertEngineRuns()) return;
    commitAlertEntries(state.alerts.filter((a) => !a.fired && alertCandleWindowElapsed(a, now)).map((a) => stopAlert(a, "expired", now)));
  }
  function sweepElapsedAlertWindowsQuietly(now = alertNow()) {
    if (!alertEngineRuns()) return;
    commitAlertEntries(state.alerts.filter((a) => !a.fired && alertCandleWindowElapsed(a, now)).map((a) => stopAlert(a, "expired", now)), { writeLog: false });
  }
  function checkAlerts(symbol, price) {
    if (!alertEngineRuns() || !Number.isFinite(price) || !(price > 0)) return;
    const candidates = indexedAlerts(symbol);
    if (!candidates.length) return;
    const now = alertNow(), entries = [];
    for (const a of candidates) {
      if (isIndicatorAlert(a) || a.fired || a.paused) continue;
      if (alertCandleWindowElapsed(a, now)) {
        entries.push(stopAlert(a, "expired", now));
        continue;
      }
      const result = evaluateAlertTick(a, price, now);
      if (result === null) {
        const ids = storedDrawingIds(a.s);
        if (ids && !ids.has(a.drawingId)) entries.push(stopAlert(a, "drawing_removed", now));
        continue;
      }
      a.lastPrice = price;
      if (isDrawingAlert(a)) a.lastTime = now / MS_PER_SECOND;
      if (triggerAllows(a, result) && (a.trigger !== "every" || !a.lastTriggered || now - a.lastTriggered >= (a.cooldownMs ?? ALERT_EVERY_COOLDOWN_MS))) entries.push(fireAlert(a, price, now));
    }
    commitAlertEntries(entries);
  }
  function stopMissedTimeAlerts() {
    if (!alertEngineRuns()) return;
    const now = alertNow(), entries = [];
    for (const a of pendingAlerts()) {
      if (!isDrawingAlert(a) || a.drawingType !== "vline") continue;
      const time = findAlertDrawing(a)?.points?.[0]?.time;
      if (Number.isFinite(time) && time <= now / MS_PER_SECOND) entries.push(stopAlert(a, "missed", now));
      else a.lastTime = now / MS_PER_SECOND;
    }
    commitAlertEntries(entries, { writeLog: false });
  }
  loadAlertState();
  stopMissedTimeAlerts();
  sweepElapsedAlertWindowsQuietly();
  alertLeaderListeners.push((isLeader) => {
    if (isLeader) {
      reloadAlertsFromStorage();
      loadRollingMoves();
      stopMissedTimeAlerts();
      sweepElapsedAlertWindowsQuietly();
      reconcileAllDrawingAlerts();
      resetIndicatorAlertData();
      void recoverPriceCrossings();
    } else {
      saveRollingMoves();
      ++priceRecoveryGeneration;
    }
    appEvents.emit(APP_EVENTS.STREAMS_CHANGED);
  });
  if (!PANE) visitInterval(sweepElapsedAlertWindows, ALERT_SWEEP_MS);
  var saveRollingMovesIfLeader = () => {
    if (alertEngineRuns()) saveRollingMoves();
  };
  if (!PANE) visitInterval(saveRollingMovesIfLeader, ROLLING_SAVE_MS);
  alertListeners.push(saveRollingMovesIfLeader);
  visitListener(window, "pagehide", saveRollingMovesIfLeader);
  visitListener(window, "visibilitychange", () => {
    if (document.visibilityState === "hidden") saveRollingMovesIfLeader();
  });
  visitListener(window, "tv-drawings-saved", (e) => {
    const symbol = e.detail && e.detail.symbol;
    if (typeof symbol !== "string") return;
    drawingsCache.delete(symbol);
    reconcileDrawingAlerts([symbol]);
  });
  visitListener(window, "storage", (e) => {
    if (e.key === null || e.key === ALERT_KEY) {
      reloadAlertsFromStorage();
      if (alertEngineRuns()) activeAlerts().filter(isIndicatorAlert).forEach((a) => primeIndicatorAlert(a.s, a.interval));
      appEvents.emit(APP_EVENTS.STREAMS_CHANGED);
      return;
    }
    if (e.key === ALERT_LOG_KEY) {
      state.alertLog = readStoredAlertLog();
      markAlertStorageSeen();
      emitAlertsChanged();
      return;
    }
    if (typeof e.key === "string" && e.key.startsWith(DRAWINGS_KEY_PREFIX)) {
      const symbol = e.key.slice(DRAWINGS_KEY_PREFIX.length);
      drawingsCache.delete(symbol);
      reconcileDrawingAlerts([symbol]);
    }
  });
  appEvents.on(APP_EVENTS.PRICE, ({ symbol, price }) => checkAlerts(symbol, price));
  var usesCrossingCandle = (a) => isPriceAlert(a) && !a.moveInterval;
  var candleLevelIndices = /* @__PURE__ */ new WeakMap();
  function candleCandidates(symbol, low, high) {
    const list = indexedAlerts(symbol);
    let idx = candleLevelIndices.get(list);
    if (!idx) {
      const levels = [], other = [];
      for (const a of list) if (isPriceAlert(a) && !a.fired && !a.paused) {
        (a.condition === "crossing" ? levels : other).push(a);
      }
      levels.sort((a, b) => a.price - b.price);
      idx = { levels, other };
      candleLevelIndices.set(list, idx);
    }
    let lo = 0, hi = idx.levels.length;
    while (lo < hi) {
      const mid2 = Math.floor((lo + hi) / 2);
      if (idx.levels[mid2].price < low) lo = mid2 + 1;
      else hi = mid2;
    }
    const found = idx.other.slice();
    while (lo < idx.levels.length && idx.levels[lo].price <= high) found.push(idx.levels[lo++]);
    return found;
  }
  function checkCrossingCandle(symbol, k) {
    if (!alertEngineRuns() || !k || k.x !== true || !Number.isSafeInteger(k.t) || k.T !== k.t + 59999) return;
    const entries = [];
    for (const a of candleCandidates(symbol, Number(k.l), Number(k.h))) {
      if (!usesCrossingCandle(a) || a.fired || a.paused || k.t < Math.max(a.created, a.crossingSince || 0) || happenedBeforeAlertSession(k.t) || alertCandleWindowElapsed(a, k.T)) continue;
      if (a.lastTriggered >= k.t || a.trigger === "every" && k.T - (a.lastTriggered || 0) < (a.cooldownMs ?? ALERT_EVERY_COOLDOWN_MS)) continue;
      const [o, h, l, c] = [k.o, k.h, k.l, k.c].map(Number);
      if (![o, h, l, c].every(isUsablePrice) || l > Math.min(o, c) || h < Math.max(o, c)) continue;
      const spec = priceAlertSpec(a);
      const hit = [[o, o], [o, h], [o, l], [h, c], [l, c]].find(([p, q]) => triggerAllows(a, evaluatePriceTick(spec, p, q)));
      const isLevelCrossing = spec.condition === "crossing";
      if (!hit && !(isLevelCrossing && candleProvesCrossing(a.price, o, h, l, c))) continue;
      entries.push(fireAlert(a, isLevelCrossing ? a.price : hit[1], k.T));
    }
    commitAlertEntries(entries);
  }
  appEvents.on(APP_EVENTS.KLINE, ({ symbol, interval, kline }) => {
    if (interval === "1m") checkCrossingCandle(symbol, kline);
    checkSymbolIndicatorAlerts(symbol, interval, kline);
  });
  appEvents.on(APP_EVENTS.STREAM_REQUEST, ({ idle }) => {
    if (PANE || !alertIsLeader()) return [];
    return alertSymbols().filter((symbol) => !missingMarketSymbol(symbol) && (idle || window.mcInactive || symbol !== state.sym)).map((symbol) => EXCHANGE.stream.miniTicker(symbol)).concat([...new Set(activeAlerts().filter(usesCrossingCandle).map((a) => a.s))].filter((symbol) => !missingMarketSymbol(symbol)).map((symbol) => EXCHANGE.stream.kline(symbol, "1m"))).concat(indicatorAlertStreams().filter((key) => !missingMarketSymbol(key.split("|")[0])).map((key) => {
      const [symbol, interval] = key.split("|");
      return EXCHANGE.stream.kline(symbol, interval);
    }));
  });
  var PRICE_PAGE_MINUTES = 499;
  var PRICE_HISTORY_MINUTES = 7 * 24 * 60;
  var priceRecoveryGeneration = 0;
  async function recoverPriceCrossings(fetchRows = getJ) {
    const generation = ++priceRecoveryGeneration;
    if (!alertEngineRuns()) return;
    const end = Math.floor(alertNow() / 6e4) * 6e4;
    const starts = /* @__PURE__ */ new Map();
    for (const a of activeAlerts().filter(usesCrossingCandle)) {
      if (missingMarketSymbol(a.s)) continue;
      const start = Math.max(end - PRICE_HISTORY_MINUTES * 6e4, Math.ceil(Math.max(a.created, a.crossingSince || 0, ALERT_SESSION_STARTED_AT) / 6e4) * 6e4);
      if (start < end) starts.set(a.s, Math.min(start, starts.get(a.s) ?? end));
    }
    for (const [symbol, startTime] of starts) {
      if (!alertEngineRuns() || generation !== priceRecoveryGeneration) return;
      try {
        for (let from = startTime; from < end; from += PRICE_PAGE_MINUTES * 6e4) {
          if (!indexedAlerts(symbol).some((a) => !a.fired && !a.paused && usesCrossingCandle(a))) break;
          const until2 = Math.min(end, from + PRICE_PAGE_MINUTES * 6e4);
          const rows = await fetchRows(EXCHANGE.klinesUrl({ symbol, interval: "1m", startTime: from, endTime: until2 - 1, limit: PRICE_PAGE_MINUTES }));
          if (!alertEngineRuns() || generation !== priceRecoveryGeneration) return;
          if (!Array.isArray(rows)) break;
          for (const r of rows) {
            if (!Array.isArray(r) || r[0] < from || r[0] % 6e4 !== 0 || r[6] >= until2) continue;
            checkCrossingCandle(symbol, { t: r[0], T: r[6], o: r[1], h: r[2], l: r[3], c: r[4], x: true });
          }
        }
      } catch (err) {
        log.warn("price-alert-recovery", err);
      }
    }
  }
  appEvents.on(APP_EVENTS.STREAM_OPEN, ({ reconnected }) => {
    if (PANE) return;
    void recoverPriceCrossings();
    if (reconnected) resetIndicatorAlertData();
    else activeAlerts().filter((a) => a.kind === "indicator").forEach((a) => primeIndicatorAlert(a.s, a.interval));
  });
  startAlertLeaderElection();

  // src/alerts/alert-actions.js
  function removeAlerts(ids) {
    const doomed = new Set(ids);
    return runAlertTransaction(() => {
      const before = state.alerts.length;
      state.alerts = state.alerts.filter((a) => !doomed.has(a.id));
      return { ok: true, removed: before - state.alerts.length, noop: state.alerts.length === before };
    });
  }
  var removeAlert = (id) => removeAlerts([id]);
  function restoreAlertSnapshots(snapshots) {
    const list = (Array.isArray(snapshots) ? snapshots : [snapshots]).map((s) => sanitizeAlert(s).alert).filter(Boolean);
    const result = runAlertTransaction(() => {
      const seen = new Set(state.alerts.map((a) => a.id));
      const valid = list.filter((a) => {
        if (seen.has(a.id)) return false;
        seen.add(a.id);
        return true;
      });
      if (!valid.length) return { ok: false, error: "These alerts can no longer be restored." };
      for (const a of valid) state.alerts.push(a);
      return { ok: true, restored: valid.length };
    });
    if (result.ok) {
      sweepElapsedAlertWindows();
      activeAlerts().filter(isIndicatorAlert).forEach((a) => primeIndicatorAlert(a.s, a.interval));
    }
    return result;
  }
  function resetTickBaseline(a) {
    if (a.moveInterval) resetRollingMove(a);
    if (isPriceAlert(a)) a.crossingSince = alertNow();
    delete a.lastPrice;
    delete a.lastTime;
    const last = livePrice(a.s);
    if (isUsablePrice(last)) {
      a.lastPrice = last;
      if (a.moveInterval) evaluateRollingMove(a, last, alertNow());
    }
    if (isDrawingAlert(a)) a.lastTime = alertNow() / MS_PER_SECOND;
  }
  function setAlertPaused(id, paused) {
    return runAlertTransaction(() => {
      const a = state.alerts.find((x) => x.id === id && !x.fired);
      if (!a) return { ok: false, error: "Alert is not active." };
      if (!!a.paused === paused) return { ok: true, noop: true };
      if (!paused && alertCandleWindowElapsed(a, alertNow())) {
        appendAlertLogEntries([stopAlert(a, "expired", alertNow()).event]);
        return { ok: true, expired: true };
      }
      if (paused) a.paused = true;
      else {
        delete a.paused;
        resetTickBaseline(a);
      }
      return { ok: true };
    });
  }
  var pauseAlert = (id) => setAlertPaused(id, true);
  var resumeAlert = (id) => setAlertPaused(id, false);
  function setAllAlertsPaused(paused, watchlistId) {
    return runAlertTransaction(() => {
      const now = alertNow();
      const targets = pendingAlerts().filter((a) => (!watchlistId || a.watchlistId === watchlistId) && !!a.paused !== paused);
      for (const a of targets) {
        if (paused) a.paused = true;
        else if (alertCandleWindowElapsed(a, now)) appendAlertLogEntries([stopAlert(a, "expired", now).event]);
        else {
          delete a.paused;
          resetTickBaseline(a);
        }
      }
      return { ok: true, changed: targets.length, expired: targets.filter((a) => a.endReason === "expired").length, noop: !targets.length };
    });
  }
  var setWatchlistPaused = (id, paused) => setAllAlertsPaused(paused, id);
  var pauseAllAlerts = () => setAllAlertsPaused(true);
  var resumeAllAlerts = () => setAllAlertsPaused(false);
  function resetAlertRuntime(a, keepPaused = false) {
    a.fired = 0;
    delete a.endReason;
    delete a.hit;
    delete a.lastTriggered;
    if (!keepPaused) delete a.paused;
    if (isIndicatorAlert(a)) {
      a.lastBar = 0;
      return;
    }
    delete a.lastBar;
    resetTickBaseline(a);
    if (isMovingCondition(a.condition)) {
      const last = livePrice(a.s);
      if (isUsablePrice(last)) {
        a.base = last;
        a.price = last;
      }
      if (a.candles !== void 0) a.windowStartBar = alertCandleWindowStart(a.candleInterval, alertNow());
    }
  }
  function updateAlert(id, patch2) {
    return runAlertTransaction(() => applyAlertEdit(id, patch2));
  }
  function applyAlertEdit(id, patch2) {
    const a = state.alerts.find((x) => x.id === id && !x.fired);
    if (!a) return { ok: false, error: "Alert is no longer editable." };
    const allowed = isIndicatorAlert(a) ? INDICATOR_ALERT_TRIGGERS : ALERT_TRIGGERS;
    const merged = { ...a, ...patch2 };
    const invalid = triggerError(merged, allowed);
    if (invalid) return { ok: false, error: invalid };
    const common = commonAlertFields(merged, a.message);
    let kindFields = {};
    const priceChanged = isPriceAlert(a) && ((merged.condition || LEGACY_LEVEL_CONDITION) !== (a.condition || LEGACY_LEVEL_CONDITION) || !isMovingCondition(merged.condition) && merged.price !== a.price || merged.amount !== a.amount || (merged.candles ?? null) !== (a.candles ?? null) || merged.condition?.endsWith("_pct") && patch2.interval !== void 0 && patch2.interval !== a.moveInterval || merged.candles && patch2.interval !== void 0 && patch2.interval !== a.candleInterval);
    let reset = priceChanged || merged.trigger !== a.trigger || isDrawingAlert(a) && merged.condition !== a.condition;
    if (priceChanged) {
      const last = livePrice(a.s);
      if (!isUsablePrice(last)) return { ok: false, error: "No live price for this symbol yet." };
      const options = { ...merged, interval: patch2.interval !== void 0 ? patch2.interval : a.moveInterval || a.candleInterval };
      if (!("candles" in patch2) && options.condition !== "moving_up_pct") delete options.candles;
      const built = buildPriceAlertFields(a.s, merged.price, options, last, a.id);
      if (!built.ok) return built;
      kindFields = built.fields;
      for (const field of ["base", "amount", "moveInterval", "candles", "candleInterval", "windowStartBar"]) delete a[field];
    } else if (isDrawingAlert(a)) {
      if (!isValidDrawingCondition(a.drawingType, merged.condition)) return { ok: false, error: "Unsupported alert condition for this drawing." };
      kindFields = { condition: merged.condition };
    }
    if (isIndicatorAlert(a) && patch2.params !== void 0) {
      const def = indicatorConditionDef(a.indicator, a.signal);
      const resolved = def ? resolveIndicatorAlertParams(def.params, patch2.params) : { ok: true, params: {} };
      if (!resolved.ok) return resolved;
      if (pendingAlerts().some((x) => x.id !== a.id && sameIndicatorConfig(x, a.s, a.indicator, a.signal, a.interval, a.settings, resolved.params))) return { ok: false, error: "This alert already exists." };
      reset ||= Object.keys({ ...a.params, ...resolved.params }).some((key) => a.params?.[key] !== resolved.params[key]);
      a.params = resolved.params;
    }
    if (!common.title) delete a.title;
    if (!common.sound) delete a.sound;
    Object.assign(a, kindFields, common);
    if (reset) resetAlertRuntime(a, true);
    return { ok: true };
  }
  function editAlert(id, price) {
    if (!isUsablePrice(price)) return { ok: false, error: "Enter a price above 0." };
    return runAlertTransaction(() => {
      const a = state.alerts.find((x) => x.id === id && !x.fired && isPriceAlert(x));
      if (!a) return { ok: false, error: "Alert is no longer editable." };
      if (a.condition !== void 0) return applyAlertEdit(id, { price });
      const last = livePrice(a.s);
      if (!isUsablePrice(last)) return { ok: false, error: "No live price for this symbol yet." };
      if (price === last) return { ok: false, error: "That is the current price." };
      if (pendingAlerts().some((x) => x.id !== id && isPriceAlert(x) && x.s === a.s && x.price === price)) return { ok: false, error: "This alert already exists." };
      a.price = price;
      a.dir = price > last ? "up" : "down";
      return { ok: true };
    });
  }
  function updateAlertLevel(id, field, price) {
    const a = state.alerts.find((x) => x.id === id && !x.fired && isPriceAlert(x));
    if (!a || field !== "price") return { ok: false, error: "Alert is no longer editable." };
    return updateAlert(id, { [field]: price });
  }
  var updateAlertPrice = (id, price, field = "price") => field === "price" ? editAlert(id, price) : updateAlertLevel(id, field, price);
  var RUNTIME_ALERT_FIELDS = ["crossingSince", "fired", "endReason", "paused", "hit", "lastTriggered", "triggerCount", "lastPrice", "lastTime", "lastBar", "windowStartBar"];
  var withoutRuntimeState = (a) => {
    const copy = cloneJson(a);
    for (const field of RUNTIME_ALERT_FIELDS) delete copy[field];
    return copy;
  };
  function restartAlert(id) {
    const result = runAlertTransaction(() => {
      const a2 = state.alerts.find((x) => x.id === id && x.fired);
      if (!a2) return { ok: false, error: "Alert is not stopped." };
      if (isDrawingAlert(a2)) {
        const ids = storedDrawingIds(a2.s);
        if (ids && !ids.has(a2.drawingId)) return { ok: false, error: "The drawing of this alert no longer exists." };
      }
      resetAlertRuntime(a2);
      return { ok: true };
    });
    const a = result.ok && state.alerts.find((x) => x.id === id);
    if (a && isIndicatorAlert(a)) primeIndicatorAlert(a.s, a.interval);
    return result;
  }
  function removeAlertLogEntry(id) {
    return runAlertTransaction(() => {
      const before = state.alertLog.length;
      state.alertLog = state.alertLog.filter((e) => e.id !== id);
      return { ok: true, noop: state.alertLog.length === before };
    });
  }
  function clearAlertLog() {
    if (!state.alertLog.length) return { ok: true };
    return runAlertTransaction(() => {
      state.alertLog = [];
      return { ok: true };
    });
  }
  var exportAlertsJson = () => JSON.stringify({ version: ALERT_EXPORT_VERSION, alerts: pendingAlerts().map(withoutRuntimeState) }, null, 2);
  function importAlertsJson(text2) {
    if (typeof text2 !== "string" || text2.length > MAX_ALERT_IMPORT_CHARS) return { ok: false, error: "File too large." };
    let parsed;
    try {
      parsed = JSON.parse(text2);
    } catch (err) {
      return { ok: false, error: "This file is not valid JSON." };
    }
    const list = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.alerts) ? parsed.alerts : null;
    if (!Array.isArray(parsed) && parsed?.version !== ALERT_EXPORT_VERSION) return { ok: false, error: "Unsupported alert export version." };
    if (list && list.length > 1e4) return { ok: false, error: "Too many import records." };
    if (!list) return { ok: false, error: "This file does not contain alerts." };
    const result = runAlertTransaction(() => {
      let added = 0;
      for (const item of list) {
        const candidate = isPlainObject(item) ? sanitizeAlert({ ...withoutRuntimeState(item), id: newAlertId(), created: Date.now(), fired: 0 }).alert : null;
        if (!candidate || !importableAlert(candidate)) continue;
        resetAlertRuntime(candidate);
        state.alerts.push(candidate);
        added += 1;
      }
      return { ok: true, added, skipped: list.length - added };
    });
    if (result.ok) activeAlerts().filter(isIndicatorAlert).forEach((a) => primeIndicatorAlert(a.s, a.interval));
    return result;
  }
  function importableAlert(candidate) {
    if (isIndicatorAlert(candidate)) {
      const module = indicatorRegistry()?.get(candidate.indicator);
      if (!module || Object.keys(candidate.settings || {}).some((k) => !Object.hasOwn(module.defaults || {}, k) || typeof candidate.settings[k] !== typeof module.defaults[k])) return false;
      if (indicatorConfigError(candidate.indicator, candidate.signal, candidate.params)) return false;
      return !pendingAlerts().some((a) => sameIndicatorConfig(a, candidate.s, candidate.indicator, candidate.signal, candidate.interval, candidate.settings, candidate.params));
    }
    if (isDrawingAlert(candidate)) return !pendingAlerts().some((a) => isDrawingAlert(a) && a.s === candidate.s && a.drawingId === candidate.drawingId && a.condition === candidate.condition);
    const same = (x) => isPriceAlert(x) && x.s === candidate.s && (x.condition || LEGACY_LEVEL_CONDITION) === (candidate.condition || LEGACY_LEVEL_CONDITION);
    if (isMovingCondition(candidate.condition)) return !pendingAlerts().some((x) => same(x) && x.amount === candidate.amount && x.candles === candidate.candles && x.moveInterval === candidate.moveInterval && x.candleInterval === candidate.candleInterval);
    return !pendingAlerts().some((x) => same(x) && x.price === candidate.price);
  }

  // src/alerts/alert-common.js
  var alertEl = (tag, cls, text2) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text2 != null) e.textContent = text2;
    return e;
  };
  var alertTimeText = (ms) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
  var alertSummaryText = (a) => alertConditionSummary(a, alertPriceText);
  var alertOpenSymbol = (symbol) => {
    if (symbol !== state.sym && state.map[symbol]) appEvents.emit(APP_EVENTS.SYMBOL_OPEN, { symbol });
  };
  var ALERT_ICON_PATHS = {
    plus: "M12 5v14M5 12h14",
    search: "M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14ZM16 16l5 5",
    sort: "M4 7h16M4 12h12M4 17h8",
    filter: "M4 5h16l-6 7v6l-4 2v-8z",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    close: "M6 6l12 12M18 6 6 18"
  };
  function alertIcon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    for (const [attr, value] of Object.entries({ d: ALERT_ICON_PATHS[name] || "", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round" })) path.setAttribute(attr, value);
    svg.append(path);
    return svg;
  }
  function alertToolButton(label2, icon2, action, active = false) {
    const button = alertEl("button", "al-icon-btn" + (active ? " active" : ""));
    button.type = "button";
    button.title = label2;
    button.setAttribute("aria-label", label2);
    button.append(alertIcon(icon2));
    button.onclick = action;
    return button;
  }
  function alertTextButton(className, label2, action) {
    const button = alertEl("button", className, label2);
    button.type = "button";
    button.onclick = action;
    return button;
  }

  // src/ui/confirm-dialog.js
  function askConfirm(message, onYes, opts = {}) {
    const anchor = opts.anchor || document.activeElement;
    const old = document.querySelector(".cf-back");
    if (old) old.remove();
    const back = document.createElement("div");
    back.className = "cf-back";
    const box = document.createElement("div");
    box.className = "cf-box";
    box.setAttribute("role", "alertdialog");
    box.setAttribute("aria-modal", "true");
    box.tabIndex = -1;
    const title = document.createElement("div");
    title.className = "cf-title";
    title.textContent = opts.title || "Confirm";
    const text2 = document.createElement("div");
    text2.className = "cf-text";
    text2.textContent = message;
    const row = document.createElement("div");
    row.className = "cf-row";
    const no = document.createElement("button");
    no.type = "button";
    no.className = "cf-btn";
    no.textContent = "Cancel";
    const yes = document.createElement("button");
    yes.type = "button";
    yes.className = "cf-btn cf-danger";
    yes.textContent = opts.okLabel || "Delete";
    const close = () => {
      document.removeEventListener("keydown", key, true);
      back.remove();
    };
    const key = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    no.onclick = close;
    yes.onclick = () => {
      close();
      onYes();
    };
    back.onmousedown = (e) => {
      if (e.target === back) close();
    };
    document.addEventListener("keydown", key, true);
    row.append(no, yes);
    box.append(title, text2, row);
    back.append(box);
    document.body.append(back);
    if (anchor && anchor.getBoundingClientRect && window.innerWidth > 743) {
      const r = anchor.getBoundingClientRect();
      if (r.width || r.height) {
        back.classList.add("cf-pop");
        box.classList.add("cf-pop-box");
        const w2 = box.offsetWidth, h = box.offsetHeight;
        box.style.left = Math.max(8, Math.min(window.innerWidth - w2 - 8, r.right - w2)) + "px";
        const below = r.bottom + 6 + h < window.innerHeight;
        box.style.top = (below ? r.bottom + 6 : Math.max(8, r.top - h - 6)) + "px";
      }
    }
    yes.focus();
  }

  // src/alerts/alert-panel-state.js
  var ALERT_GROUP_KEY = KEYS.alertGroupBySymbol;
  var undoAlertTimer = 0;
  var ALERT_SORTS = [
    ["symbol-asc", "\u2191\u2261", "Symbol (A to Z)"],
    ["symbol-desc", "\u2193\u2261", "Symbol (Z to A)"],
    ["name-asc", "\u2191\u2261", "Name (A to Z)"],
    ["name-desc", "\u2193\u2261", "Name (Z to A)"],
    ["message-asc", "\u2191\u2261", "Condition (A to Z)"],
    ["message-desc", "\u2193\u2261", "Condition (Z to A)"],
    ["created-asc", "\u2191\u2261", "Date created (oldest first)"],
    ["created-desc", "\u2193\u2261", "Date created (newest first)"],
    ["triggered-asc", "\u2191\u2261", "Time triggering (oldest first)"],
    ["triggered-desc", "\u2193\u2261", "Time triggering (newest first)"]
  ];
  var ALERT_STATUS_FILTERS = [["all", "All alerts"], ["active", "Active"], ["paused", "Paused"]];
  var alertSortText = (a) => alertSummaryText(a).toLowerCase();
  var alertDisplayName = (a) => alertDisplayTitle(a, alertPriceText);
  function sortAlertRows(rows) {
    const [key, dir] = state.alertSort.split("-"), sign = dir === "asc" ? 1 : -1;
    return rows.sort((a, b) => {
      if (key === "symbol") return sign * a.s.localeCompare(b.s);
      if (key === "name") return sign * alertDisplayName(a).localeCompare(alertDisplayName(b));
      if (key === "message") return sign * alertSortText(a).localeCompare(alertSortText(b));
      if (key === "triggered") return sign * ((a.lastTriggered || 0) - (b.lastTriggered || 0));
      return sign * (a.created - b.created);
    });
  }
  var alertStatusText = (a) => a.paused ? "paused" : "active";
  function alertMatchesSearch(a) {
    const q = state.alertSearch.trim().toLowerCase();
    return !q || [a.s, a.title || "", alertSummaryText(a), a.message || "", alertStatusText(a)].some((value) => String(value).toLowerCase().includes(q));
  }
  var alertMatchesStatus = (a) => state.alertStatusFilter === "all" || alertStatusText(a) === state.alertStatusFilter;
  var logEntryMatchesSearch = (e) => {
    const q = state.alertSearch.trim().toLowerCase();
    return !q || [e.s, e.text, e.title].some((value) => String(value).toLowerCase().includes(q));
  };
  function downloadAlertsFile() {
    const blob = new Blob([exportAlertsJson()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement("a"), { href: url, download: `tview-alerts-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}.json` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  function pickAlertsFile() {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: "application/json,.json" });
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      const result = importAlertsJson(await file.text());
      showAlertToast(result.ok ? `Imported ${result.added} alert${result.added === 1 ? "" : "s"}${result.skipped ? `, skipped ${result.skipped}` : ""}` : result.error);
    };
    input.click();
  }
  var reportAlertResult = (result) => {
    if (!result.ok) showAlertToast(result.error);
    else if (result.expired) showAlertToast(`${Number(result.expired)} alert(s) expired because their candle window ended.`);
  };
  function showAlertUndo(snapshots, label2 = "Alert deleted") {
    clearTimeout(undoAlertTimer);
    document.querySelector(".al-undo-toast")?.remove();
    const toast = alertEl("div", "al-toast al-undo-toast");
    const body = alertEl("div", "al-toast-body", label2);
    const undo = alertTextButton("al-undo-action", "Undo", () => {
      const result = restoreAlertSnapshots(snapshots);
      if (!result.ok) showAlertToast(result.error);
      toast.remove();
    });
    const close = alertTextButton("al-toast-x", "\xD7", () => toast.remove());
    close.setAttribute("aria-label", "Dismiss");
    toast.append(body, undo, close);
    alertToasts.append(toast);
    undoAlertTimer = setTimeout(() => toast.remove(), 1e4);
  }
  function deleteWatchlistWithUndo(id) {
    const members = pendingAlerts().filter((a) => a.watchlistId === id).map(cloneJson);
    if (!members.length) return;
    const result = removeAlerts(members.map((a) => a.id));
    if (!result.ok) return reportAlertResult(result);
    showAlertUndo(members, "Watchlist alert deleted");
  }
  function deleteAlertWithUndo(id) {
    const snapshot = state.alerts.find((a) => a.id === id);
    if (!snapshot) return;
    const copy = JSON.parse(JSON.stringify(snapshot));
    const removed = removeAlert(id);
    if (!removed.ok) {
      showAlertToast(removed.error);
      return;
    }
    showAlertUndo([copy]);
  }
  function clearActiveAlertsWithUndo() {
    const snapshots = pendingAlerts().map((a) => JSON.parse(JSON.stringify(a)));
    if (!snapshots.length) return;
    askConfirm(`Remove all ${snapshots.length} active alerts? You can undo this for a few seconds.`, () => {
      const result = removeAlerts(snapshots.map((a) => a.id));
      if (!result.ok) return reportAlertResult(result);
      if (!result.removed) return;
      showAlertUndo(snapshots, `${snapshots.length} alerts removed`);
    }, { title: "Remove all alerts", okLabel: "Remove all" });
  }

  // src/alerts/alert-sound.js
  var ALERT_SOUND_VOLUME = 0.1;
  var ALERT_SOUND_ATTACK_SEC = 0.01;
  var ALERT_SOUND_SILENCE = 1e-4;
  var ALERT_SOUND_TAIL_SEC = 0.02;
  var ALERT_SOUND_LABELS = { chime: "Chime", beep: "Double beep", bell: "Bell", alarm: "Alarm", pulse: "Pulse" };
  var DEFAULT_ALERT_SOUND = "chime";
  var ALERT_SOUND_PRESETS = {
    chime: [{ freq: 880, at: 0, dur: 0.25 }, { freq: 1318, at: 0.14, dur: 0.45 }],
    beep: [{ freq: 1046, at: 0, dur: 0.16 }, { freq: 1046, at: 0.25, dur: 0.16 }],
    bell: [{ freq: 660, at: 0, dur: 0.9, type: "triangle" }, { freq: 1320, at: 0, dur: 0.5, gain: 0.5 }],
    alarm: [0, 0.22, 0.44, 0.66].map((at, i) => ({ freq: i % 2 ? 988 : 740, at, dur: 0.18, type: "square", gain: 0.5 })),
    pulse: [0, 0.18, 0.36].map((at) => ({ freq: 520, at, dur: 0.12 }))
  };
  var alertAudio = null;
  function unlockAlertAudio() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!alertAudio) alertAudio = new Ctx();
      if (alertAudio.state === "suspended") alertAudio.resume().catch((err) => log.warn("alert-audio", err));
    } catch (err) {
      log.warn("alert-audio", err);
    }
  }
  for (const type of ["pointerdown", "keydown"]) addEventListener(type, unlockAlertAudio, { passive: true });
  function playAlertTone(tone, origin) {
    const start = origin + tone.at, level = ALERT_SOUND_VOLUME * (tone.gain || 1);
    const osc = alertAudio.createOscillator(), gain = alertAudio.createGain();
    osc.type = tone.type || "sine";
    osc.frequency.value = tone.freq;
    gain.gain.setValueAtTime(ALERT_SOUND_SILENCE, start);
    gain.gain.exponentialRampToValueAtTime(level, start + ALERT_SOUND_ATTACK_SEC);
    gain.gain.exponentialRampToValueAtTime(ALERT_SOUND_SILENCE, start + tone.dur);
    osc.connect(gain).connect(alertAudio.destination);
    osc.start(start);
    osc.stop(start + tone.dur + ALERT_SOUND_TAIL_SEC);
  }
  function playAlertSound(soundId) {
    try {
      if (!alertAudio || alertAudio.state !== "running") return;
      const preset = ALERT_SOUND_PRESETS[soundId] || ALERT_SOUND_PRESETS[DEFAULT_ALERT_SOUND];
      for (const tone of preset) playAlertTone(tone, alertAudio.currentTime);
    } catch (err) {
      log.warn("alert-sound", err);
    }
  }

  // src/alerts/dialog-controls.js
  var alertChoice = (select, value, label2) => select.append(new Option(label2, value));
  var alertTriggerOptions = (select, kind, selected) => {
    const labels = kind === "indicator" ? INDICATOR_TRIGGER_LABELS : ALERT_TRIGGER_LABELS;
    select.replaceChildren();
    for (const id of kind === "indicator" ? INDICATOR_ALERT_TRIGGERS : ALERT_TRIGGERS) alertChoice(select, id, labels[id]);
    select.value = Object.keys(labels).includes(selected) ? selected : "once";
  };
  var alertDialogRow = (label2, control, extraClass = "") => {
    const row = alertEl("div", "al-create-field" + (extraClass ? " " + extraClass : ""));
    row.append(alertEl("label", "", label2), control);
    return row;
  };
  var alertTextInput = (placeholder, extra = {}) => {
    const input = document.createElement("input");
    input.type = "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = placeholder;
    Object.assign(input, extra);
    return input;
  };
  function buildAlertDialogControls(editing2) {
    const priceInput = alertTextInput("Price", { inputMode: "decimal" });
    const controls = {
      symbol: alertTextInput("e.g. ETHUSDT", { maxLength: 30 }),
      scope: document.createElement("select"),
      type: document.createElement("select"),
      priceCondition: document.createElement("select"),
      price: priceInput,
      amount: alertTextInput("e.g. 2", { inputMode: "decimal" }),
      drawing: document.createElement("select"),
      drawingCondition: document.createElement("select"),
      indicator: document.createElement("select"),
      indicatorCondition: document.createElement("select"),
      indicatorParams: alertEl("div", "al-indicator-params"),
      interval: document.createElement("select"),
      closeOnly: Object.assign(document.createElement("input"), { type: "checkbox" }),
      trigger: document.createElement("select"),
      title: alertTextInput("Optional name", { maxLength: MAX_ALERT_TITLE_LENGTH }),
      message: Object.assign(document.createElement("textarea"), { maxLength: MAX_ALERT_MESSAGE_LENGTH, rows: 3 }),
      sound: document.createElement("select"),
      channels: {}
    };
    controls.scope.setAttribute("aria-label", "Apply alert to");
    alertChoice(controls.scope, "symbol", "Symbol");
    alertChoice(controls.scope, "watchlist", "Watchlist");
    controls.type.disabled = editing2;
    controls.symbol.disabled = editing2;
    for (const [value, label2] of [["", "Choose alert type"], ["price", "Price"], ["drawing", "Drawing"], ["indicator", "Indicator"]]) alertChoice(controls.type, value, label2);
    for (const condition of PRICE_ALERT_CONDITIONS) alertChoice(controls.priceCondition, condition.id, condition.label);
    for (const [intervalId, label2] of [["same", `Same as chart (${state.tf})`], ...Object.values(TFS).map((x) => [x, x])]) alertChoice(controls.interval, intervalId, label2);
    for (const id of ALERT_SOUND_IDS) alertChoice(controls.sound, id, ALERT_SOUND_LABELS[id]);
    return controls;
  }
  function fillAlertDrawingChoices(controls, symbol, preferredId) {
    const drawings = alertableDrawings(symbol);
    controls.drawing.replaceChildren();
    alertChoice(controls.drawing, "", drawings.length ? "Choose a drawing" : `No supported drawings on ${symbol}`);
    drawings.forEach((drawing, index) => alertChoice(controls.drawing, drawing.id, `${DRAWING_TYPE_LABELS[drawing.type]} #${index + 1}`));
    controls.drawing.value = drawings.some((d2) => d2.id === preferredId) ? preferredId : "";
    return drawings;
  }
  function fillAlertConditionChoices(select, conditions, selected) {
    select.replaceChildren();
    if (!conditions.length) alertChoice(select, "", "Choose first");
    for (const condition of conditions) alertChoice(select, condition.id, condition.label);
    if (conditions.some((c) => c.id === selected)) select.value = selected;
  }
  function alertIndicatorChoices() {
    return features.indicators && typeof features.indicators.alertIndicators === "function" ? features.indicators.alertIndicators() : [];
  }
  function fillAlertIndicatorChoices(controls, indicators, preferredId) {
    controls.indicator.replaceChildren();
    alertChoice(controls.indicator, "", indicators.length ? "Choose indicator" : "Add an indicator with alert conditions to the chart");
    for (const item of indicators) {
      const suffix = Object.entries(item.settings || {}).filter(([k]) => ["amp", "dev", "len", "ob", "mid", "os", "adx"].includes(k)).map(([k, v]) => `${k.toUpperCase()} ${v}`).join(", ");
      alertChoice(controls.indicator, String(item.id), `${item.name}${suffix ? " \xB7 " + suffix : ""}`);
    }
    controls.indicator.value = indicators.some((i) => String(i.id) === String(preferredId)) ? String(preferredId) : "";
  }

  // src/alerts/alert-dialog.js
  var ALERT_DIALOG_ID = "alertCreateDialog";
  var ALERT_DIALOG_TABS = [["settings", "Settings"], ["message", "Message"], ["notifications", "Notifications"]];
  var ALERT_CHANNEL_CHOICES = [
    ["popup", "Show popup", "Show a chart card for 10 seconds"],
    ["toast", "Show toast", "A small message at the bottom of the chart"],
    ["sound", "Play sound", ""],
    ["browser", "Browser notification", "A system notification, even when the tab is in the background"]
  ];
  var ALERT_PLACEHOLDER_HINTS = {
    ticker: "Symbol",
    exchange: "Exchange",
    condition: "What the alert waits for",
    close: "Price that triggered it",
    price: "Alert price",
    interval: "Interval",
    time: "Trigger time (UTC)",
    timenow: "Current time (UTC)",
    name: "Alert name"
  };
  var alertDialogIndicatorId = null;
  var alertDialogConditionId = null;
  function openAlertDialog({ alert = null, drawing = null } = {}) {
    const indicatorId = alertDialogIndicatorId, preferredCondition = alertDialogConditionId;
    alertDialogIndicatorId = null;
    alertDialogConditionId = null;
    closeAlertDialog();
    const opener = document.activeElement;
    const editing2 = !!alert;
    const controls = buildAlertDialogControls(editing2);
    const indicators = alertIndicatorChoices();
    const state2 = { tab: "settings", messageEdited: editing2 };
    const overlay = alertEl("div", "al-create-backdrop");
    overlay.restoreFocus = () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
    overlay.id = ALERT_DIALOG_ID;
    const dialog = alertEl("section", "al-create-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", editing2 ? "Edit alert" : "Create alert");
    const coin = alertEl("span", "al-create-coin", alert ? alert.s : state.sym);
    const head = alertEl("header", "al-create-head");
    head.append(alertEl("strong", "", editing2 ? "Edit alert on" : "Create alert on"), coin, alertToolButton("Close", "close", closeAlertDialog));
    const tabs = alertEl("nav", "al-dialog-tabs");
    tabs.setAttribute("role", "tablist");
    const panes = {};
    for (const [id, label2] of ALERT_DIALOG_TABS) {
      const tab = alertEl("button", "al-dialog-tab", label2);
      tab.type = "button";
      tab.dataset.tab = id;
      tab.setAttribute("role", "tab");
      tab.onclick = () => {
        state2.tab = id;
        showTab();
      };
      tabs.append(tab);
      panes[id] = alertEl("div", "al-create-body");
      panes[id].dataset.pane = id;
    }
    const error = alertEl("div", "al-create-error");
    error.setAttribute("role", "alert");
    const footer = alertEl("footer", "al-create-footer");
    const submit = alertTextButton("al-create-submit", editing2 ? "Save" : "Create", () => submitAlertDialog());
    footer.append(alertTextButton("al-create-cancel", "Cancel", closeAlertDialog), submit);
    const rows = {
      scope: alertDialogRow("Apply alert to", controls.scope),
      symbol: alertDialogRow("Symbol", controls.symbol),
      type: alertDialogRow("Alert type", controls.type),
      priceCondition: alertDialogRow("Condition", controls.priceCondition),
      price: alertDialogRow("Price", controls.price),
      amount: alertDialogRow("Percent", controls.amount),
      drawing: alertDialogRow("Drawing", controls.drawing),
      drawingCondition: alertDialogRow("Condition", controls.drawingCondition),
      indicator: alertDialogRow("Indicator", controls.indicator),
      indicatorCondition: alertDialogRow("Condition", controls.indicatorCondition),
      indicatorParams: alertDialogRow("Alert options", controls.indicatorParams),
      closeOnly: alertDialogRow("Only on candle close", controls.closeOnly),
      interval: alertDialogRow("Interval", controls.interval),
      trigger: alertDialogRow("Trigger", controls.trigger),
      title: alertDialogRow("Alert name", controls.title)
    };
    const typePicker = alertEl("div", "al-type-picker");
    const typeChoices = [["price", "\u25C8", "Price"], ["indicator", "\u2301", "Indicator"], ["drawing", "\uFF0F", "Drawing"]];
    for (const [value, glyph, label2] of typeChoices) {
      const choice = alertTextButton("al-type-choice", "", () => {
        controls.type.value = value;
        refresh2();
      });
      choice.dataset.kind = value;
      choice.append(alertEl("span", "al-type-glyph", glyph), alertEl("span", "al-type-copy"));
      choice.querySelector(".al-type-copy").append(alertEl("b", "", label2));
      typePicker.append(choice);
    }
    const liveSummary = alertEl("div", "al-live-summary");
    liveSummary.append(alertEl("span", "al-live-summary-label", "Alert summary"), alertEl("strong", "al-live-summary-text", "Choose an alert type to get started."));
    rows.type.hidden = true;
    typePicker.hidden = editing2;
    panes.settings.append(typePicker, ...Object.values(rows), liveSummary);
    const preview = alertEl("div", "al-message-preview");
    const chips = alertEl("div", "al-placeholder-chips");
    for (const key of ALERT_MESSAGE_PLACEHOLDERS) {
      const chip = alertTextButton("al-chip", `{{${key}}}`, () => insertPlaceholder(key));
      chip.title = ALERT_PLACEHOLDER_HINTS[key] || key;
      chips.append(chip);
    }
    panes.message.append(controls.message, chips, alertEl("div", "al-preview-label", "Preview"), preview);
    for (const [channel, label2, hint] of ALERT_CHANNEL_CHOICES) {
      const input = Object.assign(document.createElement("input"), { type: "checkbox", value: channel });
      controls.channels[channel] = input;
      const row = alertEl("label", "al-channel-row");
      const text2 = alertEl("span", "al-channel-text");
      text2.append(alertEl("span", "al-channel-name", label2));
      if (hint) text2.append(alertEl("span", "al-channel-hint", hint));
      row.append(input, text2);
      if (channel === "sound") {
        const soundTools = alertEl("span", "al-sound-tools");
        soundTools.append(controls.sound, alertTextButton("al-sound-preview", "Preview", () => {
          unlockAlertAudio();
          playAlertSound(controls.sound.value);
        }));
        row.append(soundTools);
      }
      panes.notifications.append(row);
    }
    const browserNote = alertEl("div", "al-create-hint");
    panes.notifications.append(browserNote);
    const symbolValue = () => normalizeAlertSymbol(controls.symbol.value) || (alert ? alert.s : state.sym);
    const selectedDrawing = () => alertableDrawings(symbolValue()).find((d2) => d2.id === controls.drawing.value) || null;
    const selectedIndicator = () => indicators.find((item) => String(item.id) === controls.indicator.value) || null;
    const kind = () => controls.type.value;
    const canBulk = () => !editing2 && (kind() === "indicator" || priceInputs()?.inputs === "percent");
    const bulk = () => canBulk() && controls.scope.value === "watchlist";
    const priceInputs = () => kind() === "price" && priceConditionDef(controls.priceCondition.value) || null;
    function showTab() {
      for (const button of tabs.children) {
        const on = button.dataset.tab === state2.tab;
        button.classList.toggle("on", on);
        button.setAttribute("aria-selected", String(on));
      }
      for (const [id, pane] of Object.entries(panes)) pane.hidden = id !== state2.tab;
      if (state2.tab === "message") renderPreview();
    }
    function draftAlert() {
      const level = (value) => {
        const n = parseAlertPrice(value);
        return Number.isFinite(n) ? n : livePrice(symbolValue()) || 0;
      };
      const base = { s: symbolValue(), title: controls.title.value.trim(), hit: livePrice(symbolValue()), interval: controls.interval.value === "same" ? state.tf : controls.interval.value };
      if (priceInputs()?.inputs === "percent") base.moveInterval = base.interval;
      if (kind() === "drawing") {
        const d2 = selectedDrawing();
        return { ...base, kind: "drawing", drawingType: d2 ? d2.type : "hline", condition: controls.drawingCondition.value };
      }
      if (kind() === "indicator") {
        const item = selectedIndicator(), shown = Object.entries(paramInputs).map(([key, input]) => `${key} ${input.value}`).join(", ");
        return { ...base, kind: "indicator", name: (item ? `${item.name} \xB7 ${controls.indicatorCondition.selectedOptions[0]?.textContent || ""}` : "Indicator") + (shown ? ` (${shown})` : "") };
      }
      const condition = controls.priceCondition.value;
      return { ...base, kind: "price", condition, price: level(controls.price.value), amount: level(controls.amount.value), base: livePrice(symbolValue()), dir: "up" };
    }
    function renderLiveSummary() {
      const active = kind();
      typePicker.querySelectorAll("[data-kind]").forEach((button) => button.classList.toggle("selected", button.dataset.kind === active));
      liveSummary.hidden = !active;
      if (!active) return;
      const draft = draftAlert();
      liveSummary.querySelector(".al-live-summary-text").textContent = `${bulk() ? `Watchlist (${state.all.length})` : draft.s} \xB7 ${alertConditionSummary(draft, alertPriceText)}`;
    }
    function defaultMessage() {
      if (kind() === "indicator") {
        const draft = draftAlert();
        return defaultAlertMessage(draft);
      }
      return "{{ticker}} {{condition}}";
    }
    function renderPreview() {
      preview.textContent = alertNotificationText({ ...draftAlert(), message: controls.message.value || defaultMessage() }, alertPriceText, Date.now()) || "\u2014";
    }
    function insertPlaceholder(key) {
      const field = controls.message, token = `{{${key}}}`, from = field.selectionStart ?? field.value.length, to = field.selectionEnd ?? from;
      field.value = (field.value.slice(0, from) + token + field.value.slice(to)).slice(0, MAX_ALERT_MESSAGE_LENGTH);
      field.focus();
      field.setSelectionRange(from + token.length, from + token.length);
      state2.messageEdited = true;
      renderPreview();
    }
    function refreshVisibility() {
      const type = kind(), def = priceInputs();
      const showPrice = type === "price", usesIndicator = type === "indicator" && !editing2;
      rows.priceCondition.hidden = !showPrice;
      rows.price.hidden = !(showPrice && def?.inputs === "level");
      rows.amount.hidden = !(showPrice && def?.inputs === "percent");
      rows.drawing.hidden = type !== "drawing" || editing2;
      rows.drawingCondition.hidden = type !== "drawing";
      rows.indicator.hidden = !usesIndicator;
      rows.indicatorCondition.hidden = !usesIndicator;
      rows.indicatorParams.hidden = type !== "indicator" || !controls.indicatorParams.childElementCount;
      rows.closeOnly.hidden = type !== "indicator";
      const closeIsRequired = type === "indicator" && indicatorRequiresClose(alert?.indicator ?? selectedIndicator()?.indicator);
      if (closeIsRequired) controls.closeOnly.checked = true;
      controls.closeOnly.disabled = closeIsRequired;
      controls.closeOnly.title = closeIsRequired ? "This indicator only signals on a closed candle of its timeframe." : "";
      rows.interval.hidden = !(type === "indicator" && !editing2) && !(showPrice && def?.inputs === "percent");
      rows.symbol.hidden = rows.trigger.hidden = rows.title.hidden = !type;
      rows.scope.hidden = !canBulk();
      rows.symbol.hidden ||= bulk();
      coin.textContent = bulk() ? "Watchlist" : symbolValue();
    }
    function refreshTriggers() {
      const previous = controls.trigger.value;
      alertTriggerOptions(controls.trigger, kind() === "indicator" ? "indicator" : "price", previous);
    }
    function refreshConditionChoices() {
      const drawingItem = selectedDrawing();
      fillAlertConditionChoices(controls.drawingCondition, drawingItem ? drawingAlertConditions(drawingItem.type) : alert && alert.kind === "drawing" ? drawingAlertConditions(alert.drawingType) : [], controls.drawingCondition.value);
      const item = selectedIndicator();
      fillAlertConditionChoices(controls.indicatorCondition, item && item.alerts || [], controls.indicatorCondition.value);
      renderIndicatorParams();
    }
    const paramInputs = {};
    function currentIndicatorCondition() {
      if (alert && alert.kind === "indicator") return indicatorConditionDef(alert.indicator, alert.signal);
      const item = selectedIndicator();
      return item && controls.indicatorCondition.value ? indicatorConditionDef(item.indicator, controls.indicatorCondition.value) : null;
    }
    function renderIndicatorParams() {
      const def = currentIndicatorCondition(), host = controls.indicatorParams;
      if (host.dataset.for === (def ? def.id : "")) return;
      host.dataset.for = def ? def.id : "";
      host.replaceChildren();
      for (const key of Object.keys(paramInputs)) delete paramInputs[key];
      for (const option of def && def.params || []) {
        const input = Object.assign(document.createElement("input"), { type: "number", min: String(option.min), max: String(option.max), step: String(option.step), value: String(alert && alert.params && alert.params[option.k] !== void 0 ? alert.params[option.k] : option.def) });
        input.setAttribute("aria-label", option.l);
        input.oninput = () => {
          error.textContent = "";
          renderLiveSummary();
          refreshMessage();
        };
        paramInputs[option.k] = input;
        const label2 = alertEl("label", "al-indicator-param", option.l);
        label2.append(input);
        host.append(label2);
      }
    }
    function indicatorParamValues() {
      const def = currentIndicatorCondition(), given = {};
      for (const [key, input] of Object.entries(paramInputs)) given[key] = input.value.trim() === "" ? NaN : Number(input.value);
      return resolveIndicatorAlertParams(def ? def.params : [], given);
    }
    function refreshMessage() {
      if (!state2.messageEdited) controls.message.value = defaultMessage();
      if (state2.tab === "message") renderPreview();
    }
    function refresh2() {
      error.textContent = "";
      refreshTriggers();
      refreshConditionChoices();
      refreshVisibility();
      refreshMessage();
      renderLiveSummary();
    }
    controls.channels.browser.addEventListener("change", async () => {
      browserNote.textContent = "";
      if (!controls.channels.browser.checked) return;
      const permission = await requestBrowserAlertPermission();
      if (permission === "granted") return;
      controls.channels.browser.checked = false;
      browserNote.textContent = permission === "unsupported" ? "Browser notifications unsupported." : "Allow notifications in browser settings.";
    });
    controls.scope.onchange = refresh2;
    controls.type.onchange = refresh2;
    controls.priceCondition.onchange = refresh2;
    controls.trigger.onchange = refreshVisibility;
    controls.drawing.onchange = refresh2;
    controls.indicator.onchange = refresh2;
    controls.indicatorCondition.onchange = refresh2;
    controls.symbol.addEventListener("change", () => {
      coin.textContent = symbolValue();
      fillAlertDrawingChoices(controls, symbolValue(), "");
      refresh2();
    });
    controls.message.addEventListener("input", () => {
      state2.messageEdited = true;
      renderPreview();
    });
    for (const control of [controls.price, controls.amount, controls.title, controls.interval]) control.addEventListener("input", () => {
      error.textContent = "";
      renderLiveSummary();
      if (state2.tab === "message") renderPreview();
    });
    controls.symbol.value = alert ? alert.s : state.sym;
    controls.type.value = alert ? alert.kind || "price" : drawing ? "drawing" : indicatorId != null ? "indicator" : "price";
    const legacyCondition = alert && isPriceAlert(alert) && alert.condition === void 0 ? alert.dir === "down" ? "less" : "greater" : "";
    controls.priceCondition.value = legacyCondition || (alert && isPriceAlert(alert) ? alert.condition : "crossing");
    fillAlertDrawingChoices(controls, symbolValue(), drawing ? drawing.id : alert && alert.drawingId);
    fillAlertIndicatorChoices(controls, indicators, indicatorId == null ? alert && alert.kind === "indicator" ? alert.indicatorInstanceId : "" : indicatorId);
    controls.title.value = alert && alert.title ? alert.title : "";
    const savedInterval = alert?.moveInterval || alert?.candleInterval || alert?.interval;
    controls.interval.value = Object.values(TFS).includes(savedInterval) ? savedInterval : "same";
    controls.sound.value = alert && alert.sound ? alert.sound : DEFAULT_ALERT_SOUND;
    const channels = alert && Array.isArray(alert.notifications) ? alert.notifications : DEFAULT_ALERT_NOTIFICATIONS;
    for (const [channel, input] of Object.entries(controls.channels)) input.checked = channels.includes(channel) || channel === "toast" && channels.some((c) => TOAST_CHANNELS.includes(c));
    if (alert) {
      if (alert.price !== void 0 && !isMovingCondition(alert.condition)) controls.price.value = String(alert.price);
      if (alert.amount !== void 0) controls.amount.value = String(alert.amount);
      controls.message.value = alert.message || "";
    }
    refresh2();
    if (alert) {
      controls.closeOnly.checked = !!alert.closeOnly;
      controls.trigger.value = alert.trigger || "once";
      if (isDrawingAlert(alert)) controls.drawingCondition.value = alert.condition;
      refreshVisibility();
    } else if (drawing) controls.drawingCondition.value = drawingAlertConditions(drawing.type)[0].id;
    if (!alert && preferredCondition && [...controls.indicatorCondition.options].some((o) => o.value === preferredCondition)) {
      controls.indicatorCondition.value = preferredCondition;
      refresh2();
    }
    function readNumber(control, message) {
      const value = parseAlertPrice(control.value);
      if (!Number.isFinite(value)) {
        error.textContent = message;
        control.focus();
        state2.tab = "settings";
        showTab();
        return null;
      }
      return value;
    }
    function commonOptions() {
      return {
        closeOnly: kind() === "indicator" && controls.closeOnly.checked,
        trigger: controls.trigger.value,
        title: controls.title.value,
        message: controls.message.value || defaultMessage(),
        notifications: Object.entries(controls.channels).filter(([, input]) => input.checked).map(([channel]) => channel),
        sound: controls.sound.value,
        interval: controls.interval.value === "same" ? state.tf : controls.interval.value
      };
    }
    function priceOptions() {
      const def = priceInputs();
      const options = { ...commonOptions(), condition: controls.priceCondition.value };
      if (def.inputs === "percent") {
        options.amount = readNumber(controls.amount, "Enter an amount above 0.");
        if (options.amount === null) return null;
        options.candles = void 0;
        return { options, price: NaN };
      }
      const price = readNumber(controls.price, "Enter a price above 0.");
      if (price === null) return null;
      return { options, price };
    }
    function submitAlertDialog() {
      error.textContent = "";
      const target = alert ? alert.s : normalizeAlertSymbol(controls.symbol.value);
      if (!bulk() && !target) {
        error.textContent = "Enter a valid symbol, e.g. ETHUSDT.";
        controls.symbol.focus();
        return;
      }
      if (!kind()) {
        error.textContent = "Choose Price, Drawing or Indicator first.";
        return;
      }
      if (!Object.values(controls.channels).some((input) => input.checked)) {
        error.textContent = "Select at least one notification channel.";
        return;
      }
      const result = alert ? saveEdited() : createNew(target);
      if (!result) return;
      if (!result.ok) {
        error.textContent = result.error;
        return;
      }
      if (bulk()) showAlertToast(`Watchlist alert: ${result.added.length} symbols added \xB7 ${result.skipped} already covered.`);
      window.dispatchEvent(new Event("alerts-ui-updated"));
      closeAlertDialog();
    }
    function saveEdited() {
      if (alert.kind === "indicator") {
        const options = indicatorParamValues();
        if (!options.ok) {
          error.textContent = options.error;
          return null;
        }
        return updateAlert(alert.id, { ...commonOptions(), params: options.params });
      }
      if (alert.kind === "drawing") return updateAlert(alert.id, { ...commonOptions(), condition: controls.drawingCondition.value });
      const draft = priceOptions();
      return draft && updateAlert(alert.id, { ...draft.options, price: draft.price });
    }
    function createNew(target) {
      if (kind() === "price") {
        const draft = priceOptions();
        return draft && (bulk() ? addWatchlistPercentAlerts(state.all.map((c) => c.s), draft.options) : addAlert(target, draft.price, draft.options));
      }
      if (kind() === "drawing") {
        const picked = selectedDrawing();
        if (!picked) {
          error.textContent = "Choose a drawing from this symbol.";
          return null;
        }
        if (!controls.drawingCondition.value) {
          error.textContent = "Choose a condition.";
          return null;
        }
        return addDrawingAlert(target, picked, controls.drawingCondition.value, commonOptions());
      }
      const item = selectedIndicator();
      if (!item) {
        error.textContent = "Choose an indicator on the chart.";
        return null;
      }
      if (!controls.indicatorCondition.value) {
        error.textContent = "Choose an indicator condition.";
        return null;
      }
      const options = indicatorParamValues();
      if (!options.ok) {
        error.textContent = options.error;
        return null;
      }
      const config = { ...commonOptions(), settings: item.settings, params: options.params };
      return bulk() ? addIndicatorAlerts(state.all.map((coin2) => coin2.s), item.indicator, controls.indicatorCondition.value, config) : addIndicatorAlert(target, item.indicator, controls.indicatorCondition.value, config);
    }
    dialog.append(head, tabs, ...Object.values(panes), error, footer);
    overlay.append(dialog);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeAlertDialog();
    });
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Tab") {
        const items = [...dialog.querySelectorAll("button,input,select,textarea,[tabindex]")].filter((el2) => !el2.disabled && el2.tabIndex >= 0 && el2.getClientRects().length);
        const index = items.indexOf(document.activeElement);
        if (!items.length || (event.shiftKey ? index <= 0 : index === items.length - 1)) {
          event.preventDefault();
          (event.shiftKey ? items.at(-1) : items[0])?.focus();
        }
      }
      if (event.key === "Escape") {
        event.stopPropagation();
        closeAlertDialog();
      } else if (event.key === "Enter" && event.target.tagName === "INPUT" && event.target.type === "text") {
        event.preventDefault();
        submitAlertDialog();
      }
    });
    document.body.append(overlay);
    showTab();
    const firstShownControl = alert ? controls.price : indicatorId != null ? controls.indicator : typePicker.querySelector(".al-type-choice.selected");
    firstShownControl?.focus();
    if (!dialog.contains(document.activeElement)) {
      dialog.tabIndex = -1;
      dialog.focus({ preventScroll: true });
    }
  }
  function closeAlertDialog() {
    const overlay = document.getElementById(ALERT_DIALOG_ID);
    overlay?.remove();
    overlay?.restoreFocus?.();
  }
  window.openAlertForDrawing = (drawing) => {
    if (!PANE) openAlertDialog({ drawing });
  };
  window.canAlertOnDrawing = (drawing) => typeof isDrawingAlertable === "function" && isDrawingAlertable(drawing);
  window.openAlertForIndicator = (indicatorId, conditionId = null) => {
    if (!PANE) {
      alertDialogIndicatorId = indicatorId;
      alertDialogConditionId = conditionId;
      openAlertDialog();
    }
  };
  window.openAlertById = (id) => {
    const item = state.alerts.find((a) => a.id === id && !a.fired);
    if (item) openAlertDialog({ alert: item });
  };

  // src/alerts/panel-elements.js
  var btnAlert = $("btnAlert");
  var alertPanel = document.createElement("div");
  alertPanel.id = "alertPanel";
  alertPanel.setAttribute("role", "dialog");
  alertPanel.setAttribute("aria-label", "Price alerts");
  alertPanel.hidden = true;
  document.body.append(alertPanel);

  // src/alerts/alert-panel-drag.js
  appEvents.on(APP_EVENTS.MODAL_PANEL_OPENED, ({ panelType }) => {
    if (panelType !== "alert" && !alertPanel.hidden) {
      closeAlertPanel();
    }
  });
  var ALERT_POS_KEY = KEYS.alertPanelPos;
  var ALERT_PANEL_MARGIN = 8;
  var ALERT_PANEL_MIN_VISIBLE_PX = 48;
  function placeAlertPanel(left, top) {
    const r = alertPanel.getBoundingClientRect();
    const x = Math.min(Math.max(left, ALERT_PANEL_MARGIN), Math.max(ALERT_PANEL_MARGIN, innerWidth - r.width - ALERT_PANEL_MARGIN));
    const y = Math.min(Math.max(top, ALERT_PANEL_MARGIN), Math.max(ALERT_PANEL_MARGIN, innerHeight - ALERT_PANEL_MIN_VISIBLE_PX));
    alertPanel.classList.add("al-moved");
    alertPanel.style.left = x + "px";
    alertPanel.style.top = y + "px";
    return { left: x, top: y };
  }
  var ALERT_DESKTOP_MIN_WIDTH = 743;
  function centerAlertPanelOverChart() {
    const chartArea = document.getElementById("main");
    if (!chartArea || innerWidth <= ALERT_DESKTOP_MIN_WIDTH) return;
    const area = chartArea.getBoundingClientRect(), panel = alertPanel.getBoundingClientRect();
    placeAlertPanel(area.left + (area.width - panel.width) / 2, area.top + (area.height - panel.height) / 2);
  }
  function restoreAlertPanelPosition() {
    const pos = store.get(ALERT_POS_KEY, null);
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) placeAlertPanel(pos.left, pos.top);
    else centerAlertPanelOverChart();
  }
  alertPanel.addEventListener("pointerdown", (e) => {
    const head = e.target.closest(".al-tabs");
    if (!head || e.target.closest("button") || e.button > 0 || e.isPrimary === false) return;
    e.preventDefault();
    const r = alertPanel.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    let last = null;
    const move = (ev) => {
      last = placeAlertPanel(ev.clientX - dx, ev.clientY - dy);
    };
    const stop = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", stop);
      removeEventListener("pointercancel", stop);
      alertPanel.classList.remove("al-dragging");
      if (last) store.set(ALERT_POS_KEY, last);
    };
    alertPanel.classList.add("al-dragging");
    addEventListener("pointermove", move);
    addEventListener("pointerup", stop);
    addEventListener("pointercancel", stop);
  });
  addEventListener("resize", () => {
    if (!alertPanel.hidden && alertPanel.classList.contains("al-moved")) {
      const r = alertPanel.getBoundingClientRect();
      placeAlertPanel(r.left, r.top);
    }
  });
  function openAlertPanel() {
    alertPanel.hidden = false;
    btnAlert.setAttribute("aria-expanded", "true");
    appEvents.emit(APP_EVENTS.MODAL_PANEL_OPENED, { panelType: "alert" });
    renderAlertPanel();
    restoreAlertPanelPosition();
  }
  function closeAlertPanel() {
    alertPanel.hidden = true;
    btnAlert.setAttribute("aria-expanded", "false");
  }
  btnAlert.onclick = () => alertPanel.hidden ? openAlertPanel() : closeAlertPanel();
  window.openAlertManager = openAlertPanel;
  window.getDrawingAlertSummaries = (drawingId, symbol = state.sym) => pendingAlerts().filter((a) => isDrawingAlert(a) && a.drawingId === drawingId && a.s === symbol).map((a) => ({ id: a.id, symbol: a.s, summary: alertSummaryText(a), status: a.paused ? "Paused" : "Active" }));
  window.getIndicatorAlertSummaries = (indicator, settings) => pendingAlerts().filter((a) => isIndicatorAlert(a) && a.indicator === indicator && JSON.stringify(a.settings || {}) === JSON.stringify(settings || {})).map((a) => ({ id: a.id, symbol: a.s, summary: alertSummaryText(a), status: a.paused ? "Paused" : "Active", interval: a.interval }));
  var isOpenAlertDialogShortcut = (e) => e.altKey && !e.ctrlKey && !e.metaKey && (e.code === "KeyA" || e.key.toLowerCase() === "a");
  addEventListener("keydown", (e) => {
    if (isOpenAlertDialogShortcut(e) && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "")) {
      e.preventDefault();
      openAlertDialog();
    }
  });
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !alertPanel.hidden) {
      closeAlertPanel();
      btnAlert.focus();
    }
  });
  document.addEventListener("pointerdown", (e) => {
    if (alertPanel.hidden || !e.isTrusted) return;
    const path = typeof e.composedPath === "function" ? e.composedPath() : [];
    const insideDialog = path.some((node) => node && node.id === ALERT_DIALOG_ID);
    if (path.includes(alertPanel) || alertPanel.contains(e.target) || btnAlert.contains(e.target) || insideDialog) return;
    closeAlertPanel();
  }, true);
  var alertUiRefreshFrame = 0;
  alertListeners.push(() => {
    if (alertUiRefreshFrame) return;
    alertUiRefreshFrame = requestAnimationFrame(() => {
      alertUiRefreshFrame = 0;
      renderAlertLines();
      renderAlertPanel();
      window.dispatchEvent(new Event("alerts-ui-updated"));
    });
  });
  addEventListener("tzchange", renderAlertPanel);
  appEvents.on(APP_EVENTS.APP_START, renderAlertPanel);

  // src/alerts/alert-toolbar.js
  function toggleAlertMenu(name) {
    state.alertMenuOpen = state.alertMenuOpen === name ? "" : name;
    renderAlertPanel();
  }
  if (!document.documentElement.dataset.alertOutsideMenuBound) {
    document.documentElement.dataset.alertOutsideMenuBound = "1";
    document.addEventListener("pointerdown", (event) => {
      if (!state.alertMenuOpen) return;
      if (event.target.closest(".al-menu-anchor")) return;
      if (event.target.closest("#alertPanel")) {
        state.alertMenuOpen = "";
        renderAlertPanel();
        return;
      }
      state.alertMenuOpen = "";
      renderAlertPanel();
    }, true);
  }
  function alertMenuAnchor(name, label2, icon2) {
    const wrap = alertEl("div", "al-menu-anchor");
    wrap.append(alertToolButton(label2, icon2, () => toggleAlertMenu(name), state.alertMenuOpen === name));
    return wrap;
  }
  function buildSortMenu() {
    const menu = alertEl("div", "al-sort-menu");
    menu.setAttribute("role", "menu");
    let previousSortKey = null;
    for (const [value, glyph, label2] of ALERT_SORTS) {
      const sortKey = value.split("-")[0];
      const startsGroup = previousSortKey !== null && sortKey !== previousSortKey;
      previousSortKey = sortKey;
      const b = alertEl("button", "al-sort-option" + (startsGroup ? " al-sort-group-start" : "") + (state.alertSort === value ? " chosen" : ""));
      b.type = "button";
      b.setAttribute("role", "menuitemradio");
      b.setAttribute("aria-checked", String(state.alertSort === value));
      b.append(alertEl("span", "al-sort-glyph", glyph), alertEl("span", "", label2));
      b.onclick = () => {
        state.alertSort = value;
        state.alertMenuOpen = "";
        renderAlertPanel();
      };
      menu.append(b);
    }
    return menu;
  }
  function buildFilterMenu() {
    const menu = alertEl("div", "al-more-menu al-filter-menu");
    menu.setAttribute("role", "menu");
    for (const [value, label2] of ALERT_STATUS_FILTERS) {
      const b = alertEl("button", "al-menu-check" + (state.alertStatusFilter === value ? " chosen" : ""), label2);
      b.type = "button";
      b.setAttribute("role", "menuitemradio");
      b.setAttribute("aria-checked", String(state.alertStatusFilter === value));
      b.onclick = () => {
        state.alertStatusFilter = value;
        state.alertMenuOpen = "";
        renderAlertPanel();
      };
      menu.append(b);
    }
    const group = alertEl("button", "al-menu-check al-menu-separated" + (state.alertGroupBySymbol ? " chosen" : ""), "Group by symbol");
    group.type = "button";
    group.setAttribute("role", "menuitemcheckbox");
    group.setAttribute("aria-checked", String(state.alertGroupBySymbol));
    group.onclick = () => {
      state.alertGroupBySymbol = !state.alertGroupBySymbol;
      store.set(ALERT_GROUP_KEY, state.alertGroupBySymbol);
      state.alertMenuOpen = "";
      renderAlertPanel();
    };
    menu.append(group);
    return menu;
  }
  function buildMoreMenu(pending2) {
    const menu = alertEl("div", "al-more-menu");
    const item = (label2, enabled, action, separated = false) => {
      const b = alertTextButton(separated ? "al-menu-separated" : "", label2, () => {
        state.alertMenuOpen = "";
        action();
        renderAlertPanel();
      });
      b.disabled = !enabled;
      menu.append(b);
    };
    if (state.alertTab === "log") return menu;
    item("Stop all alerts", activeAlerts().length > 0, () => reportAlertResult(pauseAllAlerts()));
    item("Restart all alerts", pausedAlerts().length > 0, () => reportAlertResult(resumeAllAlerts()));
    item("Export alerts", pending2.length > 0, downloadAlertsFile, true);
    item("Import alerts", true, pickAlertsFile);
    item("Remove all alerts", pending2.length > 0, clearActiveAlertsWithUndo, true);
    return menu;
  }
  function buildSearch() {
    const wrap = alertEl("div", "al-search-wrap" + (state.alertSearchOpen ? " expanded" : ""));
    const input = alertEl("input", "al-search");
    input.type = "search";
    input.placeholder = "Search";
    input.value = state.alertSearch;
    input.setAttribute("aria-label", "Search alerts");
    input.oninput = () => {
      state.alertSearch = input.value;
      const pos = input.selectionStart;
      renderAlertPanel();
      const next = alertPanel.querySelector(".al-search");
      next?.focus();
      next?.setSelectionRange(pos, pos);
    };
    input.onkeydown = (e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (state.alertSearch) state.alertSearch = "";
      else state.alertSearchOpen = false;
      renderAlertPanel();
    };
    const button = alertToolButton("Search", "search", () => {
      state.alertSearchOpen = !state.alertSearchOpen;
      renderAlertPanel();
      if (state.alertSearchOpen) alertPanel.querySelector(".al-search")?.focus();
    }, state.alertSearchOpen);
    wrap.append(button, input);
    return wrap;
  }
  function buildToolbar(pending2) {
    const toolbar = alertEl("div", "al-toolbar");
    if (state.alertTab === "alerts") toolbar.append(alertTextButton("al-create-quick", "\uFF0B Create alert", () => openAlertDialog()));
    else {
      if (inboxCount()) toolbar.append(alertTextButton("al-mark-read", "Mark all read", () => {
        markAlertInboxRead();
        renderAlertPanel();
      }));
      const clear = alertTextButton("al-clear-log", "Clear logs", () => {
        if (alertLogEntries().length) askConfirm("Clear all alert logs?", () => {
          reportAlertResult(clearAlertLog());
          renderAlertPanel();
        }, { title: "Clear logs", okLabel: "Clear" });
      });
      clear.disabled = alertLogEntries().length === 0;
      toolbar.append(clear);
    }
    toolbar.append(alertEl("span", "al-toolbar-spacer"), buildSearch());
    if (state.alertTab === "alerts") {
      const filterWrap = alertMenuAnchor("filter", "Filter and group", "filter"), sortWrap = alertMenuAnchor("sort", "Sort alerts", "sort");
      if (state.alertMenuOpen === "filter") filterWrap.append(buildFilterMenu());
      if (state.alertMenuOpen === "sort") sortWrap.append(buildSortMenu());
      toolbar.append(filterWrap, sortWrap);
    }
    if (state.alertTab === "alerts") {
      const moreWrap = alertMenuAnchor("more", "More actions", "more");
      if (state.alertMenuOpen === "more") moreWrap.append(buildMoreMenu(pending2));
      toolbar.append(moreWrap);
    }
    return toolbar;
  }
  function buildTabs() {
    const tabs = alertEl("div", "al-tabs");
    for (const [id, label2] of [["alerts", "Alerts"], ["log", inboxCount() ? `Inbox (${inboxCount()})` : "Inbox"]]) {
      const b = alertEl("button", "al-tab" + (state.alertTab === id ? " selected" : ""), label2);
      b.type = "button";
      b.setAttribute("aria-pressed", String(state.alertTab === id));
      b.onclick = () => {
        if (id === state.alertTab) return;
        state.alertTab = id;
        state.alertMenuOpen = "";
        renderAlertPanel();
      };
      tabs.append(b);
    }
    tabs.append(alertToolButton("Close alerts", "close", () => {
      closeAlertPanel();
      btnAlert.focus();
    }));
    return tabs;
  }

  // src/alerts/alert-rows.js
  var alertDirection = (a) => isIndicatorAlert(a) ? "signal" : isDrawingAlert(a) ? "drawing" : a.dir;
  function alertMetaText(a) {
    const parts = [ALERT_TRIGGER_LABELS[a.trigger || "once"]];
    if (hasCandleWindow(a)) parts.push(`${a.candles} \xD7 ${a.candleInterval}`);
    if (isIndicatorAlert(a)) parts.unshift(a.interval);
    return parts.join(" \xB7 ");
  }
  function buildAlertRow(a) {
    const li = alertEl("li", "al-alert-row");
    li.dataset.dir = alertDirection(a);
    li.dataset.state = a.paused ? "paused" : "active";
    const main = alertEl("div", "al-row-main");
    const symbolButton = alertTextButton("al-sym", a.s, () => alertOpenSymbol(a.s));
    const kindLabel = isIndicatorAlert(a) ? "Indicator" : isDrawingAlert(a) ? "Drawing" : "Price";
    const level = alertEl("span", "al-lvl", alertSummaryText(a));
    level.title = level.textContent;
    if (isPriceAlert(a) && !isMovingCondition(a.condition) && !a.paused) {
      level.title += " \xB7 Double-click to edit";
      level.addEventListener("dblclick", () => {
        const input = alertEl("input", "al-inline-price");
        input.type = "text";
        input.inputMode = "decimal";
        input.value = String(a.price);
        input.setAttribute("aria-label", "New alert price");
        level.replaceWith(input);
        input.focus();
        input.select();
        const finish = (save) => {
          if (!input.isConnected) return;
          if (save) {
            const value = parseAlertPrice(input.value);
            const result = Number.isFinite(value) ? updateAlertLevel(a.id, "price", value) : { ok: false, error: "Enter a valid price." };
            if (!result.ok) showAlertToast(result.error);
          }
          renderAlertPanel();
        };
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") finish(true);
          if (e.key === "Escape") finish(false);
        });
        input.addEventListener("blur", () => finish(true), { once: true });
      });
    }
    const status = a.paused ? "Paused" : missingMarketSymbol(a.s) ? "Delisted" : !isUsablePrice(livePrice(a.s)) ? "Awaiting price" : indicatorStatus(a) || "Active";
    main.append(symbolButton, level, alertEl("span", "al-kind", kindLabel), alertEl("span", "al-status " + (status === "Active" ? "active" : "paused"), status));
    li.append(main);
    if (a.title) li.append(alertEl("div", "al-title", a.title));
    const meta = alertEl("div", "al-meta", alertMetaText(a));
    meta.title = `${meta.textContent} \xB7 Created ${alertTimeText(a.created)}`;
    li.append(meta);
    const actions = alertEl("div", "al-actions");
    actions.append(
      alertTextButton("", a.paused ? "Resume" : "Pause", () => reportAlertResult(a.paused ? resumeAlert(a.id) : pauseAlert(a.id))),
      alertTextButton("", "Edit", () => openAlertDialog({ alert: a })),
      alertTextButton("al-del", "Delete", () => deleteAlertWithUndo(a.id))
    );
    li.append(actions);
    return li;
  }
  var panelRowCache = /* @__PURE__ */ new Map();
  function cachedRow(key, signature, build) {
    const prior = panelRowCache.get(key);
    if (prior && prior.signature === signature && !prior.node.querySelector(".al-inline-price")) return prior.node;
    const node = build();
    panelRowCache.set(key, { signature, node });
    return node;
  }
  function watchlistPanelRows(pending2) {
    const groups = /* @__PURE__ */ new Map(), rows = [];
    for (const a of pending2) {
      if (!a.watchlistId) {
        rows.push(a);
        continue;
      }
      let row = groups.get(a.watchlistId);
      if (!row) {
        row = { ...a, s: "Entire watchlist", members: [], paused: true };
        rows.push(row);
        groups.set(a.watchlistId, row);
      }
      row.members.push(a);
      row.paused &&= !!a.paused;
      row.lastTriggered = Math.max(row.lastTriggered || 0, a.lastTriggered || 0);
    }
    return rows;
  }
  function watchlistRow(a) {
    const li = alertEl("li", "al-alert-row"), main = alertEl("div", "al-row-main"), actions = alertEl("div", "al-actions");
    li.dataset.dir = alertDirection(a);
    li.dataset.state = a.paused ? "paused" : "active";
    main.append(alertEl("span", "al-sym", a.s), alertEl("span", "al-lvl", alertSummaryText(a)), alertEl("span", "al-status", `${a.members.length} symbols`));
    actions.append(
      alertTextButton("", a.paused ? "Resume" : "Pause", () => reportAlertResult(setWatchlistPaused(a.watchlistId, !a.paused))),
      alertTextButton("al-del", "Delete", () => deleteWatchlistWithUndo(a.watchlistId))
    );
    li.append(main);
    if (a.title) li.append(alertEl("div", "al-title", a.title));
    li.append(alertEl("div", "al-meta", [a.paused ? "Paused" : "Active", a.interval, ALERT_TRIGGER_LABELS[a.trigger || "once"]].filter(Boolean).join(" \xB7 ")), actions);
    return li;
  }
  function alertPanelRow(a) {
    if (a.members) return watchlistRow(a);
    const signature = JSON.stringify([a, missingMarketSymbol(a.s), isUsablePrice(livePrice(a.s)), indicatorStatus(a), state.map[a.s]?.dec]);
    return cachedRow("a:" + a.id, signature, () => buildAlertRow(a));
  }
  function buildLogRow(entry) {
    const li = alertEl("li", "al-alert-row");
    const owner = state.alerts.find((a) => a.id === entry.alertId);
    const outcome = { missed: "Missed", expired: "Expired", drawing_removed: "Stopped" }[entry.reason] || "Triggered";
    li.dataset.dir = owner ? alertDirection(owner) : "signal";
    li.dataset.state = "log";
    const main = alertEl("div", "al-row-main");
    main.append(
      alertTextButton("al-sym", entry.s, () => alertOpenSymbol(entry.s)),
      alertEl("span", "al-lvl al-log-text", entry.text),
      alertEl("span", "al-status " + (entry.reason === "triggered" ? "triggered" : "paused"), outcome)
    );
    const hit = Number.isFinite(entry.hit) ? `${alertPriceText(entry.s, entry.hit)} \xB7 ` : "";
    const actions = alertEl("div", "al-actions");
    if (owner && owner.fired) actions.append(alertTextButton("", "Restart", () => reportAlertResult(restartAlert(owner.id))));
    actions.append(alertTextButton("al-del", "Remove", () => reportAlertResult(removeAlertLogEntry(entry.id))));
    li.append(main, alertEl("div", "al-meta", hit + alertTimeText(entry.time)), actions);
    return li;
  }
  function sectionHead(label2, count) {
    const head = alertEl("div", "al-section-head");
    head.append(alertEl("span", "", label2), alertEl("span", "al-count", String(count)));
    return head;
  }
  function emptyState(title, hint, withButton) {
    const empty = alertEl("div", "al-empty-state");
    empty.append(alertEl("div", "al-empty-title", title), alertEl("p", "", hint));
    if (withButton) empty.append(alertTextButton("al-empty-create", "Create alert", () => openAlertDialog()));
    return empty;
  }
  function buildQuickFilters(pending2) {
    const wrap = alertEl("div", "al-quick-filters");
    const counts = { all: pending2.length, active: pending2.filter((a) => !a.paused).length, paused: pending2.filter((a) => a.paused).length };
    for (const [id, label2] of [["all", "All"], ["active", "Active"], ["paused", "Paused"]]) {
      const b = alertTextButton("al-filter-chip" + (state.alertStatusFilter === id ? " on" : ""), `${label2} ${counts[id]}`, () => {
        state.alertStatusFilter = id;
        renderAlertPanel();
      });
      b.setAttribute("aria-pressed", String(state.alertStatusFilter === id));
      wrap.append(b);
    }
    return wrap;
  }
  var pageOffsets = { alerts: 0, log: 0 };
  function pageRows(content, rows, key) {
    const size = 50, start = pageOffsets[key] = Math.min(pageOffsets[key], Math.floor((rows.length - 1) / size) * size);
    if (rows.length > size) {
      const nav = alertEl("nav", "al-actions");
      nav.setAttribute("aria-label", "Result pages");
      for (const [label2, offset] of [["Previous", start - size], ["Next", start + size]]) {
        const button = alertTextButton("", label2, () => {
          pageOffsets[key] = offset;
          renderAlertPanel();
          alertPanel.querySelector('[aria-label="Result pages"]')?.focus();
        });
        button.disabled = offset < 0 || offset >= rows.length;
        nav.append(button);
      }
      nav.tabIndex = -1;
      nav.append(`${start + 1}\u2013${Math.min(start + size, rows.length)} / ${rows.length}`);
      content.append(nav);
    }
    return rows.slice(start, start + size);
  }
  function buildAlertsContent(pending2) {
    const content = alertEl("div", "al-content");
    content.append(buildQuickFilters(pending2));
    const rows = sortAlertRows(pending2.filter((a) => alertMatchesSearch(a) || a.members?.some(alertMatchesSearch)).filter(alertMatchesStatus));
    if (!rows.length) {
      content.append(emptyState(pending2.length ? "No matching alerts" : "No alerts created yet.", pending2.length ? "Change the search or the filter." : "Create your first alert to get started.", !pending2.length));
      return content;
    }
    const visible = pageRows(content, rows, "alerts");
    if (!state.alertGroupBySymbol) {
      const list = alertEl("ul", "al-list");
      list.append(...visible.map(alertPanelRow));
      content.append(sectionHead(state.alertStatusFilter === "all" ? "Active" : ALERT_STATUS_FILTERS.find((f) => f[0] === state.alertStatusFilter)[1], rows.length), list);
      return content;
    }
    for (const symbol of [...new Set(visible.map((a) => a.s))].sort()) {
      const group = visible.filter((a) => a.s === symbol), list = alertEl("ul", "al-list");
      list.append(...group.map(alertPanelRow));
      content.append(sectionHead(symbol, group.length), list);
    }
    return content;
  }
  function buildLogContent() {
    const content = alertEl("div", "al-content");
    const entries = inboxEntries().filter(logEntryMatchesSearch);
    if (!entries.length) {
      content.append(emptyState("No alert history yet.", "Triggered alerts will appear here.", false));
      return content;
    }
    const list = alertEl("ul", "al-list al-fired");
    list.append(...pageRows(content, entries, "log").map(buildLogRow));
    content.append(sectionHead("Log", entries.length), list);
    return content;
  }
  function renderAlertPanel() {
    const pending2 = pendingAlerts();
    if (alertPanel.hidden) {
      panelRowCache.clear();
      return;
    }
    alertPanel.replaceChildren(buildTabs(), buildToolbar(pending2), state.alertTab === "alerts" ? buildAlertsContent(watchlistPanelRows(pending2)) : buildLogContent());
    for (const [key, entry] of panelRowCache) if (!entry.node.isConnected) panelRowCache.delete(key);
  }

  // src/alerts/alert-notify.js
  var alertToasts = document.createElement("div");
  alertToasts.id = "alertToasts";
  alertToasts.setAttribute("role", "status");
  alertToasts.setAttribute("aria-live", "polite");
  var alertPopups = document.createElement("div");
  alertPopups.id = "alertPopups";
  document.getElementById("cw").append(alertToasts, alertPopups);
  var MAX_VISIBLE_TOASTS = 4;
  var MAX_VISIBLE_POPUPS = 3;
  var NOTIFICATION_MS = 1e4;
  var TOAST_CHANNELS = ["toast", "app", "plain"];
  function showAlertToast(message, dismissible = false, alert = null) {
    const priceAlert = alert && alert.kind !== "indicator" && alert.kind !== "drawing";
    const toast = alertEl("div", "al-toast" + (priceAlert ? " al-toast-" + alert.dir : ""));
    const body = alertEl("div", "al-toast-body");
    if (alert) {
      const top = alertEl("div", "al-toast-top");
      top.append(alertEl("b", "", alert.s));
      if (Number.isFinite(alert.hit)) top.append(alertEl("span", "al-toast-hit", alertPriceText(alert.s, alert.hit)));
      body.append(top, alertEl("div", "al-toast-sub", message + " \xB7 " + alertTimeText(alert.lastTriggered || alert.fired || Date.now())));
    } else body.append(alertEl("div", "al-toast-top", message));
    toast.append(body);
    if (dismissible) {
      const close = alertEl("button", "al-toast-x", "\u2715");
      close.type = "button";
      close.setAttribute("aria-label", "Dismiss");
      close.onclick = () => toast.remove();
      toast.append(close);
    }
    if (alert) {
      toast.tabIndex = 0;
      toast.setAttribute("role", "button");
      toast.title = "Open " + alert.s;
      const open = () => {
        alertOpenSymbol(alert.s);
        toast.remove();
      };
      toast.addEventListener("click", (e) => {
        if (!e.target.closest(".al-toast-x")) open();
      });
      toast.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
    }
    alertToasts.append(toast);
    setTimeout(() => toast.remove(), NOTIFICATION_MS);
    while (alertToasts.children.length > MAX_VISIBLE_TOASTS) alertToasts.firstChild.remove();
  }
  function showAlertPopup(alert, message) {
    const popup = alertEl("section", "al-popup");
    popup.setAttribute("role", "alertdialog");
    popup.setAttribute("aria-label", "Alert triggered");
    const head = alertEl("div", "al-popup-head");
    head.append(alertEl("strong", "", alertDisplayTitle(alert, alertPriceText)), alertEl("span", "al-popup-time", alertTimeText(alert.lastTriggered || alert.fired || Date.now())));
    const actions = alertEl("div", "al-popup-actions");
    actions.append(
      alertTextButton("al-popup-open", "Open chart", () => {
        alertOpenSymbol(alert.s);
        popup.remove();
      }),
      alertTextButton("al-popup-dismiss", "Dismiss", () => popup.remove())
    );
    popup.append(head, alertEl("p", "al-popup-text", message), actions);
    alertPopups.append(popup);
    while (alertPopups.children.length > MAX_VISIBLE_POPUPS) alertPopups.firstChild.remove();
    setTimeout(() => popup.remove(), NOTIFICATION_MS);
  }
  var canShowBrowserNotifications = () => typeof Notification !== "undefined";
  async function requestBrowserAlertPermission() {
    if (!canShowBrowserNotifications()) return "unsupported";
    if (Notification.permission !== "default") return Notification.permission;
    try {
      return await Notification.requestPermission();
    } catch (err) {
      log.warn("alert-notification-permission", err);
      return "denied";
    }
  }
  function showBrowserAlert(alert, message) {
    if (!canShowBrowserNotifications() || Notification.permission !== "granted") return;
    try {
      new Notification(alertDisplayTitle(alert, alertPriceText), { body: message, tag: alert.id });
    } catch (err) {
      log.warn("alert-notification", err);
    }
  }
  var ALERT_ARCHIVE_KEY = "alertInboxPending";
  var archiveEntries = () => {
    const v = store.get(ALERT_ARCHIVE_KEY, []);
    return Array.isArray(v) ? v.filter((e) => e && typeof e.id === "string" && typeof e.s === "string") : [];
  };
  function inboxEntries() {
    return [...new Map([...archiveEntries(), ...alertLogEntries()].map((e) => [e.id, e])).values()].sort((a, b) => b.time - a.time);
  }
  var ALERT_READ_KEY = "alertInboxReadIds";
  var unreadAlertCount = 0;
  function refreshAlertInbox() {
    const saved = store.get(ALERT_READ_KEY, []), read = new Set(Array.isArray(saved) ? saved : []);
    unreadAlertCount = inboxEntries().filter((e) => e.reason === "triggered" && !read.has(e.id)).length;
    document.documentElement.dataset.alertUnread = unreadAlertCount || "";
    const base = document.title.replace(/^\[\d+\] /, "");
    document.title = (unreadAlertCount ? `[${unreadAlertCount}] ` : "") + base;
  }
  var inboxCount = () => unreadAlertCount;
  function markAlertInboxRead() {
    if (store.set(ALERT_READ_KEY, alertLogEntries().map((e) => e.id)) === false) return;
    if (store.set(ALERT_ARCHIVE_KEY, []) === false) return;
    refreshAlertInbox();
  }
  if (!PANE) {
    alertListeners.push(refreshAlertInbox);
    addEventListener("storage", (e) => {
      if (e.key === ALERT_READ_KEY || e.key === ALERT_ARCHIVE_KEY) {
        refreshAlertInbox();
        renderAlertPanel();
      }
    });
    refreshAlertInbox();
  }
  alertFireListeners.push((alert, event) => {
    if (event && store.set(ALERT_ARCHIVE_KEY, [event, ...archiveEntries().filter((e) => e.id !== event.id)]) === false) showAlertToast("Inbox storage full: consult alert history.", true);
    const message = event ? event.text : alertNotificationText(alert, alertPriceText, Date.now());
    const channels = Array.isArray(alert.notifications) ? alert.notifications : DEFAULT_ALERT_NOTIFICATIONS;
    if (channels.includes("sound")) playAlertSound(alert.sound);
    if (channels.some((channel) => TOAST_CHANNELS.includes(channel))) showAlertToast(message, true, alert);
    if (channels.includes("popup")) showAlertPopup(alert, message);
    if (channels.includes("browser")) showBrowserAlert(alert, message);
  });
  alertStorageListeners.push((message) => showAlertToast(message, true));
  var ALERT_STORAGE_FALLBACK_TEXT = {
    "database-missing": "The browser cleared the alert database. Alerts created now are kept in temporary storage; nothing was changed or deleted.",
    timeout: "The alert database did not answer in time. Alerts created now are kept in temporary storage and merged on the next start."
  };
  var alertStorageStatus = window.alertStorageStatus;
  if (!PANE && alertStorageStatus?.mode === "fallback") {
    showAlertToast(ALERT_STORAGE_FALLBACK_TEXT[alertStorageStatus.reason] || "The alert database is unavailable. Alerts are kept in temporary storage and merged on the next normal start.", true);
  }

  // src/alerts/alert-chart-lines.js
  var ALERT_LINE_COLOR = "#f0b90b";
  var ALERT_LINE_HIT_PX = 9;
  var ALERT_LINE_DASHED = 2;
  var alertLines = /* @__PURE__ */ new Map();
  var alertLinesSig = "";
  var alertLineDrag = null;
  var chartAlertLevels = () => activeAlerts().filter((a) => a.s === state.sym && isPriceAlert(a)).flatMap((a) => alertChartLevels(a).map((level) => ({ id: a.id, field: level.field, price: alertLineDrag && alertLineDrag.moved && alertLineDrag.id === a.id && alertLineDrag.field === level.field ? alertLineDrag.price : level.price, label: level.label })));
  appEvents.on(APP_EVENTS.HEADER_UPDATED, () => renderAlertLines());
  function renderAlertLines() {
    const levels = chartAlertLevels();
    const sig = state.sym + "|" + levels.map((l) => `${l.id}:${l.field}:${l.price}`).join(",");
    scheduleAlertBadges();
    if (sig === alertLinesSig) return;
    alertLinesSig = sig;
    const live = /* @__PURE__ */ new Set();
    for (const level of levels) {
      const key = `${level.id}:${level.field}`, entry = alertLines.get(key);
      live.add(key);
      if (!entry) alertLines.set(key, { price: level.price, line: series.createPriceLine({ price: level.price, color: ALERT_LINE_COLOR, lineWidth: 1, lineStyle: ALERT_LINE_DASHED, axisLabelVisible: false, title: "" }) });
      else if (entry.price !== level.price) {
        entry.line.applyOptions({ price: level.price });
        entry.price = level.price;
      }
    }
    for (const [key, entry] of alertLines) if (!live.has(key)) {
      series.removePriceLine(entry.line);
      alertLines.delete(key);
    }
  }
  var ALERT_BADGE_SVG = '<svg viewBox="0 0 16 16" width="11" height="11" focusable="false" aria-hidden="true"><path d="M8 2.1a3.6 3.6 0 0 0-3.6 3.6c0 2.4-1.2 3.3-1.2 4h9.6c0-.7-1.2-1.6-1.2-4A3.6 3.6 0 0 0 8 2.1ZM6.6 11.2a1.5 1.5 0 0 0 2.8 0" fill="currentColor"/></svg>';
  var ALERT_BADGE_SIZE_PX = 18;
  var ALERT_BADGE_EDGE_PX = 6;
  var alertBadges = /* @__PURE__ */ new Map();
  var alertBadgeFrame = 0;
  var clampAlertBadgeX = (x, width) => Math.round(Math.max(ALERT_BADGE_EDGE_PX, Math.min(x, width - ALERT_BADGE_SIZE_PX - ALERT_BADGE_EDGE_PX)));
  var LOCK_BADGE_SIZE_PX = 14;
  var BADGE_GAP_PX = 3;
  var LOCK_BADGE_SCAN_MS = 1e3;
  var LOCK_BADGE_SVG = '<svg viewBox="0 0 16 16" width="9" height="9" focusable="false" aria-hidden="true"><path d="M5 7V5.2a3 3 0 0 1 6 0V7M3.8 7h8.4c.4 0 .8.4.8.8v5.4c0 .4-.4.8-.8.8H3.8c-.4 0-.8-.4-.8-.8V7.8c0-.4.4-.8.8-.8Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var lockedCache = { symbol: "", at: -Infinity, items: [] };
  function lockedDrawings() {
    const now = performance.now();
    if (lockedCache.symbol === state.sym && now - lockedCache.at < LOCK_BADGE_SCAN_MS) return lockedCache.items;
    const raw = store.get(DRAWINGS_KEY_PREFIX + state.sym, []);
    lockedCache.items = Array.isArray(raw) ? raw.filter((d2) => d2 && d2.locked && !d2.hidden && typeof d2.id === "string" && Array.isArray(d2.points) && d2.points.length) : [];
    lockedCache.symbol = state.sym;
    lockedCache.at = now;
    return lockedCache.items;
  }
  window.addEventListener("tv:drawings-saved", () => {
    lockedCache.at = -Infinity;
    scheduleAlertBadges();
  });
  function drawingBadgeAnchor(drawing) {
    const points = Array.isArray(drawing.points) ? drawing.points : [];
    const ys = points.map((p) => series.priceToCoordinate(p.price)).filter((v) => v != null);
    if (!ys.length) return null;
    const y = ys.reduce((sum, v) => sum + v, 0) / ys.length;
    if (drawing.type === "hline") return { y, left: null, right: null };
    const xs = points.map((p) => chart.timeScale().timeToCoordinate(p.time)).filter((v) => v != null);
    return xs.length ? { y, left: Math.min(...xs), right: Math.max(...xs) } : null;
  }
  function alertBadgeTargets(width) {
    const out = [];
    for (const level of chartAlertLevels()) {
      const y = series.priceToCoordinate(level.price);
      if (y != null) out.push({ key: `p:${level.id}:${level.field}`, y, x: ALERT_BADGE_EDGE_PX, priceText: alertPriceText(state.sym, level.price) });
    }
    const entries = /* @__PURE__ */ new Map();
    for (const a of activeAlerts()) {
      if (a.s !== state.sym || !isDrawingAlert(a) || entries.has(a.drawingId)) continue;
      const drawing = findAlertDrawing(a);
      if (drawing) entries.set(a.drawingId, { drawing, hasAlert: true, locked: false });
    }
    for (const drawing of lockedDrawings()) {
      const entry = entries.get(drawing.id);
      if (entry) entry.locked = true;
      else entries.set(drawing.id, { drawing, hasAlert: false, locked: true });
    }
    for (const [drawingId, { drawing, hasAlert, locked }] of entries) {
      const anchor = drawingBadgeAnchor(drawing);
      if (!anchor) continue;
      const { y, left, right } = anchor, atEdge = left == null;
      if (!hasAlert && !atEdge && (right < 0 || left > width)) continue;
      const lockWidth = LOCK_BADGE_SIZE_PX + BADGE_GAP_PX;
      let bellX = atEdge ? ALERT_BADGE_EDGE_PX : clampAlertBadgeX(left - ALERT_BADGE_SIZE_PX - 4, width), lockX = null;
      if (locked) {
        lockX = atEdge ? ALERT_BADGE_EDGE_PX : clampAlertBadgeX(left - (hasAlert ? ALERT_BADGE_SIZE_PX + 4 + lockWidth : LOCK_BADGE_SIZE_PX + 4), width);
        bellX = Math.max(bellX, lockX + lockWidth);
      }
      if (hasAlert) out.push({ key: `d:${drawingId}`, y, x: bellX, drawingId });
      if (locked) out.push({ key: `l:${drawingId}`, y, x: lockX, lock: true });
    }
    return out;
  }
  function createLockBadge() {
    const el2 = document.createElement("span");
    el2.className = "al-chart-lock";
    el2.innerHTML = LOCK_BADGE_SVG;
    el2.title = "Locked";
    el2.setAttribute("aria-hidden", "true");
    alertChartHost.append(el2);
    return el2;
  }
  function createAlertBadge(target) {
    if (target.lock) return createLockBadge();
    const el2 = document.createElement("span");
    el2.className = "al-chart-bell";
    el2.innerHTML = ALERT_BADGE_SVG;
    if (target.priceText) {
      const price = document.createElement("span");
      price.className = "al-chart-bell-price";
      price.textContent = target.priceText;
      el2.append(price);
      el2.title = `Price alert at ${target.priceText}`;
      el2.setAttribute("aria-label", `Price alert at ${target.priceText}`);
    }
    if (target.drawingId) {
      el2.classList.add("is-actionable");
      el2.setAttribute("role", "button");
      el2.tabIndex = 0;
      el2.title = "Remove alert";
      el2.setAttribute("aria-label", "Remove alert from this drawing");
      const toggleOff = (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleDrawingAlertById(target.drawingId);
      };
      el2.addEventListener("click", toggleOff);
      el2.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") toggleOff(event);
      });
      for (const type of ["pointerdown", "mousedown", "dblclick"]) el2.addEventListener(type, (event) => event.stopPropagation());
    } else {
      el2.setAttribute("aria-hidden", "true");
    }
    alertChartHost.append(el2);
    return el2;
  }
  function paintAlertBadges() {
    alertBadgeFrame = 0;
    if (!series || typeof series.priceToCoordinate !== "function") return;
    const rect2 = alertChartHost.getBoundingClientRect(), targets = alertBadgeTargets(rect2.width), live = /* @__PURE__ */ new Set();
    for (const t of targets) {
      if (t.y < 0 || t.y > rect2.height) continue;
      live.add(t.key);
      let el2 = alertBadges.get(t.key);
      if (!el2) {
        el2 = createAlertBadge(t);
        alertBadges.set(t.key, el2);
      }
      if (t.priceText) {
        let price = el2.querySelector(".al-chart-bell-price");
        if (!price) {
          price = document.createElement("span");
          price.className = "al-chart-bell-price";
          el2.append(price);
        }
        if (price.textContent !== t.priceText) price.textContent = t.priceText;
        el2.title = `Price alert at ${t.priceText}`;
        el2.setAttribute("aria-label", `Price alert at ${t.priceText}`);
      }
      el2.style.transform = `translate(${Math.round(t.x)}px, ${Math.round(t.y - el2.offsetHeight / 2)}px)`;
    }
    for (const [key, el2] of alertBadges) if (!live.has(key)) {
      el2.remove();
      alertBadges.delete(key);
    }
    if (targets.length) alertBadgeFrame = requestAnimationFrame(paintAlertBadges);
  }
  var scheduleAlertBadges = () => {
    if (!alertBadgeFrame) alertBadgeFrame = requestAnimationFrame(paintAlertBadges);
  };
  var drawingAlertIdsOf = (drawingId, symbol = state.sym) => pendingAlerts().filter((a) => isDrawingAlert(a) && a.drawingId === drawingId && a.s === symbol).map((a) => a.id);
  function toggleDrawingAlertById(drawingId) {
    const ids = drawingAlertIdsOf(drawingId);
    if (!ids.length) return { ok: false, error: "No alert on this drawing." };
    const removed = removeAlerts(ids);
    if (!removed.ok) {
      showAlertToast(removed.error);
      return removed;
    }
    renderAlertLines();
    renderAlertPanel();
    showAlertToast(ids.length > 1 ? "Alerts deleted" : "Alert deleted");
    return { ok: true, active: false };
  }
  function toggleDrawingAlert(drawing) {
    if (!drawing || !isDrawingAlertable(drawing)) {
      const error = "This drawing cannot trigger alerts.";
      showAlertToast(error);
      return { ok: false, error };
    }
    if (drawingAlertIdsOf(drawing.id).length) return toggleDrawingAlertById(drawing.id);
    if (PANE) {
      const error = "Create drawing alerts from the main chart.";
      showAlertToast(error);
      return { ok: false, error };
    }
    const condition = drawingAlertConditions(drawing.type)[0]?.id;
    const stored = alertableDrawings(state.sym).find((d2) => d2.id === drawing.id);
    if (!condition || !stored) {
      const error = "This drawing cannot trigger alerts.";
      showAlertToast(error);
      return { ok: false, error };
    }
    const created = addDrawingAlert(state.sym, stored, condition, { trigger: "once" });
    if (!created.ok) {
      showAlertToast(created.error);
      return created;
    }
    renderAlertLines();
    renderAlertPanel();
    showAlertToast("Alert added");
    return { ok: true, active: true };
  }
  window.toggleDrawingAlert = toggleDrawingAlert;
  window.hasDrawingAlert = (drawing) => !!drawing && drawingAlertIdsOf(drawing.id).length > 0;
  function quickPriceAlertAt(rawPrice, menuSymbol = state.sym) {
    if (menuSymbol !== state.sym) {
      const error = `Chart switched to ${state.sym}; no alert added. Try again.`;
      showAlertToast(error);
      return { ok: false, error };
    }
    const level = parseAlertPrice(Number(rawPrice).toFixed(state.map[state.sym] ? state.map[state.sym].dec : 2));
    const result = addAlert(state.sym, level, { condition: "crossing", trigger: "once", interval: state.tf });
    if (!result.ok) {
      showAlertToast(result.error);
      return result;
    }
    showAlertToast(`Alert added at ${alertPriceText(state.sym, level)}`);
    return result;
  }
  var alertChartHost = $("chart");
  var alertLineHover = null;
  var alertLineHoverTools = null;
  function ensureAlertLineHoverTools() {
    if (alertLineHoverTools) return alertLineHoverTools;
    const tools = document.createElement("div");
    tools.className = "al-chart-line-hover-tools";
    tools.setAttribute("role", "group");
    tools.setAttribute("aria-label", "Active price alert");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "al-chart-line-delete";
    remove.title = "Delete alert";
    remove.setAttribute("aria-label", "Delete alert");
    remove.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" focusable="false"><path d="M3.5 4.5h9M6 4.5V3h4v1.5m1.5 0-.5 8h-6l-.5-8M6.5 6.5v4m3-4v4" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    remove.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = alertLineHover && alertLineHover.id;
      if (!id || !state.alerts.some((a) => a.id === id && !a.fired)) return;
      const removed = removeAlert(id);
      if (!removed.ok) {
        showAlertToast(removed.error);
        return;
      }
      alertLineHover = null;
      tools.classList.remove("visible");
      renderAlertLines();
      renderAlertPanel();
      showAlertToast("Alert deleted");
    });
    tools.append(remove);
    alertChartHost.append(tools);
    alertLineHoverTools = tools;
    return tools;
  }
  function hideAlertLineHover() {
    alertLineHover = null;
    if (!alertLineDrag) alertChartHost.style.cursor = "";
    alertLineHoverTools?.classList.remove("visible");
  }
  function updateAlertLineHover(event) {
    if (alertLineDrag || event.target.closest?.(".al-chart-line-hover-tools")) return;
    const touch = event.pointerType === "touch";
    if (touch && event.type === "pointermove") return;
    const level = nearestAlertLine(event.clientY, touch ? 16 : ALERT_LINE_HIT_PX);
    if (!level) {
      hideAlertLineHover();
      return;
    }
    const owner = state.alerts.find((a) => a.id === level.id && !a.fired);
    if (!owner) {
      hideAlertLineHover();
      return;
    }
    alertLineHover = level;
    alertChartHost.style.cursor = "ns-resize";
    const tools = ensureAlertLineHoverTools();
    const rect2 = alertChartHost.getBoundingClientRect();
    const y = series.priceToCoordinate(level.price);
    if (y == null) {
      hideAlertLineHover();
      return;
    }
    const plotWidth = chart && chart.timeScale && chart.timeScale().width ? chart.timeScale().width() : rect2.width;
    tools.style.left = `${Math.round(plotWidth / 2)}px`;
    tools.classList.toggle("touch", touch);
    tools.style.top = `${Math.round(touch ? Math.max(22, Math.min(rect2.height - 22, y)) : y)}px`;
    tools.classList.add("visible");
  }
  function nearestAlertLine(clientY, radius = ALERT_LINE_HIT_PX) {
    if (!series || typeof series.priceToCoordinate !== "function") return null;
    const rect2 = alertChartHost.getBoundingClientRect();
    const yPointer = clientY - rect2.top;
    let nearest = null, distance = radius;
    for (const level of chartAlertLevels()) {
      const y = series.priceToCoordinate(level.price);
      if (y == null) continue;
      const d2 = Math.abs(y - yPointer);
      if (d2 < distance) {
        nearest = level;
        distance = d2;
      }
    }
    return nearest;
  }
  alertChartHost.addEventListener("pointermove", updateAlertLineHover, true);
  alertChartHost.addEventListener("pointerleave", (e) => {
    if (e.pointerType !== "touch") hideAlertLineHover();
  });
  document.addEventListener("pointerdown", (e) => {
    if (!alertLineHoverTools?.contains(e.target)) hideAlertLineHover();
  }, true);
  alertChartHost.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".al-chart-line-hover-tools")) return;
    const level = nearestAlertLine(event.clientY, event.pointerType === "touch" ? 16 : ALERT_LINE_HIT_PX);
    if (!level || event.button !== 0 || alertLineDrag) return;
    event.preventDefault();
    event.stopPropagation();
    alertLineDrag = { pointerId: event.pointerId, id: level.id, field: level.field, price: level.price, startY: event.clientY, moved: false };
    hideAlertLineHover();
    alertChartHost.style.cursor = "ns-resize";
  }, true);
  var ALERT_DRAG_THRESHOLD_PX = 3;
  function moveAlertLineDrag(event) {
    if (!alertLineDrag || event.pointerId !== alertLineDrag.pointerId) return;
    if (!alertLineDrag.moved && Math.abs(event.clientY - alertLineDrag.startY) < (event.pointerType === "touch" ? 8 : ALERT_DRAG_THRESHOLD_PX)) return;
    const raw = series.coordinateToPrice(event.clientY - alertChartHost.getBoundingClientRect().top);
    if (!Number.isFinite(raw) || raw <= 0) return;
    alertLineDrag.moved = true;
    alertLineDrag.price = parseAlertPrice(raw.toFixed(state.map[state.sym] ? state.map[state.sym].dec : 2));
    renderAlertLines();
  }
  function endAlertLineDrag(event) {
    const drag2 = alertLineDrag;
    if (!drag2 || drag2.pointerId !== event.pointerId) return;
    alertLineDrag = null;
    alertChartHost.style.cursor = "";
    if (!drag2.moved && event.type === "pointerup" && event.pointerType === "touch") {
      updateAlertLineHover(event);
      return;
    }
    if (drag2.moved && event.type !== "pointercancel") {
      const result = updateAlertPrice(drag2.id, drag2.price, drag2.field);
      if (!result.ok) showAlertToast(result.error);
    }
    renderAlertLines();
    renderAlertPanel();
  }
  window.addEventListener("pointermove", moveAlertLineDrag);
  window.addEventListener("pointerup", endAlertLineDrag);
  window.addEventListener("pointercancel", endAlertLineDrag);
  alertChartHost.addEventListener("contextmenu", (event) => {
    if (!nearestAlertLine(event.clientY)) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  // src/chart/context-menu.js
  $("cw").addEventListener("contextmenu", (e) => {
    if (e.target.closest("#lg,#iset"))
      return;
    e.preventDefault();
    const p = series.coordinateToPrice(e.clientY - $("chart").getBoundingClientRect().top);
    const items = [];
    items.push(["Reset chart", () => resetChartView()]);
    if (p != null) {
      const t = p.toFixed(state.map[state.sym] ? state.map[state.sym].dec : 2);
      if (p > 0) {
        const menuSymbol = state.sym;
        items.push([`Add alert at ${t}`, () => quickPriceAlertAt(p, menuSymbol)]);
      }
      items.push([`Copy price ${t}`, () => copyText(t)]);
    }
    items.push(["Setting", () => setTimeout(openCandleSet, 0)]);
    showMenu(e.clientX, e.clientY, items);
  });

  // src/chart/plus-button.js
  var PLUS_EDGE_GAP_PX = 1;
  var PLUS_TAP_MAX_MOVE_PX = 8;
  var PLUS_IGNORED_TARGETS = 'button, input, select, textarea, [role="dialog"], [role="toolbar"], [role="menu"], #lg, #iset, #rpBar, .al-chart-line-hover-tools';
  if (!PANE) {
    let forceCrosshair = function(price, time) {
      if (time == null || typeof chart.setCrosshairPosition !== "function") return;
      chart.setCrosshairPosition(price, time, series);
      crosshairForced = true;
    }, releaseCrosshair = function() {
      if (!crosshairForced) return;
      crosshairForced = false;
      if (typeof chart.clearCrosshairPosition === "function") chart.clearCrosshairPosition();
    }, queueMenuCrosshair = function() {
      if (!menuOpen || menuFrame) return;
      menuFrame = requestAnimationFrame(() => {
        menuFrame = 0;
        if (menuOpen && menuAnchor && !$("ctx").hidden && $("ctx").classList.contains("ctx-compact"))
          forceCrosshair(menuAnchor.price, menuAnchor.time);
      });
    }, showPlusButtonAt = function(event) {
      if (phone.matches) return;
      const rect2 = chartHost.getBoundingClientRect();
      const x = event.clientX - rect2.left, y = event.clientY - rect2.top;
      const plotRight = rect2.width - chart.priceScale("right").width();
      if (x < 0 || x > plotRight || y < 0 || y > mainPaneHeight()) {
        hidePlusButton();
        return;
      }
      const price = series.coordinateToPrice(y);
      if (price == null || !Number.isFinite(price) || price <= 0) {
        hidePlusButton();
        return;
      }
      target = { price, symbol: state.sym, time: chart.timeScale().coordinateToTime(x) ?? lastCrosshairTime ?? state.data[state.data.length - 1]?.time };
      if (event.pointerType !== "mouse") forceCrosshair(price, target.time);
      plusButton.style.right = Math.round(rect2.width - plotRight + PLUS_EDGE_GAP_PX) + "px";
      plusButton.hidden = false;
      plusButton.style.top = Math.round(y - plusButton.offsetHeight / 2) + "px";
      plusButton.title = `Line or alarm at ${priceText(price)}`;
      plusButton.setAttribute("aria-label", plusButton.title);
      plusButton.hidden = false;
    }, addHorizontalLine = function(price) {
      const ctl = drawingsController();
      if (!ctl || !ctl.placeSinglePointAtPrice("hline", price)) log.warn("plus-button", new Error("horizontal line was not created"));
    };
    const chartHost = $("chart");
    const plusButton = document.createElement("button");
    plusButton.id = "chartPlus";
    plusButton.type = "button";
    plusButton.hidden = true;
    plusButton.setAttribute("aria-haspopup", "menu");
    plusButton.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false"><path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    chartHost.append(plusButton);
    let target = null;
    const drawingsController = () => window.DR && window.DR.ctl || null;
    const priceText = (price) => price.toFixed(state.map[state.sym] ? state.map[state.sym].dec : 2);
    let lastCrosshairTime = null;
    let crosshairForced = false;
    let menuOpen = false, menuAnchor = null, menuFrame = 0;
    chart.subscribeCrosshairMove((param) => {
      if (param && param.time != null) lastCrosshairTime = param.time;
      else queueMenuCrosshair();
    });
    $("ctx").addEventListener("mouseenter", queueMenuCrosshair);
    $("ctx").addEventListener("pointermove", queueMenuCrosshair);
    const hidePlusButton = () => {
      plusButton.hidden = true;
      target = null;
      if (!menuOpen) releaseCrosshair();
    };
    appState.subscribe("sym", () => {
      if (menuOpen) $("ctx").hidden = true;
      menuOpen = false;
      lastCrosshairTime = null;
      touchStart = null;
      hidePlusButton();
    });
    new MutationObserver(() => {
      if (!$("ctx").hidden && $("ctx").classList.contains("ctx-compact")) return;
      menuAnchor = null;
      menuOpen = false;
      releaseCrosshair();
    }).observe($("ctx"), { attributes: true, attributeFilter: ["hidden", "class"] });
    const drawingsBusy = () => {
      const ctl = drawingsController();
      return !!ctl && !!(ctl.tool || ctl.draft || ctl.gesture || ctl.mode === "eraser");
    };
    const mainPaneHeight = () => {
      const pane = typeof chart.panes === "function" ? chart.panes()[0] : null;
      return pane && typeof pane.getHeight === "function" ? pane.getHeight() : Infinity;
    };
    const phone = matchMedia("(max-width: 743px), (pointer: coarse) and (max-height: 500px)");
    phone.addEventListener("change", () => {
      if (phone.matches) hidePlusButton();
    });
    $("cw").addEventListener("pointermove", (event) => {
      if (menuOpen) return;
      if (event.pointerType !== "mouse") {
        if (touchStart && event.pointerId === touchStart.id && Math.hypot(event.clientX - touchStart.x, event.clientY - touchStart.y) > PLUS_TAP_MAX_MOVE_PX) touchStart = null;
        return;
      }
      if (event.buttons !== 0 || drawingsBusy()) {
        hidePlusButton();
        return;
      }
      if (event.target === plusButton || plusButton.contains(event.target)) return;
      if (event.target.closest(PLUS_IGNORED_TARGETS)) {
        hidePlusButton();
        return;
      }
      showPlusButtonAt(event);
    });
    let touchStart = null;
    $("cw").addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse") return;
      if (plusButton.contains(event.target)) return;
      touchStart = event.isPrimary ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
      hidePlusButton();
    });
    $("cw").addEventListener("pointerup", (event) => {
      if (event.pointerType === "mouse" || !touchStart || event.pointerId !== touchStart.id) return;
      const moved = Math.hypot(event.clientX - touchStart.x, event.clientY - touchStart.y);
      touchStart = null;
      if (moved > PLUS_TAP_MAX_MOVE_PX || drawingsBusy()) return;
      if (event.target.closest(PLUS_IGNORED_TARGETS)) return;
      showPlusButtonAt(event);
    });
    $("cw").addEventListener("pointercancel", () => {
      touchStart = null;
    });
    $("cw").addEventListener("pointerleave", (event) => {
      if (event.pointerType !== "mouse") return;
      if (event.relatedTarget && plusButton.contains(event.relatedTarget)) return;
      hidePlusButton();
    });
    addEventListener("wheel", hidePlusButton, { passive: true });
    addEventListener("blur", hidePlusButton);
    const keepCrosshairOnButton = () => {
      if (target && !crosshairForced) forceCrosshair(target.price, lastCrosshairTime);
    };
    plusButton.addEventListener("mouseenter", () => {
      keepCrosshairOnButton();
      requestAnimationFrame(keepCrosshairOnButton);
    });
    plusButton.addEventListener("mousemove", keepCrosshairOnButton);
    plusButton.addEventListener("mouseleave", () => {
      if (!menuOpen) releaseCrosshair();
    });
    for (const type of ["pointerdown", "mousedown", "dblclick", "contextmenu"])
      plusButton.addEventListener(type, (event) => event.stopPropagation());
    plusButton.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!target || target.symbol !== state.sym) return;
      const { price: rawPrice, symbol } = target;
      const text2 = priceText(rawPrice);
      const price = Number(text2);
      const items = [];
      if (drawingsController()) items.push([`Line at ${text2}`, () => {
        if (symbol === state.sym) addHorizontalLine(price);
      }]);
      items.push([`Alarm at ${text2}`, () => {
        if (symbol === state.sym) quickPriceAlertAt(price, symbol);
      }]);
      if (!items.length) return;
      const box = plusButton.getBoundingClientRect();
      menuAnchor = { price: rawPrice, time: target.time };
      showMenu(box.left, box.bottom + 4, items, { compact: true });
      $("ctx").style.left = Math.max(0, box.right - $("ctx").offsetWidth) + "px";
      menuOpen = true;
      forceCrosshair(menuAnchor.price, menuAnchor.time);
      queueMenuCrosshair();
    });
  }

  // src/ui/toolbar.js
  $("tfs").innerHTML = Object.keys(TFS).map((t) => `<button data-t="${t}" class="${TFS[t] === state.tf ? "on" : ""}">${t}</button>`).join("");
  var btnTf = $("btnTf");
  var tfMenu = $("tfmenu");
  var tfName = () => Object.keys(TFS).find((k) => TFS[k] === state.tf) || state.tf;
  function syncTfUi() {
    const n = tfName();
    [...$("tfs").children].forEach((b) => b.classList.toggle("on", b.dataset.t === n));
    btnTf.setAttribute("aria-label", `Timeframe: ${n}`);
    btnTf.title = `Timeframe: ${n}`;
    btnTf.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/></svg>';
    tfMenu.innerHTML = Object.keys(TFS).map((t) => `<button type="button" role="menuitemradio" data-t="${t}" aria-checked="${t === n}" class="${t === n ? "on" : ""}">${t}</button>`).join("");
  }
  function closeTfMenu() {
    tfMenu.hidden = true;
    btnTf.setAttribute("aria-expanded", "false");
  }
  function pickTf(t) {
    if (!t || TFS[t] === state.tf) return;
    state.tf = TFS[t];
    if (!PANE)
      store.set(SAVED_TIMEFRAME_KEY, state.tf);
    syncTfUi();
    $("tfs").querySelector("button.on")?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" });
    appEvents.emit(APP_EVENTS.TIMEFRAME_CHANGED, { tf: state.tf });
  }
  $("tfs").onclick = (e) => pickTf(e.target.dataset.t);
  tfMenu.onclick = (e) => {
    const b = e.target.closest("button[data-t]");
    if (!b) return;
    closeTfMenu();
    pickTf(b.dataset.t);
  };
  btnTf.onclick = (e) => {
    e.stopPropagation();
    if (!tfMenu.hidden) return closeTfMenu();
    const r = btnTf.getBoundingClientRect();
    tfMenu.hidden = false;
    tfMenu.style.top = Math.round(r.bottom + 6) + "px";
    tfMenu.style.left = Math.max(6, Math.min(Math.round(r.left), innerWidth - tfMenu.offsetWidth - 6)) + "px";
    btnTf.setAttribute("aria-expanded", "true");
  };
  document.addEventListener("pointerdown", (e) => {
    if (!tfMenu.hidden && !tfMenu.contains(e.target) && !btnTf.contains(e.target)) closeTfMenu();
  }, true);
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeTfMenu();
  });
  addEventListener("resize", closeTfMenu);
  syncTfUi();

  // src/replay/date-picker.js
  function createReplayDatePicker(toast, startFromTime) {
    function tehranToUnix(y, mo, d2, h, mi) {
      const OFF = tzf({ year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
      const off = (ms) => {
        const p = {};
        for (const x of OFF.formatToParts(new Date(ms))) p[x.type] = x.value;
        return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1e3) * 1e3;
      };
      const local = Date.UTC(y, mo - 1, d2, h, mi);
      const utc = local - off(local - off(local));
      return utc + off(utc) === local ? utc / 1e3 : NaN;
    }
    const isoDay = (ms) => {
      const p = {};
      for (const x of tzf({ year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms))) p[x.type] = x.value;
      return `${p.year}-${p.month}-${p.day}`;
    };
    function openDate() {
      const l = state.data[state.data.length - 1];
      if (!l) return;
      $("rpD").max = isoDay(l.time * 1e3);
      if (!$("rpD").value) $("rpD").value = isoDay((l.time - 86400 * 7) * 1e3);
      $("rpDate").hidden = false;
      $("rpD").focus();
    }
    function closeDate() {
      $("rpDate").hidden = true;
    }
    function goDate() {
      const d2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec($("rpD").value), t = /^(\d{2}):(\d{2})$/.exec($("rpT").value || "00:00");
      if (!d2 || !t) {
        toast("Enter a valid date");
        return;
      }
      const time = tehranToUnix(+d2[1], +d2[2], +d2[3], +t[1], +t[2]);
      if (!Number.isFinite(time)) {
        toast("This time does not exist in the chart time zone");
        return;
      }
      closeDate();
      startFromTime(time, 0);
    }
    return { openDate, closeDate, goDate };
  }

  // src/replay/toolbar-position.js
  function bindReplayToolbarPosition() {
    $("rpGrip").addEventListener("pointerdown", (e) => {
      const bar2 = $("rpBar"), cw = $("cw").getBoundingClientRect(), r = bar2.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      bar2.style.cssText += `;left:${r.left - cw.left}px;top:${r.top - cw.top}px;bottom:auto;transform:none`;
      const mv = (ev) => {
        bar2.style.left = clamp(ev.clientX - dx - cw.left, 0, Math.max(0, cw.width - r.width)) + "px";
        bar2.style.top = clamp(ev.clientY - dy - cw.top, 0, Math.max(0, cw.height - r.height)) + "px";
      };
      const up = () => {
        removeEventListener("pointermove", mv);
        removeEventListener("pointerup", up);
        removeEventListener("pointercancel", up);
      };
      addEventListener("pointermove", mv);
      addEventListener("pointerup", up);
      addEventListener("pointercancel", up);
      e.preventDefault();
    });
    $("rpGrip").addEventListener("keydown", (e) => {
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!dir) return;
      e.preventDefault();
      e.stopPropagation();
      const bar2 = $("rpBar"), cw = $("cw").getBoundingClientRect(), r = bar2.getBoundingClientRect(), step = e.shiftKey ? 64 : 16;
      bar2.style.cssText += ";bottom:auto;transform:none";
      bar2.style.left = clamp(r.left - cw.left + dir[0] * step, 0, Math.max(0, cw.width - r.width)) + "px";
      bar2.style.top = clamp(r.top - cw.top + dir[1] * step, 0, Math.max(0, cw.height - r.height)) + "px";
    });
    addEventListener("resize", () => {
      const bar2 = $("rpBar");
      if (!bar2.style.left || bar2.hidden) return;
      const cw = $("cw").getBoundingClientRect(), r = bar2.getBoundingClientRect();
      bar2.style.left = clamp(r.left - cw.left, 0, Math.max(0, cw.width - r.width)) + "px";
      bar2.style.top = clamp(r.top - cw.top, 0, Math.max(0, cw.height - r.height)) + "px";
    });
  }

  // src/replay/replay.js
  var RP = (function() {
    const SPEEDS = [10, 7, 5, 3, 1, 0.5, 0.3, 0.1];
    const SUB = 4;
    let mode2 = "off";
    let arr = [], ai = 0, ph = 0, cutT = 0;
    let pending2 = null;
    let playing = false, timer = 0, feeding = false, rePickFrom = null, hoverIdx = -1, hoverY = 0, toastT = 0;
    let speed = +store.get(KEYS.rpSpeed, 3);
    if (!SPEEDS.includes(speed)) speed = 3;
    const ICON = {
      play: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4.2v11.6L16 10z"/></svg>',
      pause: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 4h3.2v12H5.5zM11.3 4h3.2v12h-3.2z"/></svg>'
    };
    const stepSec = () => (TFMS[state.tf] || 6e4) / 1e3;
    const endOf = (b) => {
      if (state.tf === "1M") {
        const d2 = new Date(b.time * 1e3);
        return Date.UTC(d2.getUTCFullYear(), d2.getUTCMonth() + 1, 1) / 1e3;
      }
      return b.time + stepSec();
    };
    function idxBefore(T) {
      let lo = 0, hi = state.data.length - 1, r = -1;
      while (lo <= hi) {
        const m = lo + hi >> 1;
        if (state.data[m].time < T) {
          r = m;
          lo = m + 1;
        } else hi = m - 1;
      }
      return r;
    }
    function toast(msg) {
      const t = $("rpToast");
      t.textContent = msg;
      t.hidden = false;
      clearTimeout(toastT);
      toastT = setTimeout(() => {
        t.hidden = true;
      }, 3200);
    }
    function redraw() {
      const ts = chart.timeScale(), rg = ts.getVisibleLogicalRange();
      validatePriceScaleForData();
      setBars(state.data);
      syncFut();
      features.indicators && features.indicators.full();
      if (rg) ts.setVisibleLogicalRange(rg);
    }
    function showBar(idx) {
      const ts = chart.timeScale(), rg = ts.getVisibleLogicalRange(), span = rg ? Math.max(60, rg.to - rg.from) : 120;
      ts.setVisibleLogicalRange({ from: idx - span * 0.7, to: idx + span * 0.3 });
    }
    function setCut() {
      const l = state.data[state.data.length - 1];
      cutT = l ? ph > 0 ? l.time : endOf(l) : 0;
    }
    function ui() {
      const shown = mode2 !== "off" || !!pending2, act = mode2 === "active";
      $("rpBar").hidden = !shown;
      const b = $("btnReplay");
      b.setAttribute("aria-pressed", String(shown));
      b.classList.toggle("on", shown);
      $("rpPlay").disabled = $("rpStep").disabled = !act;
      $("rpPlay").innerHTML = playing ? ICON.pause : ICON.play;
      $("rpPlay").title = playing ? "Pause (Shift+\u2193)" : "Play (Shift+\u2193)";
      $("rpPlay").setAttribute("aria-label", playing ? "Pause" : "Play");
      $("rpSpeed").value = String(speed);
      $("rpSel").classList.toggle("on", mode2 === "pick");
      const selLabel = mode2 === "pick" ? "Click a bar on the chart\u2026" : "Select starting point";
      $("rpSel").title = selLabel;
      $("rpSel").setAttribute("aria-label", selLabel);
    }
    function idxAtX(x) {
      const l = chart.timeScale().coordinateToLogical(x);
      return l == null ? -1 : clamp(Math.round(l), 0, Math.max(0, state.data.length - 2));
    }
    function placeCut() {
      const cut = $("rpCut"), dim = $("rpDim");
      const x = mode2 === "pick" && hoverIdx >= 0 && state.data.length > 1 ? chart.timeScale().logicalToCoordinate(hoverIdx) : null;
      if (x == null) {
        cut.hidden = dim.hidden = true;
        return;
      }
      const cwRect = $("cw").getBoundingClientRect(), chartRect = $("chart").getBoundingClientRect();
      const left = Math.round(chartRect.left - cwRect.left + x);
      const chartBottomInset = Math.max(0, Math.round(cwRect.bottom - chartRect.bottom));
      const th = chart.timeScale().height && chart.timeScale().height() || 28;
      const bottom = th + chartBottomInset;
      cut.hidden = dim.hidden = false;
      cut.style.left = left + "px";
      cut.style.bottom = bottom + "px";
      cut.style.setProperty("--y", Math.round(chartRect.top - cwRect.top + hoverY) + "px");
      dim.style.left = left + "px";
      dim.style.right = chart.priceScale("right").width() + "px";
      dim.style.bottom = bottom + "px";
    }
    function setPick(on) {
      $("cw").classList.toggle("rp-pick", on);
      if (!on) {
        hoverIdx = -1;
        placeCut();
      }
    }
    function enterPick() {
      if (state.data.length < 2) {
        toast("Chart is still loading");
        return;
      }
      stopPlay();
      if (mode2 === "active") {
        rePickFrom = cutT;
        fullView();
      } else rePickFrom = null;
      mode2 = "pick";
      setPick(true);
      ui();
    }
    function cancelPick() {
      if (mode2 !== "pick") return;
      setPick(false);
      const T = rePickFrom;
      rePickFrom = null;
      if (T != null && state.data.length > 1) {
        mode2 = "off";
        startAt(Math.max(0, idxBefore(T)), true);
      } else exit();
    }
    chart.subscribeCrosshairMove((p) => {
      if (mode2 !== "pick") return;
      if (!p.point) hoverIdx = -1;
      else {
        hoverIdx = idxAtX(p.point.x);
        hoverY = p.point.y;
      }
      placeCut();
    });
    const updatePickPointer = (event) => {
      if (mode2 !== "pick") return;
      const rect2 = $("chart").getBoundingClientRect();
      const x = event.clientX - rect2.left, y = event.clientY - rect2.top;
      if (x < 0 || x > chart.timeScale().width() || y < 0 || y > rect2.height - chart.timeScale().height()) {
        hoverIdx = -1;
      } else {
        hoverIdx = idxAtX(x);
        hoverY = y;
      }
      placeCut();
    };
    $("chart").addEventListener("pointermove", updatePickPointer, { passive: true });
    $("chart").addEventListener("pointerdown", updatePickPointer, { passive: true });
    $("chart").addEventListener("pointerleave", () => {
      if (mode2 === "pick") {
        hoverIdx = -1;
        placeCut();
      }
    }, { passive: true });
    chart.subscribeClick((p) => {
      if (mode2 !== "pick" || !p.point) return;
      const idx = idxAtX(p.point.x);
      if (idx < 0) return;
      rePickFrom = null;
      setPick(false);
      startAt(idx, true);
      const rg = chart.timeScale().getVisibleLogicalRange();
      if (!rg || idx < rg.from || idx > rg.to) showBar(idx);
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      if (mode2 === "pick") placeCut();
    });
    function startAt(idx, draw) {
      idx = Math.min(idx, state.data.length - 2);
      if (idx < 0) {
        toast("Not enough candles to start a replay here");
        return false;
      }
      stopPlay();
      arr = state.data.slice(idx + 1);
      ai = 0;
      ph = 0;
      state.data = state.data.slice(0, idx + 1);
      mode2 = "active";
      pending2 = null;
      setCut();
      setPick(false);
      ui();
      if (draw) redraw();
      return true;
    }
    function restore() {
      stopPlay();
      if (mode2 !== "active" || !arr.length) return false;
      const base = state.data.length - ai - (ph > 0 ? 1 : 0);
      state.data = state.data.slice(0, Math.max(0, base)).concat(arr);
      arr = [];
      ai = 0;
      ph = 0;
      return true;
    }
    function fullView() {
      if (restore()) redraw();
    }
    function exit() {
      const was = mode2 === "active";
      stopPlay();
      closeDate();
      setPick(false);
      if (was) restore();
      pending2 = null;
      rePickFrom = null;
      mode2 = "off";
      ui();
      if (was && state.data.length) {
        setBars(state.data);
        syncFut();
        const l = state.data[state.data.length - 1];
        state.lastClose = l.close;
        state.lastUp = l.close >= l.open;
        state.closeAt = l.T ? l.T + 1 : l.time * 1e3 + (TFMS[state.tf] || 0);
        validatePriceScaleForData();
        features.indicators && features.indicators.full();
        fitSoon();
        catchUp(true);
      }
    }
    const path = (t) => t.close >= t.open ? [t.open, t.low, t.high, t.close] : [t.open, t.high, t.low, t.close];
    function partial(t, k) {
      const P = path(t).slice(0, k);
      return { time: t.time, open: t.open, high: Math.max(...P), low: Math.min(...P), close: P[k - 1], v: (t.v || 0) * k / SUB };
    }
    function feed(b) {
      feeding = true;
      try {
        applyBar(b);
      } finally {
        feeding = false;
      }
    }
    function tickOnce() {
      if (mode2 !== "active") return false;
      if (ai >= arr.length) {
        toast("Reached the latest candle");
        return false;
      }
      const t = arr[ai], k = ph + 1;
      feed(k >= SUB ? t : partial(t, k));
      if (k >= SUB) {
        ai++;
        ph = 0;
      } else ph = k;
      setCut();
      features.indicators && features.indicators.tick();
      return true;
    }
    function stepBar() {
      stopPlay();
      if (mode2 !== "active") return;
      ph = SUB - 1;
      tickOnce();
    }
    function back() {
      if (mode2 !== "active") return;
      stopPlay();
      if (ph > 0) {
        state.data.pop();
        ph = 0;
      } else if (ai > 0) {
        state.data.pop();
        ai--;
      } else {
        toast("This is where the replay started");
        return;
      }
      setCut();
      redraw();
    }
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!playing) return;
        if (!tickOnce()) {
          stopPlay();
          return;
        }
        schedule();
      }, 1e3 / speed);
    }
    function play() {
      if (mode2 !== "active" || playing) return;
      if (ai >= arr.length) {
        toast("Reached the latest candle");
        return;
      }
      playing = true;
      ui();
      schedule();
    }
    function stopPlay() {
      if (playing || timer) {
        playing = false;
        clearTimeout(timer);
        timer = 0;
        ui();
      }
    }
    const togglePlay = () => playing ? stopPlay() : play();
    function live(b) {
      const tail = arr[arr.length - 1];
      if (!tail) return;
      if (b.time === tail.time) arr[arr.length - 1] = b;
      else if (b.time > tail.time && b.time - tail.time <= stepSec() * 1.6) arr.push(b);
    }
    async function ensureBack(T, cap) {
      if (!state.data.length || state.data[0].time <= T || state.noMore) return true;
      const my = state.tok;
      let first = state.data[0].time, add = [], n = 0, ok = true;
      state.loadingOld = true;
      $("ld").style.display = "block";
      try {
        while (first > T && !state.noMore && n++ < (cap || 30)) {
          const k = await getJ(EXCHANGE.klinesUrl({ symbol: state.sym, interval: state.tf, limit: 1500, endTime: first * 1e3 - 1 }), state.ctl && state.ctl.signal);
          if (my !== state.tok) return false;
          if (!Array.isArray(k)) throw new Error("Unexpected klines response");
          if (k.length < 1500) state.noMore = true;
          if (!k.length) break;
          add = k.map(candle).concat(add);
          first = add[0].time;
        }
      } catch (err) {
        ok = false;
        log.warn("replay-load-older", err);
      } finally {
        if (my === state.tok) {
          state.loadingOld = false;
          $("ld").style.display = "none";
        }
      }
      if (my !== state.tok) return false;
      if (add.length) state.data = add.concat(state.data);
      if (!ok) toast("Couldn't load older candles");
      return ok;
    }
    async function startFromTime(T, cap) {
      if (state.data.length < 2) return;
      stopPlay();
      if (mode2 === "active") {
        rePickFrom = null;
        fullView();
      }
      mode2 = "pick";
      setPick(false);
      ui();
      if (T >= state.data[state.data.length - 1].time) {
        toast("Choose a date before the latest candle");
        setPick(true);
        return;
      }
      if (T < state.data[0].time) {
        const my = state.tok;
        await ensureBack(T, cap);
        if (my !== state.tok) return;
        if (T !== 0 && state.data[0].time > T) {
          toast("History for the selected date is unavailable");
          setPick(true);
          return;
        }
        if (!state.noMore && state.data[0].time > T && cap) toast(`Loaded the latest ${state.data.length.toLocaleString("en-US")} candles only`);
      }
      const idx = Math.max(0, idxBefore(T));
      if (startAt(idx, true)) showBar(idx);
      else {
        redraw();
      }
    }
    function beforeSwitch() {
      if (mode2 !== "active") return;
      const t = cutT;
      restore();
      mode2 = "off";
      pending2 = { t };
    }
    function afterData() {
      if (mode2 === "active" && !pending2) {
        restore();
        mode2 = "off";
        pending2 = { t: cutT };
      }
      if (!pending2 || !state.data.length) return;
      const p = pending2;
      if (p.t < state.data[0].time && !state.noMore) {
        loadBackThen(p);
        return;
      }
      pending2 = null;
      if (!startAt(Math.max(0, idxBefore(p.t)), false)) exit();
    }
    async function loadBackThen(p) {
      const my = state.tok;
      await ensureBack(p.t, 30);
      if (pending2 !== p || my !== state.tok) return;
      pending2 = null;
      const idx = Math.max(0, idxBefore(p.t));
      if (startAt(idx, true)) showBar(idx);
      else {
        redraw();
        exit();
      }
    }
    const { openDate, closeDate, goDate } = createReplayDatePicker(toast, startFromTime);
    function menuAt(btn, items) {
      const r = btn.getBoundingClientRect();
      showMenu(r.left, r.bottom + 4, items);
    }
    $("btnReplay").onclick = () => {
      if (mode2 === "off" && !pending2) {
        $("rpBar").style.cssText = "";
        enterPick();
      } else exit();
    };
    $("rpSel").onclick = () => menuAt($("rpSel"), [
      ["Select bar", () => enterPick()],
      ["Select date\u2026", openDate],
      ["First available date", () => startFromTime(0, 40)],
      ["Random bar", startAtRandom]
    ]);
    function startAtRandom() {
      if (state.data.length < 2) return;
      stopPlay();
      if (mode2 === "active") {
        rePickFrom = null;
        fullView();
      }
      mode2 = "pick";
      setPick(false);
      const lo = Math.min(50, state.data.length - 2), idx = lo + Math.floor(Math.random() * (state.data.length - 1 - lo));
      if (startAt(idx, true)) showBar(idx);
    }
    $("rpPlay").onclick = togglePlay;
    $("rpStep").onclick = stepBar;
    $("rpSpeed").innerHTML = SPEEDS.map((s) => `<option value="${s}">${s}\xD7</option>`).join("");
    $("rpSpeed").onchange = (e) => {
      speed = Number(e.target.value);
      store.set(KEYS.rpSpeed, speed);
      ui();
      if (playing) schedule();
    };
    $("rpExit").onclick = () => {
      exit();
      $("btnReplay").focus();
    };
    $("rpDateGo").onclick = goDate;
    document.addEventListener("pointerdown", (e) => {
      if (!$("rpDate").hidden && !$("rpDate").contains(e.target)) closeDate();
    }, true);
    $("rpDateX").onclick = closeDate;
    $("rpDate").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        goDate();
      } else if (e.key === "Escape") closeDate();
    });
    document.addEventListener("keydown", (e) => {
      if (mode2 === "off" || isTypingTarget(e.target)) return;
      if (e.key === "Escape" && mode2 === "pick") {
        cancelPick();
        return;
      }
      if (!e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        stepBar();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        back();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        togglePlay();
      }
    }, true);
    bindReplayToolbarPosition();
    ui();
    return {
      on: () => mode2 === "active",
      /* applyBar hook: real-time candles are parked while a replay runs */
      intercept(b) {
        if (mode2 !== "active" || feeding) return false;
        live(b);
        return true;
      },
      beforeSwitch,
      afterData
    };
  })();
  features.replay = RP;

  // src/watchlist/drag-drop.js
  $("list").addEventListener("pointerdown", (e) => {
    if (state.dg || e.button || e.pointerType === "mouse" && e.buttons !== 1)
      return;
    const r = e.target.closest(".row");
    if (!r || e.target.closest(".fl,input,.sc,.nm,.p,.c")) return;
    const isSection = r.classList.contains("sec");
    if (!isSection && !r.dataset.s) return;
    state.dg = { kind: isSection ? "section" : "coin", sec: isSection ? r.dataset.sec : "", s: isSection ? "" : r.dataset.s, x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY, id: e.pointerId, on: false, touch: e.pointerType === "touch", slot: -1, t: 0, raf: 0, dy: 0, g: null };
    if (state.dg.touch)
      state.dg.t = setTimeout(() => {
        if (state.dg && !state.dg.on)
          dgStart();
      }, 320);
    document.addEventListener("pointermove", dgMove);
    document.addEventListener("pointerup", dgEnd);
    document.addEventListener("pointercancel", dgEnd);
  });
  function dgMove(e) {
    if (!state.dg || e.pointerId !== state.dg.id)
      return;
    state.dg.px = e.clientX;
    state.dg.py = e.clientY;
    if (state.dg.on)
      return;
    if (Math.hypot(state.dg.px - state.dg.x, state.dg.py - state.dg.y) > (state.dg.touch ? 10 : 5)) {
      if (state.dg.touch)
        dgStop(false);
      else
        dgStart();
    }
  }
  function dgStart() {
    const d2 = state.dg, row = d2.kind === "section" ? $("in").querySelector(`[data-sec="${d2.sec}"]`) : $("in").querySelector(`[data-s="${d2.s}"]`);
    if (!row) {
      dgStop(false);
      return;
    }
    d2.on = true;
    if (d2.kind === "coin") state.dragS = d2.s;
    const rc = row.getBoundingClientRect(), g2 = row.cloneNode(true);
    g2.className = "row gh";
    g2.style.width = rc.width + "px";
    g2.style.height = rc.height + "px";
    g2.style.left = rc.left + "px";
    d2.dy = d2.y - rc.top;
    d2.g = g2;
    document.body.appendChild(g2);
    row.classList.add("dim");
    document.body.classList.add("dnd");
    try {
      $("list").setPointerCapture(d2.id);
    } catch (err) {
      log.warn("watchlist-drag-drop", err);
    }
    d2.raf = requestAnimationFrame(dgTick);
  }
  function dgUpd() {
    const d2 = state.dg, l = $("list"), rc = l.getBoundingClientRect();
    d2.g.style.transform = `translateY(${d2.py - d2.dy}px)`;
    const out = d2.px < rc.left - 40 || d2.px > rc.right + 40;
    const y = d2.py - d2.dy + ROW / 2 - rc.top + l.scrollTop;
    const s = clamp(Math.round(y / ROW), 0, state.rows.length), pv = state.rows[s - 1], nx = state.rows[s];
    d2.slot = out ? -1 : s;
    const dl = $("dl");
    dl.hidden = out || d2.kind === "coin" && !!(pv && pv.s === d2.s || nx && nx.s === d2.s);
    if (!dl.hidden)
      dl.style.transform = `translateY(${s * ROW}px)`;
  }
  function dgTick() {
    const d2 = state.dg;
    if (!d2 || !d2.on)
      return;
    const l = $("list"), rc = l.getBoundingClientRect(), z = 48;
    const v = d2.py < rc.top + z ? -clamp((rc.top + z - d2.py) / z, 0, 1) : d2.py > rc.bottom - z ? clamp((d2.py - rc.bottom + z) / z, 0, 1) : 0;
    if (v && d2.px >= rc.left - 40 && d2.px <= rc.right + 40)
      l.scrollTop += Math.round(v * 16);
    dgUpd();
    d2.raf = requestAnimationFrame(dgTick);
  }
  function dgStop(drop) {
    const d2 = state.dg;
    if (!d2)
      return;
    state.dg = null;
    clearTimeout(d2.t);
    cancelAnimationFrame(d2.raf);
    document.removeEventListener("pointermove", dgMove);
    document.removeEventListener("pointerup", dgEnd);
    document.removeEventListener("pointercancel", dgEnd);
    if (!d2.on)
      return;
    if (drop && d2.slot >= 0) {
      if (d2.kind === "section") dropSection(d2.sec, d2.slot);
      else dropCoin(d2.s, d2.slot);
    }
    d2.g.remove();
    $("dl").hidden = true;
    document.body.classList.remove("dnd");
    state.dragS = "";
    state.noClick = Date.now() + 300;
    state.lastKey = "";
    sched();
  }
  function dgEnd(e) {
    if (!state.dg || e.pointerId !== state.dg.id)
      return;
    if (state.dg.on) {
      state.dg.px = e.clientX;
      state.dg.py = e.clientY;
      dgUpd();
    }
    dgStop(e.type === "pointerup");
  }
  function dropSection(id, slot) {
    if (!state.fullRows.some((x) => x.sec === id)) return;
    const sequence = state.fullRows.filter((x) => x.sec !== id);
    const visibleTarget = state.rows[slot];
    let target;
    if (visibleTarget) {
      target = sequence.findIndex((x) => x.sec ? x.sec === visibleTarget.sec : x.s === visibleTarget.s);
    } else {
      if (slot >= state.rows.length) target = sequence.length;
      else {
        const prev = state.rows[slot - 1];
        target = prev ? sequence.findIndex((x) => x.sec ? x.sec === prev.sec : x.s === prev.s) + 1 : sequence.length;
      }
    }
    if (target < 0) target = sequence.length;
    sequence.splice(target, 0, { sec: id });
    let active = 0;
    for (const item of sequence) {
      if (item.sec) active = item.sec;
      else if (item.s) {
        if (active) state.secOf[item.s] = active;
        else delete state.secOf[item.s];
      }
    }
    state.secs = sequence.filter((x) => x.sec).map((x) => state.secs.find((sec) => sec.id === x.sec)).filter(Boolean);
    saveSecs();
    buildView();
    sched();
  }
  function dropCoin(sy, s) {
    const pv = state.rows[s - 1], nx = state.rows[s];
    if (!state.map[sy] || pv && pv.s === sy || nx && nx.s === sy)
      return;
    const grouped = state.secs.length && !state.query.trim();
    state.ord = sortList(state.all.slice()).map((x) => x.s).filter((x) => x !== sy);
    let g2 = gidOf(sy), anchor = null, before = true;
    if (grouped)
      g2 = !pv ? 0 : pv.sec ? pv.sec : gidOf(pv.s);
    if (nx && nx.s)
      anchor = nx.s;
    else if (pv && pv.s) {
      anchor = pv.s;
      before = false;
    } else if (grouped && pv && pv.sec)
      anchor = state.ord.find((x) => gidOf(x) === g2) || null;
    const i = anchor ? state.ord.indexOf(anchor) : -1;
    if (i < 0)
      state.ord.push(sy);
    else
      state.ord.splice(before ? i : i + 1, 0, sy);
    if (grouped) {
      if (g2)
        state.secOf[sy] = g2;
      else
        delete state.secOf[sy];
      const x = state.secs.find((z) => z.id === g2);
      if (x && x.c)
        x.c = false;
      saveSecs();
    }
    state.sortKey = null;
    reIx();
    store.set(KEYS.ord, state.ord);
    buildView();
    sched();
  }
  document.addEventListener("touchmove", (e) => {
    if (state.dg && state.dg.on && e.cancelable)
      e.preventDefault();
  }, { passive: false });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.dg)
      dgStop(false);
  });
  addEventListener("blur", () => dgStop(false));

  // src/watchlist/columns.js
  var CW0 = [1, 1, 1];
  var CMIN = 52;
  var cr = null;
  if (!state.cw || typeof state.cw !== "object") state.cw = CW0;
  if (!Array.isArray(state.cw) || state.cw.length !== 3 || !state.cw.every((v) => v > 0))
    state.cw = CW0.slice();
  var applyCols = () => state.cw.forEach((v, i) => document.documentElement.style.setProperty("--c" + (i + 1), v + "fr"));
  applyCols();
  $("cols").addEventListener("pointerdown", (e) => {
    const h = e.target.closest(".gr");
    if (!h || e.button)
      return;
    e.preventDefault();
    cr = { i: +h.dataset.i, x: e.clientX, h, ws: [...$("cols").children].slice(2).map((c) => c.getBoundingClientRect().width) };
    try {
      h.setPointerCapture(e.pointerId);
    } catch (err) {
      log.warn("watchlist-columns", err);
    }
    h.classList.add("on");
    document.body.classList.add("crs");
  });
  $("cols").addEventListener("pointermove", (e) => {
    if (!cr)
      return;
    const { i, ws } = cr, tot = ws[i] + ws[i + 1];
    if (tot < 2 * CMIN)
      return;
    const a = clamp(ws[i] + e.clientX - cr.x, CMIN, tot - CMIN);
    state.cw = ws.slice();
    state.cw[i] = a;
    state.cw[i + 1] = tot - a;
    state.cw = state.cw.map((v) => Math.round(v * 10) / 10);
    applyCols();
  });
  var crEnd = () => {
    if (!cr)
      return;
    cr.h.classList.remove("on");
    cr = null;
    document.body.classList.remove("crs");
    store.set(KEYS.cw2, state.cw);
  };
  $("cols").addEventListener("pointerup", crEnd);
  $("cols").addEventListener("pointercancel", crEnd);
  $("cols").addEventListener("dblclick", (e) => {
    if (e.target.closest(".gr")) {
      state.cw = CW0.slice();
      applyCols();
      store.set(KEYS.cw2, state.cw);
    }
  });
  var syncSbw = () => {
    const l = $("list");
    document.documentElement.style.setProperty("--sbw", Math.max(0, l.offsetWidth - l.clientWidth) + "px");
  };
  new ResizeObserver(syncSbw).observe($("list"));
  syncSbw();

  // src/watchlist/panel.js
  var side = $("side");
  var rs = $("rs");
  var sh = store.get(KEYS.sh, 0);
  var drag = false;
  var watchToggle = $("btnWatch");
  var watchHeader = $("hd");
  var watchHidden = store.get(KEYS.watchlistHidden, false);
  function applyWatchlistVisibility() {
    if (watchToggle && watchHeader) {
      if (watchHidden && watchToggle.parentElement !== document.body) document.body.append(watchToggle);
      else if (!watchHidden && watchToggle.parentElement !== watchHeader) watchHeader.append(watchToggle);
    }
    document.body.classList.toggle("watchlist-hidden", watchHidden);
    if (watchToggle) {
      watchToggle.title = (watchHidden ? "Show watchlist" : "Hide watchlist") + " (Alt+W)";
      watchToggle.setAttribute("aria-label", watchHidden ? "Show watchlist" : "Hide watchlist");
      watchToggle.setAttribute("aria-expanded", String(!watchHidden));
      watchToggle.setAttribute("aria-controls", "side");
      watchToggle.setAttribute("aria-pressed", String(!watchHidden));
    }
  }
  function setWatchHidden(h) {
    if (watchHidden === h) return;
    watchHidden = h;
    store.set(KEYS.watchlistHidden, watchHidden);
    const focused = document.activeElement === watchToggle || h && side.contains(document.activeElement);
    applyWatchlistVisibility();
    if (focused) watchToggle?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      sched();
      dispatchEvent(new Event("resize"));
    });
  }
  if (watchToggle) watchToggle.addEventListener("click", () => setWatchHidden(!watchHidden));
  var isPhoneLayout = () => innerWidth <= 743 || matchMedia("(pointer: coarse)").matches && innerHeight <= 500;
  addEventListener("keydown", (e) => {
    if (!isPhoneLayout() && !e.repeat && e.altKey && !e.ctrlKey && !e.metaKey && (e.code === "KeyW" || e.key.toLowerCase() === "w")) {
      e.preventDefault();
      setWatchHidden(!watchHidden);
    }
  });
  applyWatchlistVisibility();
  var narrow = () => innerWidth <= 743;
  var MIN_SIDE_WIDTH = 240;
  function maxSideWidth() {
    return Math.max(MIN_SIDE_WIDTH, Math.floor(innerWidth * 0.7));
  }
  function syncSideValue() {
    if (narrow()) return;
    const w2 = clamp(Math.round(side.getBoundingClientRect().width), MIN_SIDE_WIDTH, maxSideWidth());
    rs.setAttribute("aria-valuemin", String(MIN_SIDE_WIDTH));
    rs.setAttribute("aria-valuemax", String(maxSideWidth()));
    rs.setAttribute("aria-valuenow", String(w2));
    rs.setAttribute("aria-valuetext", w2 + " pixels");
  }
  rs.addEventListener("keydown", (e) => {
    if (narrow() || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const current2 = side.getBoundingClientRect().width;
    state.sw = e.key === "Home" ? MIN_SIDE_WIDTH : e.key === "End" ? maxSideWidth() : clamp(Math.round(current2) + (e.key === "ArrowLeft" ? 16 : -16), MIN_SIDE_WIDTH, maxSideWidth());
    applySide();
    store.set(KEYS.sw2, state.sw);
    sched();
  });
  if (window.ResizeObserver) new ResizeObserver(syncSideValue).observe(side);
  function applySide() {
    side.style.width = narrow() || !state.sw ? "" : clamp(state.sw, MIN_SIDE_WIDTH, maxSideWidth()) + "px";
    side.style.height = narrow() && sh ? clamp(sh, 160, innerHeight - 200) + "px" : "";
    syncSideValue();
  }
  rs.onpointerdown = (e) => {
    rs.setPointerCapture(e.pointerId);
    drag = true;
    document.body.classList.add("drag");
  };
  rs.onpointermove = (e) => {
    if (!drag)
      return;
    if (narrow())
      sh = innerHeight - e.clientY;
    else {
      state.sw = clamp(innerWidth - e.clientX, MIN_SIDE_WIDTH, maxSideWidth());
    }
    applySide();
  };
  rs.onpointerup = rs.onpointercancel = () => {
    if (!drag)
      return;
    drag = false;
    document.body.classList.remove("drag");
    store.set(KEYS.sw2, state.sw);
    store.set(KEYS.sh, sh);
    sched();
  };
  addEventListener("resize", () => {
    applySide();
    sched();
  });
  applySide();

  // src/data/watchdog.js
  visitInterval(() => {
    checkDay();
    if (document.hidden)
      return;
    const t = Date.now();
    if (!state.wsIdle && !window.mcInactive && state.chartFeedAt && t - state.chartFeedAt > 12e3) {
      const notice = document.getElementById("feedStale");
      if (notice?.hidden) notice.hidden = false;
    }
    if (state.wsSock && state.wsSock.readyState === 1 && t - state.wsLastMsg > 12e3)
      wsReset();
    if (hasPendingRecovery() && !state.wsIdle && state.wsSock?.readyState === 1 || state.skewOk && state.closeAt && t + state.skew > state.closeAt + 1500)
      catchUp();
  }, 1e3);
  visitListener(document, "visibilitychange", () => {
    clearTimeout(state.wsIdleT);
    if (document.hidden) {
      syncWS();
      state.wsIdleT = setTimeout(() => {
        markRecoveryStart();
        state.wsIdle = true;
        syncWS();
      }, 3e4);
      return;
    }
    const wasIdle = state.wsIdle;
    state.wsIdle = false;
    if (!wasIdle && state.wsSock && state.wsSock.readyState === 1 && Date.now() - state.wsLastMsg > 5e3)
      wsReset();
    refresh();
    syncWS();
    catchUp(true);
  });
  visitListener(window, "online", () => {
    refresh(false, true);
    catchUp(true);
  });
  if (!PANE) visitInterval(() => {
    if (document.hidden)
      return;
    const live = state.wsSock && state.wsSock.readyState === 1 && Date.now() - state.wsLastMsg < 12e3;
    if (Date.now() - state.tickerLastRef >= (live ? 6e5 : 6e4))
      refresh(false, true);
  }, 15e3);

  // src/ui/number-typing-only.js
  var STEP_KEYS = /* @__PURE__ */ new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown"]);
  var FALLBACK_STEP = 1;
  var isNumberField = (target) => target instanceof HTMLInputElement && target.type === "number";
  function stepByWheel(field, direction) {
    try {
      direction > 0 ? field.stepUp() : field.stepDown();
    } catch {
      const next = (Number(field.value) || 0) + direction * FALLBACK_STEP;
      const min = field.min === "" ? -Infinity : Number(field.min), max = field.max === "" ? Infinity : Number(field.max);
      field.value = String(Math.min(max, Math.max(min, next)));
    }
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }
  document.addEventListener("wheel", (event) => {
    const field = event.target;
    if (!isNumberField(field) || field.disabled || field.readOnly || event.deltaY === 0 || event.ctrlKey) return;
    event.preventDefault();
    stepByWheel(field, event.deltaY < 0 ? 1 : -1);
  }, { capture: true, passive: false });
  document.addEventListener("keydown", (event) => {
    if (isNumberField(event.target) && STEP_KEYS.has(event.key)) event.preventDefault();
  }, true);

  // src/ui/color-panel-autoclose.js
  var PALETTE_SELECTOR = ".icolor-panel:not([hidden]), .dr-color-panel:not([hidden])";
  function closePalette(panel) {
    panel.hidden = true;
    panel.parentElement?.querySelectorAll('.icolor-toggle[aria-expanded="true"]').forEach((chip) => chip.setAttribute("aria-expanded", "false"));
  }
  document.addEventListener("pointerdown", (event) => {
    for (const panel of document.querySelectorAll(PALETTE_SELECTOR)) {
      const owner = panel.parentElement;
      if (owner?.contains(event.target)) continue;
      closePalette(panel);
    }
  }, true);

  // src/multichart/pane-mode.js
  var paneTries = 0;
  var paneT = 0;
  function paneCopyMap(symbol = state.sym) {
    const host = PaneBridge.host();
    let pm = null;
    try {
      pm = host && host.getMap && host.getMap();
    } catch (err) {
      log.warn("pane-mode", err);
    }
    if (!pm)
      return;
    if (!state.map[symbol] && pm[symbol]) state.map[symbol] = { ...pm[symbol] };
  }
  appEvents.on(APP_EVENTS.PANE_REFRESH, () => {
    paneRefresh();
  });
  var paneSelT = 0;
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
      paneT = setTimeout(paneRefresh, 500);
    return Promise.resolve();
  }
  if (PANE) {
    window.mcInactive = true;
    window.MCP = {
      syncWS,
      receive(frame2, time) {
        state.wsLastMsg = time;
        handleMarketFrame(frame2, time);
      },
      opened(reconnected) {
        if (reconnected && !state.wsIdle) catchUp(true);
      },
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
        paneSelT = setTimeout(() => {
          loadChart();
          syncWS();
        }, kb ? 140 : 0);
      }
    };
    addEventListener("storage", (e) => {
      if (e.key !== SAVED_TIMEFRAME_KEY)
        return;
      const v = store.get(SAVED_TIMEFRAME_KEY, state.tf), name = Object.keys(TFS).find((k) => TFS[k] === v);
      if (name)
        pickTf(name);
    });
    addEventListener("pointerdown", () => {
      try {
        const host = PaneBridge.host();
        host && host.activate(PANE);
      } catch (err) {
        log.warn("pane-mode", err);
      }
    }, true);
  }

  // src/ui/mobile-nav.js
  var mnav = $("mnav");
  if (mnav) {
    let applyMobileView = function() {
      const toolsOn = mTools && mView === "chart";
      document.body.classList.toggle("mview-watch", mView === "watch");
      document.body.classList.toggle("m-tools", toolsOn);
      mnav.querySelectorAll("button").forEach((b) => {
        const k = b.dataset.view, on = k === mView;
        b.classList.toggle("on", on);
        if (on) b.setAttribute("aria-current", "page");
        else b.removeAttribute("aria-current");
      });
      $("drawingToggle").setAttribute("aria-pressed", String(toolsOn));
      requestAnimationFrame(() => appEvents.emit(APP_EVENTS.WATCHLIST_REPAINT));
    };
    let mView = "chart", mTools = store.get(KEYS.mobileTools, false);
    document.getElementById("drawingToggle").onclick = () => {
      mTools = !mTools;
      store.set(KEYS.mobileTools, mTools);
      applyMobileView();
    };
    const mobileNavOn = () => getComputedStyle(mnav).display !== "none";
    mnav.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-view]");
      if (!b)
        return;
      mView = b.dataset.view;
      applyMobileView();
    });
    $("list").addEventListener("click", (e) => {
      if (!mobileNavOn() || Date.now() < state.noClick || e.target.closest(".sec,.fl,.sni"))
        return;
      if (e.target.closest(".row")) {
        mView = "chart";
        applyMobileView();
      }
    });
    const panels = "#iset,.dr-set,#pop,#rpDate,#alertPanel,.al-create-dialog";
    document.addEventListener("pointerdown", (e) => {
      if (!mobileNavOn() || e.button !== 0 || !e.isPrimary || e.target.closest("button,input,select,textarea")) return;
      const head = e.target.closest(".ih,.dr-sh,.st-head,.rp-dh,.al-tabs,.al-create-head");
      const panel = head?.closest(panels);
      if (!panel) return;
      e.preventDefault();
      e.stopPropagation();
      const id = e.pointerId;
      const start = panel.getBoundingClientRect();
      panel.style.removeProperty("--move-x");
      panel.style.removeProperty("--move-y");
      const center = panel.getBoundingClientRect();
      const update = (ev) => {
        if (ev.pointerId !== id) return;
        panel.style.setProperty("--move-x", start.left - center.left + ev.clientX - e.clientX + "px");
        panel.style.setProperty("--move-y", start.top - center.top + ev.clientY - e.clientY + "px");
      };
      update(e);
      panel.setPointerCapture(id);
      panel.addEventListener("pointermove", update);
      panel.addEventListener("lostpointercapture", () => panel.removeEventListener("pointermove", update), { once: true });
    }, true);
    applyMobileView();
  }

  // src/multichart/multichart.js
  var MC = PANE ? null : (() => {
    const LAYOUTS = {
      "1": { n: 1, label: "1 chart", icon: '<rect x="3" y="4" width="14" height="12" rx="1.5"/>' },
      "2v": { n: 2, areas: '"a b"', cols: "1fr 1fr", rows: "1fr", label: "2 charts \xB7 side by side", icon: '<rect x="3" y="4" width="6" height="12" rx="1.2"/><rect x="11" y="4" width="6" height="12" rx="1.2"/>' },
      "2h": { n: 2, areas: '"a" "b"', cols: "1fr", rows: "1fr 1fr", label: "2 charts \xB7 stacked", icon: '<rect x="3" y="4" width="14" height="5.2" rx="1.2"/><rect x="3" y="10.8" width="14" height="5.2" rx="1.2"/>' },
      "3": { n: 3, areas: '"a b" "c c"', cols: "1fr 1fr", rows: "1fr 1fr", label: "3 charts", icon: '<rect x="3" y="4" width="6" height="5.2" rx="1.2"/><rect x="11" y="4" width="6" height="5.2" rx="1.2"/><rect x="3" y="10.8" width="14" height="5.2" rx="1.2"/>' },
      "4": { n: 4, areas: '"a b" "c d"', cols: "1fr 1fr", rows: "1fr 1fr", label: "4 charts", icon: '<rect x="3" y="4" width="6" height="5.2" rx="1.2"/><rect x="11" y="4" width="6" height="5.2" rx="1.2"/><rect x="3" y="10.8" width="6" height="5.2" rx="1.2"/><rect x="11" y="10.8" width="6" height="5.2" rx="1.2"/>' }
    };
    const AREA = ["a", "b", "c", "d"], PANE_COINS = ["ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT", "ADAUSDT"];
    const KEY = KEYS.mcLayout;
    const saved = store.get(KEY, {});
    let id = LAYOUTS[saved.id] ? saved.id : "1", act = Number.isInteger(saved.a) ? saved.a : 0, n = 1;
    const paneStreams = /* @__PURE__ */ new Map();
    let wrap = null, grid = null, cells = [], frames = [], home = null, barUI = null;
    const barFns = /* @__PURE__ */ new Set();
    const btn = $("btnMulti"), menu = $("mcmenu");
    const httpOk = () => /^https?:$/.test(location.protocol);
    const save = () => store.set(KEY, { id, a: act });
    const paneWin = (i) => i ? PaneBridge.windowOf(frames[i]) : window;
    const ready = (i) => {
      const w2 = paneWin(i);
      return !!(w2 && (i ? w2.MCP : true) && w2.DR);
    };
    const activeDR = () => ready(act) ? paneWin(act).DR : null;
    function ensureSym(i) {
      const k = KEYS.chartSelectedSymbol + ".p" + i;
      if (typeof store.get(k, null) === "string")
        return;
      const used = /* @__PURE__ */ new Set([state.sym]);
      for (let j = 1; j < 4; j++) {
        const v = store.get(KEYS.chartSelectedSymbol + ".p" + j, null);
        if (typeof v === "string") used.add(v);
      }
      store.set(k, PANE_COINS.find((c) => !used.has(c)) || "ETHUSDT");
    }
    function createBar() {
      if (barUI || !window.DRX || !window.DR)
        return;
      const forward = (get, own) => new Proxy({}, {
        get(_, k) {
          if (own && k in own)
            return own[k];
          const t = get(), v = t[k];
          return typeof v === "function" ? v.bind(t) : v;
        },
        set(_, k, v) {
          get()[k] = v;
          return true;
        }
      });
      const dr = () => activeDR() || window.DR;
      const ctlP = forward(() => dr().ctl, { hooks: {} });
      const stP = forward(() => dr().store, { on: (f) => {
        barFns.add(f);
        return () => barFns.delete(f);
      } });
      barUI = new DRX.DrawingUI(document.createElement("div"), ctlP, stP);
      barUI.fb.remove();
      barUI.hint.remove();
      barUI.updateFloating = () => {
      };
      const focusSoon = () => setTimeout(focusActive, 0);
      barUI.bar.addEventListener("pointerup", focusSoon, true);
      barUI.fly.addEventListener("pointerup", focusSoon, true);
    }
    function focusActive() {
      const w2 = paneWin(act);
      try {
        w2 && w2.focus();
      } catch (err) {
        log.warn("multichart", err);
      }
    }
    function barChanged(i) {
      if (i !== act)
        return;
      barFns.forEach((f) => {
        try {
          f();
        } catch (err) {
          log.warn("multichart", err);
        }
      });
    }
    function teardown() {
      frames.forEach((f) => f && f.remove());
      paneStreams.clear();
      frames = [];
      cells = [];
      if (wrap) {
        if (barUI) {
          barUI.bar.remove();
          barUI.fly.remove();
          barUI.closeFly();
        }
        home.parent.insertBefore($("cw"), home.next);
        wrap.remove();
        wrap = grid = null;
      }
      document.body.classList.remove("mc-on");
      n = 1;
      act = 0;
      window.mcInactive = false;
      syncWS();
    }
    function build(L) {
      const first = !wrap;
      if (first) {
        const cw = $("cw");
        home = { parent: cw.parentNode, next: cw.nextSibling };
        wrap = document.createElement("div");
        wrap.className = "mc-wrap";
        grid = document.createElement("div");
        grid.className = "mc-grid";
        wrap.appendChild(grid);
        home.parent.insertBefore(wrap, cw);
        const c0 = document.createElement("div");
        c0.className = "mc-cell";
        c0.appendChild(cw);
        cells[0] = c0;
        document.body.classList.add("mc-on");
      }
      n = L.n;
      grid.style.gridTemplateAreas = L.areas;
      grid.style.gridTemplateColumns = L.cols;
      grid.style.gridTemplateRows = L.rows;
      for (let i = 0; i < 4; i++) {
        if (i >= n) {
          if (cells[i]) {
            paneStreams.delete(i);
            cells[i].remove();
            cells[i] = null;
            frames[i] = null;
            syncWS();
          }
          continue;
        }
        if (!cells[i]) {
          ensureSym(i);
          const c = document.createElement("div"), f = document.createElement("iframe");
          c.className = "mc-cell";
          f.className = "mc-frame";
          f.title = "Chart " + (i + 1);
          f.src = location.pathname + "?pane=" + i;
          c.appendChild(f);
          cells[i] = c;
          frames[i] = f;
        }
        cells[i].style.gridArea = AREA[i];
        if (cells[i].parentNode !== grid)
          grid.appendChild(cells[i]);
      }
      cells[0].style.gridArea = AREA[0];
      if (cells[0].parentNode !== grid)
        grid.insertBefore(cells[0], grid.firstChild);
      createBar();
      if (barUI) {
        barUI.host = wrap;
        wrap.append(barUI.bar, barUI.fly);
      }
    }
    function setFlags() {
      for (let i = 0; i < n; i++) {
        const w2 = paneWin(i);
        if (!w2)
          continue;
        const off = n > 1 && i !== act;
        if (w2.mcInactive !== off) {
          w2.mcInactive = off;
          try {
            if (w2 === window) syncWS();
            else w2.MCP?.syncWS();
          } catch (err) {
            log.warn("multichart", err);
          }
        }
      }
    }
    function activate(i) {
      if (!(i >= 0 && i < n))
        i = 0;
      act = i;
      cells.forEach((c, k) => c && c.classList.toggle("mc-act", n > 1 && k === i));
      setFlags();
      if (barUI) {
        barUI.closeFly();
        barUI.refresh();
      }
      save();
      appEvents.emit(APP_EVENTS.WATCHLIST_REPAINT);
    }
    function apply(nid) {
      if (!LAYOUTS[nid])
        nid = "1";
      id = nid;
      const eff = httpOk() ? LAYOUTS[nid] : LAYOUTS["1"];
      if (eff.n === 1) {
        if (wrap) teardown();
      } else {
        build(eff);
        activate(act < eff.n ? act : 0);
        frames.forEach((f, i) => {
          if (f) waitReady(i);
        });
      }
      syncMenu();
      save();
    }
    function waitReady(i, tries = 0) {
      if (ready(i)) {
        setFlags();
        barChanged(i);
        return;
      }
      if (tries < 300 && frames[i])
        setTimeout(() => waitReady(i, tries + 1), 100);
    }
    const svg = (inner, s = 18) => `<svg viewBox="0 0 20 20" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${inner}</svg>`;
    function syncMenu() {
      btn.innerHTML = svg(LAYOUTS[id].icon, 18);
      btn.title = "Multi-chart: " + LAYOUTS[id].label;
      btn.setAttribute("aria-label", "Multi-chart layout: " + LAYOUTS[id].label);
      menu.innerHTML = Object.keys(LAYOUTS).map((k) => `<button type="button" role="menuitemradio" data-l="${k}" aria-checked="${k === id}" class="${k === id ? "on" : ""}">${svg(LAYOUTS[k].icon, 20)}<span>${LAYOUTS[k].label}</span></button>`).join("") + (httpOk() ? "" : '<div class="mc-note">Multi-chart needs the page to be opened over http(s) (a local server or GitHub Pages), not as a file.</div>');
    }
    function closeMenu() {
      menu.hidden = true;
      btn.setAttribute("aria-expanded", "false");
    }
    btn.onclick = (e) => {
      e.stopPropagation();
      if (!menu.hidden)
        return closeMenu();
      const main = $("main"), b = btn.getBoundingClientRect(), m = main.getBoundingClientRect();
      menu.hidden = false;
      menu.style.left = Math.max(8, Math.min(b.left - m.left, main.clientWidth - menu.offsetWidth - 8)) + "px";
      menu.style.top = b.bottom - m.top + 3 + "px";
      btn.setAttribute("aria-expanded", "true");
    };
    menu.onclick = (e) => {
      const b = e.target.closest("button[data-l]");
      if (!b)
        return;
      closeMenu();
      apply(b.dataset.l);
    };
    document.addEventListener("pointerdown", (e) => {
      if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) closeMenu();
    }, true);
    addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeMenu();
    });
    $("bar").addEventListener("click", (e) => {
      const b = e.target.closest("#btnReplay");
      if (!b || n < 2 || act === 0)
        return;
      const w2 = paneWin(act), t = w2 && w2.document.getElementById("btnReplay");
      if (t) {
        e.stopPropagation();
        e.preventDefault();
        t.click();
      }
    }, true);
    $("cw").addEventListener("pointerdown", () => {
      if (n > 1 && act !== 0) activate(0);
    }, true);
    syncMenu();
    if (id !== "1") {
      whenDrawingsReady(() => apply(id));
    }
    return {
      apply,
      activate,
      layout: () => id,
      count: () => n,
      active: () => act,
      paneStreams,
      setPaneStreams(i, names) {
        if (frames[i]) {
          paneStreams.set(i, new Set(names));
          syncWS();
        }
      },
      routeFrame(stream, frame2, time) {
        for (const [i, names] of paneStreams) if (names.has(stream)) {
          try {
            paneWin(i)?.MCP?.receive(frame2, time);
          } catch (err) {
            log.warn("pane-feed", err);
          }
        }
      },
      feedOpened(reconnected) {
        for (const i of paneStreams.keys()) paneWin(i)?.MCP?.opened(reconnected);
      },
      getMap: () => state.map,
      barChanged,
      keysBlocked: () => n > 1 && act !== 0,
      activeSym: () => {
        if (n < 2 || act === 0) return null;
        const w2 = paneWin(act);
        try {
          return w2 && w2.MCP ? w2.MCP.sym() : null;
        } catch (_) {
          return null;
        }
      },
      /* the watchlist picked a coin: for chart 2-4 it goes into that chart's iframe */
      routeSelect(s, kb) {
        if (n < 2 || act === 0)
          return false;
        const w2 = paneWin(act);
        if (!w2 || !w2.MCP)
          return false;
        w2.MCP.setSym(s, kb);
        return true;
      },
      frame: (i) => paneWin(i)
    };
  })();
  window.MC = MC;

  // src/indicators/shared/rsi-core.js
  var RSI_CORE = /* @__PURE__ */ (function() {
    const SOURCES = ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4", "hlcc4"];
    function sourceValue(bar2, source) {
      if (!bar2 || !["open", "high", "low", "close"].every((k) => Number.isFinite(Number(bar2[k])))) return null;
      switch (source) {
        case "open":
          return Number(bar2.open);
        case "high":
          return Number(bar2.high);
        case "low":
          return Number(bar2.low);
        case "hl2":
          return (Number(bar2.high) + Number(bar2.low)) / 2;
        case "hlc3":
          return (Number(bar2.high) + Number(bar2.low) + Number(bar2.close)) / 3;
        case "ohlc4":
          return (Number(bar2.open) + Number(bar2.high) + Number(bar2.low) + Number(bar2.close)) / 4;
        case "hlcc4":
          return (Number(bar2.high) + Number(bar2.low) + 2 * Number(bar2.close)) / 4;
        default:
          return Number(bar2.close);
      }
    }
    const normLen = (length) => Math.max(1, Math.min(500, Math.trunc(Number(length) || 14)));
    const freshState = () => ({ previous: null, gainSum: 0, lossSum: 0, changes: 0, avgGain: null, avgLoss: null });
    function step(st, value, length) {
      if (value == null) {
        Object.assign(st, freshState());
        return null;
      }
      if (st.previous == null) {
        st.previous = value;
        return null;
      }
      const change = value - st.previous;
      st.previous = value;
      const gain = Math.max(change, 0), loss = Math.max(-change, 0);
      if (st.avgGain == null) {
        st.gainSum += gain;
        st.lossSum += loss;
        st.changes++;
        if (st.changes < length) return null;
        st.avgGain = st.gainSum / length;
        st.avgLoss = st.lossSum / length;
      } else {
        st.avgGain = (st.avgGain * (length - 1) + gain) / length;
        st.avgLoss = (st.avgLoss * (length - 1) + loss) / length;
      }
      const rsi = st.avgLoss === 0 ? 100 : st.avgGain === 0 ? 0 : 100 - 100 / (1 + st.avgGain / st.avgLoss);
      return Number.isFinite(rsi) ? Math.max(0, Math.min(100, rsi)) : null;
    }
    function calculate(bars, length = 14, source = "close", snap) {
      length = normLen(length);
      if (!Array.isArray(bars)) return [];
      const ordered = bars.filter((b) => b && Number.isFinite(Number(b.time))).slice().sort((a, b) => Number(a.time) - Number(b.time));
      const unique = ordered.filter((b, i) => i === 0 || Number(b.time) !== Number(ordered[i - 1].time));
      if (unique.length < 2) return [];
      const out = [], st = freshState(), last = unique.length - 1;
      unique.forEach((bar2, i) => {
        if (snap && i === last) {
          snap.state = Object.assign({}, st);
          snap.time = bar2.time;
          snap.n = unique.length;
        }
        const rsi = step(st, sourceValue(bar2, source), length);
        if (rsi != null) out.push({ time: bar2.time, value: rsi });
      });
      return out;
    }
    function tail(snap, bar2, length = 14, source = "close") {
      if (!snap || !snap.state || !bar2 || bar2.time !== snap.time) return null;
      const rsi = step(Object.assign({}, snap.state), sourceValue(bar2, source), normLen(length));
      return rsi == null ? null : { time: bar2.time, value: rsi };
    }
    const MA_TYPES = ["None", "SMA", "SMA + Bollinger Bands", "EMA", "SMMA (RMA)", "WMA", "VWMA"];
    function smooth(type, vals, vols, len, mult) {
      const n = vals.length, ma = new Array(n).fill(NaN), sd = new Array(n).fill(NaN);
      len = normLen(len);
      if (!n || !MA_TYPES.includes(type) || type === "None") return { ma, sd };
      if (type === "EMA") {
        const a = 2 / (len + 1);
        let e = vals[0];
        ma[0] = e;
        for (let i = 1; i < n; i++) {
          e = a * vals[i] + (1 - a) * e;
          ma[i] = e;
        }
      } else if (type === "SMMA (RMA)") {
        let sum = 0, m = NaN;
        for (let i = 0; i < n; i++) {
          if (i < len - 1) {
            sum += vals[i];
            continue;
          }
          if (i === len - 1) {
            sum += vals[i];
            m = sum / len;
          } else m = (m * (len - 1) + vals[i]) / len;
          ma[i] = m;
        }
      } else {
        const mu = Number.isFinite(Number(mult)) ? Number(mult) : 2, den = len * (len + 1) / 2;
        let s = 0, s2 = 0, w2 = 0, pv = 0, vs = 0;
        for (let i = 0; i < n; i++) {
          const v = vals[i], vol = vols ? Number(vols[i]) || 0 : 0;
          if (type === "WMA") {
            if (i < len) {
              s += v;
              w2 += (i + 1) * v;
            } else {
              w2 = w2 - s + len * v;
              s += v - vals[i - len];
            }
            if (i >= len - 1) ma[i] = w2 / den;
          } else if (type === "VWMA") {
            pv += v * vol;
            vs += vol;
            if (i >= len) {
              pv -= vals[i - len] * (vols ? Number(vols[i - len]) || 0 : 0);
              vs -= vols ? Number(vols[i - len]) || 0 : 0;
            }
            if (i >= len - 1 && vs > 0) ma[i] = pv / vs;
          } else {
            s += v;
            s2 += v * v;
            if (i >= len) {
              s -= vals[i - len];
              s2 -= vals[i - len] * vals[i - len];
            }
            if (i >= len - 1) {
              ma[i] = s / len;
              if (type === "SMA + Bollinger Bands") sd[i] = Math.sqrt(Math.max(0, s2 / len - ma[i] * ma[i])) * mu;
            }
          }
        }
      }
      return { ma, sd };
    }
    function divergence(pts2, lows, highs) {
      const L = 5, R = 5, LO = 5, HI = 60, n = pts2.length, v = pts2.map((p) => p.value), bull = [], bear = [];
      let pl = null, ph = null;
      for (let i = L + R; i < n; i++) {
        const c = i - R, x = v[c];
        let isLow = true, isHigh = true;
        for (let k = 1; k <= L; k++) {
          if (v[c - k] < x) isLow = false;
          if (v[c - k] > x) isHigh = false;
        }
        for (let k = 1; k <= R; k++) {
          if (v[c + k] <= x) isLow = false;
          if (v[c + k] >= x) isHigh = false;
        }
        if (isLow) {
          const gap = pl ? i - pl.i - 1 : -1;
          bull.push({ time: pts2[c].time, value: x, cond: !!pl && gap >= LO && gap <= HI && x > pl.rsi && lows[c] < pl.price });
          pl = { i, rsi: x, price: lows[c] };
        }
        if (isHigh) {
          const gap = ph ? i - ph.i - 1 : -1;
          bear.push({ time: pts2[c].time, value: x, cond: !!ph && gap >= LO && gap <= HI && x < ph.rsi && highs[c] > ph.price });
          ph = { i, rsi: x, price: highs[c] };
        }
      }
      return { bull, bear };
    }
    return { calculate, tail, sourceValue, smooth, divergence, MA_TYPES, SOURCES };
  })();

  // src/indicators/shared/ma-base.js
  function makeMAModule(name, def, algo, opts = {}) {
    const { LEN, SRCF, COL, WID, OFFF, LSTY, LSTY_N, colorAlpha, opac, line, fv } = INDKIT;
    const plain = !!opts.plain;
    const SM = ["None", "SMA", "SMA + Bollinger Bands", "EMA", "SMMA (RMA)", "WMA", "VWMA"];
    const hasSm = (p) => !plain && !!p.smType && p.smType !== "None", isBB = (p) => !plain && p.smType === "SMA + Bollinger Bands";
    const SM_SHORT = (t) => t.replace(" (RMA)", "").replace("SMA + Bollinger Bands", "SMA+BB");
    const timeAt = (d2, i) => {
      const n = d2.length;
      if (i < 0 || !n) return null;
      if (i < n) return d2[i].time;
      const k = i - n + 1, last = d2[n - 1].time;
      if (state.tf === "1M") {
        const x = new Date(last * 1e3);
        return Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + k, 1) / 1e3;
      }
      return last + k * (TFMS[state.tf] / 1e3);
    };
    const shift = (d2, pts2, off) => {
      if (!off || !pts2.length) return pts2;
      const out = [];
      let j = 0;
      for (const pt of pts2) {
        while (j < d2.length - 1 && d2[j].time < pt.time) j++;
        const t = timeAt(d2, j + off);
        if (t != null) out.push({ time: t, value: pt.value });
      }
      return out;
    };
    const smooth = (d2, pts2, p) => {
      const none = { mid: [], up: [], lo: [] };
      if (!hasSm(p) || !pts2.length) return none;
      const vol = p.smType === "VWMA" ? new Map(d2.map((b) => [b.time, Number(b.v) || 0])) : null;
      const { ma, sd } = RSI_CORE.smooth(p.smType, pts2.map((x) => x.value), vol ? pts2.map((x) => vol.get(x.time) || 0) : null, p.smLen, p.bbMult);
      const out = { mid: [], up: [], lo: [] };
      for (let i = 0; i < pts2.length; i++) {
        if (!Number.isFinite(ma[i])) continue;
        out.mid.push({ time: pts2[i].time, value: ma[i] });
        if (isBB(p) && Number.isFinite(sd[i])) {
          out.up.push({ time: pts2[i].time, value: ma[i] + sd[i] });
          out.lo.push({ time: pts2[i].time, value: ma[i] - sd[i] });
        }
      }
      return out;
    };
    function makeBandFill(ind) {
      let request = null;
      const view = {
        zOrder: () => "bottom",
        renderer: () => ({
          draw: (target) => target.useMediaCoordinateSpace(({ context: c }) => {
            const fx = ind.fx, p = ind.p, s = ind.s && ind.s[0], ts = chart.timeScale();
            if (!ind.v || !s || !fx || !isBB(p) || p.showBBFill === false || !fx.up.length) return;
            const lm = new Map(fx.lo.map((q) => [q.time, q.value])), pts2 = [];
            for (const q of fx.up) {
              const lv2 = lm.get(q.time), x = ts.timeToCoordinate(q.time), y1 = s.priceToCoordinate(q.value), y2 = lv2 == null ? null : s.priceToCoordinate(lv2);
              if (x != null && y1 != null && y2 != null) pts2.push({ x, y1, y2 });
            }
            if (pts2.length < 2) return;
            c.save();
            c.beginPath();
            pts2.forEach((q, i) => i ? c.lineTo(q.x, q.y1) : c.moveTo(q.x, q.y1));
            for (let i = pts2.length - 1; i >= 0; i--) c.lineTo(pts2[i].x, pts2[i].y2);
            c.closePath();
            c.fillStyle = INDKIT.rgba(p.bbFill || "#4CAF50", opac(p, "bbFill") * 0.1);
            c.fill();
            c.restore();
          })
        })
      };
      return { attached: (a) => {
        request = a.requestUpdate;
      }, detached: () => {
        request = null;
      }, updateAllViews: () => {
      }, paneViews: () => [view], requestUpdate: () => {
        if (request) request();
      } };
    }
    const alerts = [{ id: "priceCross", label: "Price crosses", short: "Price crosses", test: (c) => c.crossPrice(0, "up") || c.crossPrice(0, "down") }];
    const smoothFields = plain ? [] : [
      { k: "smType", l: "Smoothing type", t: "s", o: SM, tab: "inputs" },
      { k: "smLen", l: "Smoothing length", t: "n", min: 1, max: 500, step: 1, tab: "inputs" },
      { k: "bbMult", l: "BB StdDev", t: "n", min: 1e-3, max: 50, step: 0.5, tab: "inputs" }
    ];
    const styleFields = plain ? [COL, WID, { k: "lineStyle", l: "Line style", t: "s", o: LSTY }] : [
      COL,
      WID,
      { k: "lineStyle", l: "Line style", t: "s", o: LSTY },
      { k: "smColor", l: "Smoothing line color", t: "c" },
      { k: "bbColor", l: "Bollinger Bands color", t: "c" },
      { k: "bbFill", l: "Bollinger Bands background", t: "c" },
      { k: "showBBFill", l: "Show Bollinger Bands background", t: "b" }
    ];
    return {
      name,
      alerts,
      /* visual-only settings must not change what an alert sees: the offset moves the plotted line, not the indicator */
      alertPrep: (p) => ({ ...p, off: 0 }),
      fields: plain ? [LEN, SRCF, ...styleFields] : [LEN, SRCF, OFFF, ...smoothFields, ...styleFields],
      defaults: Object.assign(plain ? { lineStyle: "Solid" } : { off: 0, lineStyle: "Solid", smType: "None", smLen: 14, bbMult: 2, smColor: "#FFEB3B", bbColor: "#4CAF50", bbFill: "#4CAF50", showBBFill: true }, def),
      create: (ind) => {
        const s = plain ? [line()] : [line(), line(), line(), line()];
        if (!plain && typeof s[0].attachPrimitive === "function") {
          ind.prim = makeBandFill(ind);
          s[0].attachPrimitive(ind.prim);
        }
        return s;
      },
      clear: (ind) => {
        ind.fx = null;
        if (ind.prim) ind.prim.requestUpdate();
      },
      destroy: (ind) => {
        if (ind.prim) {
          try {
            ind.s[0].detachPrimitive(ind.prim);
          } catch (e) {
          }
          ind.prim = null;
        }
      },
      /* Non-plain variants keep four stable slots: MA, smoothing, upper band and lower band; disabled plots use empty arrays. */
      calc: (d2, p, ind) => {
        d2 = INDKIT.cleanBars(d2);
        const raw = algo.calc(d2, p.len, p.src, ind)[0], sm = smooth(d2, raw, p);
        if (ind) ind.fx = { up: sm.up, lo: sm.lo };
        if (ind && ind.prim) ind.prim.requestUpdate();
        return plain ? [raw] : [shift(d2, raw, p.off), sm.mid, sm.up, sm.lo];
      },
      /* O(1) live update only for the plain line; offset / smoothing recompute (cheap) through calc() */
      /* An invalid newest bar, or a series where calc() dropped bars (stored length differs), falls back to the full calc(). */
      tail: (d2, p, ind) => !plain && (p.off || hasSm(p)) || !algo.tail || !INDKIT.validBar(d2[d2.length - 1]) ? null : algo.tail(d2, p.len, p.src, ind),
      style: (ind) => {
        const p = ind.p, band = isBB(p) && ind.v;
        ind.s[0].applyOptions({ color: colorAlpha(p, "color"), lineWidth: p.w, lineStyle: LSTY_N[p.lineStyle] ?? 0, visible: ind.v });
        if (plain) return;
        ind.s[1].applyOptions({ color: colorAlpha(p, "smColor"), lineWidth: 1, visible: ind.v && hasSm(p) });
        ind.s[2].applyOptions({ color: colorAlpha(p, "bbColor"), lineWidth: 1, visible: band });
        ind.s[3].applyOptions({ color: colorAlpha(p, "bbColor"), lineWidth: 1, visible: band });
        if (ind.prim) ind.prim.requestUpdate();
      },
      label: (ind) => `${name} ${ind.p.len} ${ind.p.src}` + (!plain && ind.p.off ? ` ${ind.p.off}` : "") + (hasSm(ind.p) ? ` ${SM_SHORT(ind.p.smType)} ${ind.p.smLen}` : ""),
      color: (p) => p.color,
      fmt: (ind, g2) => {
        const a = g2(0), b = hasSm(ind.p) ? g2(1) : null, up = isBB(ind.p) ? g2(2) : null, lo = isBB(ind.p) ? g2(3) : null;
        const span = (v, c) => v == null ? "" : ` <span style="color:${c}">${fv(v)}</span>`;
        return (a == null ? "" : fv(a)) + span(b, ind.p.smColor) + span(up, ind.p.bbColor) + span(lo, ind.p.bbColor);
      },
      need: (p) => (algo.warm ? p.len * algo.warm : p.len) + (hasSm(p) ? p.smLen * (/EMA|SMMA/.test(p.smType) ? 12 : 1) : 0)
    };
  }

  // src/indicators/modules/dmi.js
  INDREG.register("dmi", (function() {
    const { WID, colorAlpha, line, readableText } = INDKIT;
    function dmi(d2, L, A) {
      const P = [], M = [], X = [];
      let tr = 0, pS = 0, mS = 0, dxS = 0, adx = 0, dn = 0;
      for (let i = 1; i < d2.length; i++) {
        const b = d2[i], q = d2[i - 1], up = b.high - q.high, dw = q.low - b.low;
        const t = Math.max(b.high - b.low, Math.abs(b.high - q.close), Math.abs(b.low - q.close));
        const pd = up > dw && up > 0 ? up : 0, md = dw > up && dw > 0 ? dw : 0;
        if (i <= L) {
          tr += t;
          pS += pd;
          mS += md;
          if (i < L)
            continue;
          tr /= L;
          pS /= L;
          mS /= L;
        } else {
          tr = (tr * (L - 1) + t) / L;
          pS = (pS * (L - 1) + pd) / L;
          mS = (mS * (L - 1) + md) / L;
        }
        const pl = tr ? 100 * pS / tr : 0, mi = tr ? 100 * mS / tr : 0, sum = pl + mi, dx = 100 * Math.abs(pl - mi) / (sum || 1);
        P.push({ time: b.time, value: pl });
        M.push({ time: b.time, value: mi });
        dn++;
        if (dn <= A) {
          dxS += dx;
          if (dn < A)
            continue;
          adx = dxS / A;
        } else
          adx = (adx * (A - 1) + dx) / A;
        X.push({ time: b.time, value: adx });
      }
      return [P, M, X];
    }
    return {
      name: "DMI",
      osc: true,
      /* DMI series: 0 = +DI, 1 = -DI, 2 = ADX */
      alerts: [
        { id: "diBull", label: "+DI crosses above \u2212DI (bullish trend signal)", short: "+DI crosses above \u2212DI", test: (c) => c.crossSeries(0, 1, "up") },
        { id: "diBear", label: "+DI crosses below \u2212DI (bearish trend signal)", short: "+DI crosses below \u2212DI", test: (c) => c.crossSeries(0, 1, "down") },
        { id: "adxCrossAbove", label: "ADX crosses above a level (trend gains strength)", short: "ADX crosses above level", params: [{ k: "level", l: "ADX level", min: 1, max: 100, step: 1, def: 25 }], test: (c, a) => c.crossLevel(2, a.level, "up") },
        { id: "adxCrossBelow", label: "ADX crosses below a level (trend loses strength)", short: "ADX crosses below level", params: [{ k: "level", l: "ADX level", min: 1, max: 100, step: 1, def: 20 }], test: (c, a) => c.crossLevel(2, a.level, "down") },
        {
          id: "strongUptrend",
          label: "Strong uptrend starts (+DI above \u2212DI and ADX above a level)",
          params: [{ k: "level", l: "ADX level", min: 1, max: 100, step: 1, def: 25 }],
          test: (c, a) => c.now(0) > c.now(1) && c.now(2) > a.level && !(c.before(0) > c.before(1) && c.before(2) > a.level)
        },
        {
          id: "strongDowntrend",
          label: "Strong downtrend starts (\u2212DI above +DI and ADX above a level)",
          params: [{ k: "level", l: "ADX level", min: 1, max: 100, step: 1, def: 25 }],
          test: (c, a) => c.now(1) > c.now(0) && c.now(2) > a.level && !(c.before(1) > c.before(0) && c.before(2) > a.level)
        },
        { id: "adxAbove20", label: "ADX crosses above 20", hidden: true, test: (c) => c.crossLevel(2, 20, "up") }
      ],
      fields: [{ k: "adx", l: "ADX smoothing", t: "n", min: 1, max: 200, step: 1 }, { k: "len", l: "DI length", t: "n", min: 1, max: 200, step: 1 }, WID, { k: "showP", l: "+DI", t: "b" }, { k: "showM", l: "\u2212DI", t: "b" }, { k: "showA", l: "ADX", t: "b" }, { k: "cp", l: "+DI color", t: "c" }, { k: "cm", l: "\u2212DI color", t: "c" }, { k: "ca", l: "ADX color", t: "c" }],
      defaults: { len: 14, adx: 14, w: 1, showP: true, showM: true, showA: true, cp: "#089981", cm: "#F23645", ca: "#2962FF" },
      create: (ind) => {
        const o = { priceScaleId: ind.sid };
        ind.lbs = [0, 1, 2].map(() => {
          const e = document.createElement("div");
          e.className = "olb";
          $("olb").appendChild(e);
          return e;
        });
        return [line(o), line(o), line(o)];
      },
      calc: (d2, p) => dmi(d2, p.len, p.adx),
      style: (ind) => ["cp", "cm", "ca"].forEach((k, i) => ind.s[i].applyOptions({ color: colorAlpha(ind.p, k), lineWidth: ind.p.w, visible: !!ind.v && [ind.p.showP, ind.p.showM, ind.p.showA][i] !== false })),
      label: (ind) => `DMI ${ind.p.adx} ${ind.p.len}`,
      color: (p) => p.cp,
      fmt: (ind, g2) => [0, 1, 2].map((k) => {
        const v = g2(k);
        return `<span style="color:${[ind.p.cp, ind.p.cm, ind.p.ca][k]}">${v == null ? "" : v.toFixed(2)}</span>`;
      }).join(" "),
      need: (p) => (p.len + p.adx) * 4,
      frame(ind, ctx2) {
        const items = [];
        ind.lbs.forEach((e, k) => {
          const visible = [ind.p.showP, ind.p.showM, ind.p.showA][k] !== false;
          const v = ind.v && visible && ind.last ? ind.last[k] : null, y = v == null ? null : ind.s[k].priceToCoordinate(v);
          if (y == null || y < 0 || y > ctx2.H) {
            e.style.display = "none";
            return;
          }
          items.push({ e, k, y, v });
        });
        items.sort((a, b) => a.y - b.y);
        const gap = 18;
        for (let pass = 0; pass < 3; pass++) {
          for (let i = 1; i < items.length; i++) {
            if (items[i].y < items[i - 1].y + gap) items[i].y = items[i - 1].y + gap;
          }
          for (let i = 0; i < items.length; i++) {
            items[i].y = Math.max(0, Math.min(ctx2.H, items[i].y));
          }
          for (let i = items.length - 1; i > 0; i--) {
            if (items[i].y - items[i - 1].y < gap) items[i - 1].y = items[i].y - gap;
          }
        }
        for (const { e, k, y, v } of items) {
          e.style.display = "block";
          e.style.width = ctx2.W;
          const badgeColor = [ind.p.cp, ind.p.cm, ind.p.ca][k];
          e.style.background = badgeColor;
          e.style.color = readableText(badgeColor);
          e.textContent = v.toFixed(2);
          e.style.transform = `translateY(${Math.round(y - 8)}px)`;
        }
      },
      destroy: (ind) => (ind.lbs || []).forEach((e) => e.remove())
    };
  })());

  // src/indicators/modules/ema.js
  INDREG.register("ema", makeMAModule("EMA", { len: 9, src: "close", color: "#2962FF", w: 1 }, {
    warm: 6,
    /* ~6*len candles make the seed's influence negligible */
    /* Resume at the stored absolute-time anchor when present; prepending older candles must not reseed later EMA values. */
    calc(d2, len, s, ind) {
      const n = d2.length, o = new Array(n), a = 2 / (len + 1), { srcv } = INDKIT, ai = INDKIT.anchorAt(ind, d2), idx = Math.min(len * 6, 5e3) - 1;
      let e = 0, prev = NaN, av;
      for (let i = 0; i < n; i++) {
        if (i === n - 1)
          prev = e;
        e = i === ai ? ind.anchor.value : i ? a * srcv(d2[i], s) + (1 - a) * e : srcv(d2[0], s);
        if (i === idx)
          av = e;
        o[i] = { time: d2[i].time, value: e };
      }
      INDKIT.setAnchor(ind, d2, idx, av);
      if (ind) ind.st = { n, prev };
      return [o];
    },
    /* `st.prev` is the EMA immediately before the current forming bar, so repeated live ticks never compound on one another. */
    tail(d2, len, s, ind) {
      const n = d2.length, st = ind && ind.st;
      if (n < 2 || !st || st.n !== n)
        return null;
      const a = 2 / (len + 1);
      return [{ time: d2[n - 1].time, value: a * INDKIT.srcv(d2[n - 1], s) + (1 - a) * st.prev }];
    }
  }));

  // src/indicators/modules/halftrend.js
  INDREG.register("halftrend", (function() {
    const { rgba, opac, colorAlpha, WID, line } = INDKIT;
    const isClosedCandle = (b) => {
      const closeAt = Number.isFinite(b.T) ? b.T : TFMS[state.tf] ? b.time * 1e3 + TFMS[state.tf] - 1 : Infinity;
      return closeAt < Date.now();
    };
    function ht(d2, p, ind, includeForming = false) {
      const n = d2.length, A = Math.max(1, p.amp | 0), L = [], H = [], Lo = [], mk2 = [];
      const maxQ = [], minQ = [];
      let maxHead = 0, minHead = 0, rollHigh = 0, rollLow = 0;
      ind.mk = [];
      if (!n)
        return [L, H, Lo];
      const arrowsThrough = includeForming || isClosedCandle(d2[n - 1]) ? n - 1 : n - 2;
      let trend2 = 0, next = 0, maxLow = d2[0].low, minHigh = d2[0].high, up = NaN, down = NaN, prev = null, atr = NaN, trSum = 0;
      for (let i = 0; i < n; i++) {
        const b = d2[i], pl = i ? d2[i - 1].low : b.low, ph = i ? d2[i - 1].high : b.high;
        const tr = i ? Math.max(b.high - b.low, Math.abs(b.high - d2[i - 1].close), Math.abs(b.low - d2[i - 1].close)) : b.high - b.low;
        if (i < 100) {
          trSum += tr;
          if (i === 99)
            atr = trSum / 100;
        } else
          atr = (atr * 99 + tr) / 100;
        const a2 = atr / 2;
        rollHigh += b.high;
        rollLow += b.low;
        if (i >= A) {
          rollHigh -= d2[i - A].high;
          rollLow -= d2[i - A].low;
        }
        while (maxQ.length > maxHead && d2[maxQ[maxQ.length - 1]].high <= b.high) maxQ.pop();
        while (minQ.length > minHead && d2[minQ[minQ.length - 1]].low >= b.low) minQ.pop();
        maxQ.push(i);
        minQ.push(i);
        const first = i - A + 1;
        while (maxQ[maxHead] < first) maxHead++;
        while (minQ[minHead] < first) minHead++;
        if (maxHead > 1024) {
          maxQ.splice(0, maxHead);
          maxHead = 0;
        }
        if (minHead > 1024) {
          minQ.splice(0, minHead);
          minHead = 0;
        }
        const hh = d2[maxQ[maxHead]].high, ll = d2[minQ[minHead]].low;
        const hma = i >= A - 1 ? rollHigh / A : NaN, lma = i >= A - 1 ? rollLow / A : NaN;
        if (next === 1) {
          maxLow = Math.max(ll, maxLow);
          if (hma < maxLow && b.close < pl) {
            trend2 = 1;
            next = 0;
            minHigh = hh;
          }
        } else {
          minHigh = Math.min(hh, minHigh);
          if (lma > minHigh && b.close > ph) {
            trend2 = 0;
            next = 1;
            maxLow = ll;
          }
        }
        let v, buy = false, sell = false;
        if (trend2 === 0) {
          if (prev !== null && prev !== 0) {
            up = down;
            buy = true;
          } else
            up = isNaN(up) ? maxLow : Math.max(maxLow, up);
          v = up;
        } else {
          if (prev !== null && prev !== 1) {
            down = up;
            sell = true;
          } else
            down = isNaN(down) ? minHigh : Math.min(minHigh, down);
          v = down;
        }
        prev = trend2;
        const key = trend2 === 0 ? "up" : "dn", col = colorAlpha(p, key), dev = p.dev * a2;
        L.push({ time: b.time, value: v, color: col });
        if (!isNaN(dev)) {
          H.push({ time: b.time, value: v + dev });
          Lo.push({ time: b.time, value: v - dev });
        }
        if (!isNaN(a2) && i <= arrowsThrough) {
          if (buy)
            mk2.push({ time: b.time, position: "belowBar", color: colorAlpha(p, "up"), shape: "arrowUp", text: "Buy" });
          if (sell)
            mk2.push({ time: b.time, position: "aboveBar", color: colorAlpha(p, "dn"), shape: "arrowDown", text: "Sell" });
        }
      }
      ind.mk = p.ar ? mk2 : [];
      ind.fx = { L, H, Lo };
      return [L, H, Lo];
    }
    function makePrimitive(ind) {
      let request = null;
      const ts = () => chart.timeScale();
      const ribbon = (c, line2, band, s, color) => {
        const r = ts().getVisibleRange();
        if (!r || !line2.length || !band.length) return;
        const bm = new Map(band.map((q) => [q.time, q.value])), pts2 = [];
        for (const q of line2) {
          const bv = bm.get(q.time);
          if (bv == null) continue;
          const x = ts().timeToCoordinate(q.time), y1 = s.priceToCoordinate(q.value), y2 = s.priceToCoordinate(bv);
          if (x != null && y1 != null && y2 != null) pts2.push({ x, y1, y2 });
        }
        if (pts2.length < 2) return;
        c.beginPath();
        pts2.forEach((q, i) => i ? c.lineTo(q.x, q.y1) : c.moveTo(q.x, q.y1));
        for (let i = pts2.length - 1; i >= 0; i--) c.lineTo(pts2[i].x, pts2[i].y2);
        c.closePath();
        c.fillStyle = color;
        c.fill();
      };
      const view = {
        zOrder: () => "bottom",
        renderer: () => ({
          draw: (target) => target.useMediaCoordinateSpace(({ context: c }) => {
            const fx = ind.fx, p = ind.p, s = ind.s && ind.s[0];
            if (!ind.v || !p.ch || !fx || !s) return;
            c.save();
            ribbon(c, fx.L, fx.H, s, rgba(p.dn, 0.12 * opac(p, "dn")));
            ribbon(c, fx.L, fx.Lo, s, rgba(p.up, 0.12 * opac(p, "up")));
            c.restore();
          })
        })
      };
      return {
        attached: (params) => {
          request = params.requestUpdate;
        },
        detached: () => {
          request = null;
        },
        updateAllViews: () => {
        },
        paneViews: () => [view],
        requestUpdate: () => {
          if (request) request();
        }
      };
    }
    return {
      name: "HalfTrend",
      markers: true,
      /* Offered: Buy, Sell and direction change. The line/channel conditions are `hidden`: not offered any more, but alerts saved earlier keep working.
         Signals use the CLOSED candle of the alert's own timeframe: `closeOnly` makes every HalfTrend alert wait for the closing kline, and the
         chart withholds the arrow of the candle that is still forming. Markers are always calculated, whatever "Show arrows" is set to. */
      closeOnly: true,
      alertPrep: (p) => ({ ...p, ar: true }),
      alertCalc: (d2, p, ind) => ht(d2, p, ind, true),
      alerts: [
        { id: "Buy", label: "HalfTrend Buy (trend turns up)", short: "Buy signal", test: (c) => (c.temp.mk || []).some((m) => m.time === c.bar.time && m.text === "Buy") },
        { id: "Sell", label: "HalfTrend Sell (trend turns down)", short: "Sell signal", test: (c) => (c.temp.mk || []).some((m) => m.time === c.bar.time && m.text === "Sell") },
        { id: "anySignal", label: "HalfTrend changes direction (Buy or Sell)", short: "Buy or Sell signal", test: (c) => (c.temp.mk || []).some((m) => m.time === c.bar.time) },
        { id: "priceCrossAboveLine", label: "Price crosses above the HalfTrend line", hidden: true, test: (c) => c.crossPrice(0, "up") },
        { id: "priceCrossBelowLine", label: "Price crosses below the HalfTrend line", hidden: true, test: (c) => c.crossPrice(0, "down") },
        { id: "priceAboveUpperChannel", label: "Price closes above the upper ATR channel", hidden: true, test: (c) => Number(c.bar.close) > c.now(1) && !(Number(c.prev.close) > c.before(1)) },
        { id: "priceBelowLowerChannel", label: "Price closes below the lower ATR channel", hidden: true, test: (c) => Number(c.bar.close) < c.now(2) && !(Number(c.prev.close) < c.before(2)) }
      ],
      fields: [{ k: "amp", l: "Amplitude", t: "n", min: 1, max: 100, step: 1 }, { k: "dev", l: "Channel deviation", t: "n", min: 0.1, max: 20, step: 0.1 }, WID, { k: "up", l: "Up color", t: "c" }, { k: "dn", l: "Down color", t: "c" }, { k: "ar", l: "Show arrows", t: "b", tab: "inputs" }, { k: "ch", l: "Show channels", t: "b", tab: "inputs" }],
      defaults: { amp: 2, dev: 2, w: 1, up: "#2962ff", dn: "#f23645", ar: false, ch: false },
      create: (ind) => {
        const s = [line(), line(), line()];
        if (typeof s[0].attachPrimitive === "function") {
          ind.prim = makePrimitive(ind);
          s[0].attachPrimitive(ind.prim);
        }
        return s;
      },
      calc: (d2, p, ind) => ht(d2, p, ind),
      clear(ind) {
        ind.fx = null;
        ind.mk = [];
        if (ind.prim) ind.prim.requestUpdate();
      },
      destroy(ind) {
        if (ind.prim) {
          try {
            ind.s[0].detachPrimitive(ind.prim);
          } catch (e) {
          }
          ind.prim = null;
        }
      },
      style(ind) {
        const p = ind.p;
        ind.s[0].applyOptions({ color: colorAlpha(p, "up"), lineWidth: p.w, visible: ind.v });
        ind.s[1].applyOptions({ color: rgba(p.dn, 0.6 * opac(p, "dn")), lineWidth: p.w, visible: ind.v && p.ch });
        ind.s[2].applyOptions({ color: rgba(p.up, 0.6 * opac(p, "up")), lineWidth: p.w, visible: ind.v && p.ch });
        if (ind.prim) ind.prim.requestUpdate();
      },
      label: (ind) => `HalfTrend ${ind.p.amp} ${ind.p.dev}`,
      color: (p) => p.up,
      fmt: (ind, g2) => {
        const a = g2(0);
        return a == null ? "" : INDKIT.fv(a);
      },
      need: () => 150
    };
  })());

  // src/indicators/modules/rsi.js
  INDREG.register("rsi", (function() {
    const { LEN, SRCF, COL, WID, colorAlpha, opac, line, readableText } = INDKIT;
    const LEVEL = "#787B86", LEVEL_MID = "rgba(120,123,134,.55)", BAND = "rgba(126,87,194,.1)", CLEAR2 = "rgba(0,0,0,0)";
    const MA_SHORT = { "SMA": "SMA", "EMA": "EMA", "SMMA (RMA)": "SMMA", "WMA": "WMA", "VWMA": "VWMA" };
    const hasMA = (p) => !!p.maType && p.maType !== "None";
    const col = (hex, a) => {
      const m = /^#([0-9a-f]{6})$/i.exec(String(hex)), n = m ? parseInt(m[1], 16) : 8947848;
      return `rgba(${n >> 16},${n >> 8 & 255},${n & 255},${Math.max(0, Math.min(1, a))})`;
    };
    const isBB = (p) => p.maType === "SMA + Bollinger Bands";
    function divergenceFound(c, side2) {
      const rsi = c.result[0];
      if (!rsi || rsi.length < 12) return false;
      const m = new Map(c.candles.map((b) => [b.time, b])), pick = (x, k) => {
        const b = m.get(x.time);
        return b ? Number(b[k]) : NaN;
      };
      const found = RSI_CORE.divergence(rsi, rsi.map((x) => pick(x, "low")), rsi.map((x) => pick(x, "high")))[side2];
      const pivotBar = rsi[rsi.length - 1 - 5];
      return !!pivotBar && found.some((f) => f.time === pivotBar.time && f.cond) && rsi[rsi.length - 1].time === c.bar.time;
    }
    const put = (arr, q) => {
      const l = arr.length - 1;
      if (l >= 0 && arr[l].time === q.time) arr[l] = q;
      else if (l < 0 || arr[l].time < q.time) arr.push(q);
    };
    function smoothNum(d2, rsi, p) {
      const vals = rsi.map((x) => x.value);
      let vols = null;
      if (p.maType === "VWMA") {
        const m = new Map(d2.map((b) => [b.time, Number(b.v) || 0]));
        vols = rsi.map((x) => m.get(x.time) || 0);
      }
      return RSI_CORE.smooth(p.maType, vals, vols, p.maLen, p.bbMult);
    }
    function smoothPts(d2, rsi, p) {
      if (!hasMA(p) || !rsi.length) return [[], [], []];
      const { ma, sd } = smoothNum(d2, rsi, p), mid2 = [], up = [], lo = [];
      for (let i = 0; i < rsi.length; i++) {
        if (!Number.isFinite(ma[i])) continue;
        mid2.push({ time: rsi[i].time, value: ma[i] });
        if (isBB(p) && Number.isFinite(sd[i])) {
          up.push({ time: rsi[i].time, value: ma[i] + sd[i] });
          lo.push({ time: rsi[i].time, value: ma[i] - sd[i] });
        }
      }
      return [mid2, up, lo];
    }
    function divPts(d2, rsi, p) {
      if (!p.div || rsi.length < 11) return { bull: [], bear: [] };
      const m = new Map(d2.map((b) => [b.time, b])), pick = (x, k) => {
        const b = m.get(x.time);
        return b ? Number(b[k]) : NaN;
      };
      return RSI_CORE.divergence(rsi, rsi.map((x) => pick(x, "low")), rsi.map((x) => pick(x, "high")));
    }
    function makePrimitive(ind) {
      let request = null;
      const ts = () => chart.timeScale();
      function project(arr, s) {
        const r = ts().getVisibleRange();
        if (!r || !arr.length) return [];
        let a = 0, b = arr.length;
        while (a < b) {
          const m = a + b >> 1;
          arr[m].time < r.from ? a = m + 1 : b = m;
        }
        const lo = Math.max(0, a - 1);
        a = lo;
        b = arr.length;
        while (a < b) {
          const m = a + b >> 1;
          arr[m].time <= r.to ? a = m + 1 : b = m;
        }
        const hi = Math.min(arr.length - 1, a), out = [];
        for (let i = lo; i <= hi; i++) {
          const x = ts().timeToCoordinate(arr[i].time), y = s.priceToCoordinate(arr[i].value);
          if (x != null && y != null) out.push({ x, y });
        }
        return out;
      }
      function gradient(c, W, poly, s, vTop, vBot, aTop, aBot, color) {
        const yT = s.priceToCoordinate(vTop), yB = s.priceToCoordinate(vBot);
        if (yT == null || yB == null || Math.abs(yB - yT) < 1) return;
        c.save();
        c.beginPath();
        c.rect(0, Math.min(yT, yB), W, Math.abs(yB - yT));
        c.clip();
        const g2 = c.createLinearGradient(0, yT, 0, yB);
        g2.addColorStop(0, col(color, aTop));
        g2.addColorStop(1, col(color, aBot));
        c.fillStyle = g2;
        c.fill(poly);
        c.restore();
      }
      function clipPane(c, mediaSize) {
        const f = ind.pane;
        if (!f) return false;
        c.beginPath();
        c.rect(0, f[0] * mediaSize.height, mediaSize.width, (f[1] - f[0]) * mediaSize.height);
        c.clip();
        return true;
      }
      function roundRect(c, x, y, w2, h, r) {
        c.moveTo(x + r, y);
        c.arcTo(x + w2, y, x + w2, y + h, r);
        c.arcTo(x + w2, y + h, x, y + h, r);
        c.arcTo(x, y + h, x, y, r);
        c.arcTo(x, y, x + w2, y, r);
        c.closePath();
      }
      function label2(c, x, y, text2, bg, up) {
        const w2 = c.measureText(text2).width + 12, h = 16, tip = 5, by = up ? y + tip : y - tip - h;
        c.beginPath();
        roundRect(c, x - w2 / 2, by, w2, h, 3);
        if (up) {
          c.moveTo(x - 4, by);
          c.lineTo(x, y);
          c.lineTo(x + 4, by);
        } else {
          c.moveTo(x - 4, by + h);
          c.lineTo(x, y);
          c.lineTo(x + 4, by + h);
        }
        c.fillStyle = bg;
        c.fill();
        c.fillStyle = "#fff";
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.fillText(text2, x, by + h / 2 + 0.5);
      }
      const fills = {
        zOrder: () => "bottom",
        renderer: () => ({
          draw: (target) => target.useMediaCoordinateSpace(({ context: c, mediaSize }) => {
            const fx = ind.fx, p = ind.p, s = ind.s && ind.s[0];
            if (!ind.v || !fx || !s) return;
            c.save();
            if (!clipPane(c, mediaSize)) {
              c.restore();
              return;
            }
            const W = mediaSize.width, yMid = s.priceToCoordinate(Number(p.mid)), pts2 = project(fx.rsi, s);
            if (yMid != null && pts2.length > 1) {
              const poly = new Path2D();
              poly.moveTo(pts2[0].x, yMid);
              pts2.forEach((q) => poly.lineTo(q.x, q.y));
              poly.lineTo(pts2[pts2.length - 1].x, yMid);
              poly.closePath();
              gradient(c, W, poly, s, 100, Number(p.ob), opac(p, "obColor"), 0, p.obColor);
              gradient(c, W, poly, s, Number(p.os), 0, 0, opac(p, "osColor"), p.osColor);
            }
            c.restore();
          })
        })
      };
      const divergence = {
        zOrder: () => "top",
        renderer: () => ({
          draw: (target) => target.useMediaCoordinateSpace(({ context: c, mediaSize }) => {
            const fx = ind.fx, p = ind.p, s = ind.s && ind.s[0];
            if (!ind.v || !p.div || !fx || !s) return;
            c.save();
            if (!clipPane(c, mediaSize)) {
              c.restore();
              return;
            }
            c.font = '600 11px -apple-system, "Segoe UI", Roboto, sans-serif';
            c.lineWidth = 2;
            c.lineJoin = "round";
            c.lineCap = "round";
            const pass = (pivots, key, text2, up) => {
              const q = pivots.map((pt) => ({ x: ts().timeToCoordinate(pt.time), y: s.priceToCoordinate(pt.value), cond: pt.cond }));
              c.strokeStyle = colorAlpha(p, key);
              for (let i = 1; i < q.length; i++) {
                if (!q[i].cond || q[i].x == null || q[i - 1].x == null || q[i].y == null || q[i - 1].y == null) continue;
                c.beginPath();
                c.moveTo(q[i - 1].x, q[i - 1].y);
                c.lineTo(q[i].x, q[i].y);
                c.stroke();
              }
              for (const t of q) if (t.cond && t.x != null && t.y != null) label2(c, t.x, t.y, text2, colorAlpha(p, key), up);
            };
            pass(fx.bull, "bullColor", "Bull", true);
            pass(fx.bear, "bearColor", "Bear", false);
            c.restore();
          })
        })
      };
      return {
        attached: (params) => {
          request = params.requestUpdate;
        },
        detached: () => {
          request = null;
        },
        updateAllViews: () => {
        },
        paneViews: () => [fills, divergence],
        requestUpdate: () => {
          if (request) request();
        }
      };
    }
    return {
      name: "RSI",
      shortName: "RSI",
      osc: true,
      /* RSI series: 0 = RSI, 1 = smoothing MA, 2 / 3 = Bollinger bands of the MA. Divergence alerts always calculate the divergence, whether or not it is plotted. */
      alerts: [
        { id: "rsiCrossAboveLevel", label: "RSI crosses above a level", short: "RSI crosses above level", params: [{ k: "level", l: "RSI level", min: 1, max: 99, step: 0.5, def: 70 }], test: (c, a) => c.crossLevel(0, a.level, "up") },
        { id: "rsiCrossBelowLevel", label: "RSI crosses below a level", short: "RSI crosses below level", params: [{ k: "level", l: "RSI level", min: 1, max: 99, step: 0.5, def: 30 }], test: (c, a) => c.crossLevel(0, a.level, "down") },
        { id: "leaveOverbought", label: "RSI leaves the overbought zone (crosses below the upper level)", short: "Leaves overbought", test: (c) => c.crossLevel(0, Number(c.p.ob), "down") },
        { id: "leaveOversold", label: "RSI leaves the oversold zone (crosses above the lower level)", short: "Leaves oversold", test: (c) => c.crossLevel(0, Number(c.p.os), "up") },
        { id: "crossAboveMiddle", label: "RSI crosses above the middle level (bullish momentum)", short: "Crosses above middle", test: (c) => c.crossLevel(0, Number(c.p.mid), "up") },
        { id: "crossBelowMiddle", label: "RSI crosses below the middle level (bearish momentum)", short: "Crosses below middle", test: (c) => c.crossLevel(0, Number(c.p.mid), "down") },
        { id: "rsiCrossAboveMA", label: "RSI crosses above its smoothing MA", short: "Crosses above MA", available: hasMA, test: (c) => c.crossSeries(0, 1, "up") },
        { id: "rsiCrossBelowMA", label: "RSI crosses below its smoothing MA", short: "Crosses below MA", available: hasMA, test: (c) => c.crossSeries(0, 1, "down") },
        { id: "rsiCrossAboveUpperBand", label: "RSI crosses above the upper Bollinger Band", short: "Crosses above upper band", available: isBB, test: (c) => c.crossSeries(0, 2, "up") },
        { id: "rsiCrossBelowLowerBand", label: "RSI crosses below the lower Bollinger Band", short: "Crosses below lower band", available: isBB, test: (c) => c.crossSeries(0, 3, "down") },
        { id: "bullDivergence", label: "Regular Bullish Divergence found (as in TradingView)", short: "Bullish divergence", test: (c) => divergenceFound(c, "bull") },
        { id: "bearDivergence", label: "Regular Bearish Divergence found (as in TradingView)", short: "Bearish divergence", test: (c) => divergenceFound(c, "bear") },
        { id: "crossAboveOS", label: "RSI crosses above oversold level", hidden: true, test: (c) => c.crossLevel(0, Number(c.p.os), "up") },
        { id: "crossBelowOS", label: "RSI crosses below oversold level", hidden: true, test: (c) => c.crossLevel(0, Number(c.p.os), "down") },
        { id: "crossAboveMID", label: "RSI crosses above middle level", hidden: true, test: (c) => c.crossLevel(0, Number(c.p.mid), "up") },
        { id: "crossBelowMID", label: "RSI crosses below middle level", hidden: true, test: (c) => c.crossLevel(0, Number(c.p.mid), "down") },
        { id: "crossAboveOB", label: "RSI crosses above overbought level", hidden: true, test: (c) => c.crossLevel(0, Number(c.p.ob), "up") },
        { id: "crossBelowOB", label: "RSI crosses below overbought level", hidden: true, test: (c) => c.crossLevel(0, Number(c.p.ob), "down") }
      ],
      fields: [
        LEN,
        SRCF,
        Object.assign({}, COL, { l: "RSI color" }),
        WID,
        { k: "ob", l: "Upper level", t: "n", min: 1, max: 100, step: 1 },
        { k: "mid", l: "Middle level", t: "n", min: 0, max: 100, step: 1 },
        { k: "os", l: "Lower level", t: "n", min: 0, max: 99, step: 1 },
        { k: "showRsi", l: "Show RSI line", t: "b" },
        { k: "rsiStyle", l: "RSI line style", t: "s", o: ["Solid", "Dotted", "Dashed", "Large dashed"] },
        { k: "showOb", l: "Show upper level", t: "b" },
        { k: "obStyle", l: "Upper line style", t: "s", o: ["Solid", "Dotted", "Dashed", "Large dashed"] },
        { k: "showMid", l: "Show middle level", t: "b" },
        { k: "midStyle", l: "Middle line style", t: "s", o: ["Solid", "Dotted", "Dashed", "Large dashed"] },
        { k: "showOs", l: "Show lower level", t: "b" },
        { k: "osStyle", l: "Lower line style", t: "s", o: ["Solid", "Dotted", "Dashed", "Large dashed"] },
        { k: "showLevels", l: "Show reference levels", t: "b" },
        { k: "maType", l: "Smoothing type", t: "s", o: RSI_CORE.MA_TYPES },
        { k: "maLen", l: "Smoothing length", t: "n", min: 1, max: 500, step: 1 },
        { k: "bbMult", l: "BB StdDev", t: "n", min: 1e-3, max: 50, step: 0.5 },
        { k: "showMA", l: "Show smoothing line", t: "b" },
        { k: "maStyle", l: "Smoothing line style", t: "s", o: ["Solid", "Dotted", "Dashed", "Large dashed"] },
        { k: "div", l: "Calculate divergence", t: "b" },
        { k: "maColor", l: "Smoothing color", t: "c" },
        { k: "bbColor", l: "Bollinger Bands color", t: "c" },
        { k: "obColor", l: "Overbought fill color", t: "c" },
        { k: "osColor", l: "Oversold fill color", t: "c" },
        { k: "bullColor", l: "Bullish divergence color", t: "c" },
        { k: "bearColor", l: "Bearish divergence color", t: "c" }
      ],
      defaults: {
        len: 14,
        src: "close",
        color: "#7E57C2",
        w: 1,
        ob: 70,
        mid: 50,
        os: 30,
        showRsi: true,
        rsiStyle: "Solid",
        showOb: true,
        obStyle: "Dashed",
        showMid: true,
        midStyle: "Dashed",
        showOs: true,
        osStyle: "Dashed",
        showLevels: true,
        maType: "SMA",
        maLen: 14,
        div: false,
        showMA: true,
        maStyle: "Solid",
        bbMult: 2,
        bbColor: "#4CAF50",
        maColor: "#FFEB3B",
        obColor: "#4CAF50",
        osColor: "#FF5252",
        bullColor: "#4CAF50",
        bearColor: "#FF5252"
      },
      create(ind) {
        const none = { autoscaleInfoProvider: () => null };
        ind.fillS = chart.addSeries(LightweightCharts.BaselineSeries, Object.assign({
          priceScaleId: ind.sid,
          baseValue: { type: "price", price: Number(ind.p.os ?? 30) },
          lineVisible: false,
          topLineColor: CLEAR2,
          bottomLineColor: CLEAR2,
          topFillColor1: BAND,
          topFillColor2: BAND,
          bottomFillColor1: CLEAR2,
          bottomFillColor2: CLEAR2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false
        }, none));
        ind.lb = document.createElement("div");
        ind.lb.className = "olb";
        $("olb").appendChild(ind.lb);
        ind.lb2 = document.createElement("div");
        ind.lb2.className = "olb";
        $("olb").appendChild(ind.lb2);
        ind.lv = ["ob", "os"].map((k) => {
          const e = document.createElement("div");
          e.className = "olb olb-level";
          e.dataset.level = k;
          $("olb").appendChild(e);
          return e;
        });
        const o = { priceScaleId: ind.sid };
        const s = [
          line({
            priceScaleId: ind.sid,
            autoscaleInfoProvider: (base) => {
              const r = typeof base === "function" ? base() : null, p = ind.p;
              let lo = Number(p.os), hi = Number(p.ob);
              if (r && r.priceRange) {
                lo = Math.min(lo, r.priceRange.minValue);
                hi = Math.max(hi, r.priceRange.maxValue);
              }
              const autoLo = Math.max(0, lo - 2), autoHi = Math.min(100, hi + 2);
              const range = ind.scaleRange;
              return { priceRange: range ? { minValue: Math.max(0, range.min), maxValue: Math.min(100, range.max) } : { minValue: autoLo, maxValue: autoHi } };
            }
          }),
          line(o),
          line(o),
          line(o)
        ];
        if (typeof s[0].attachPrimitive === "function") {
          ind.prim = makePrimitive(ind);
          s[0].attachPrimitive(ind.prim);
        }
        return s;
      },
      calc(d2, p, ind) {
        const snap = {}, rsi = RSI_CORE.calculate(d2, p.len, p.src, snap), [mid2, up, lo] = smoothPts(d2, rsi, p), dv = divPts(d2, rsi, p);
        if (ind) {
          ind.st = snap;
          ind.fx = { rsi, bu: up, bl: lo, bull: dv.bull, bear: dv.bear };
        }
        if (ind && ind.fillS && d2.length) {
          const lastTime = d2[d2.length - 1].time;
          const sig = d2.length + ":" + d2[0].time + ":" + lastTime + ":" + p.ob + ":" + p.os + ":" + (typeof state.tf !== "undefined" ? state.tf : "");
          if (ind.bandSig !== sig) {
            ind.bandSig = sig;
            const times = d2.map((b) => b.time).concat(typeof futTimes === "function" ? futTimes(lastTime).map((x) => x.time) : []);
            ind.fillS.setData(times.map((time) => ({ time, value: Number(p.ob) })));
          }
        }
        return [rsi, mid2, up, lo];
      },
      /* O(1) RSI update of the forming candle (re-evaluates only the newest bar from the snapshot taken before it); the smoothing is
         cheap to redo. Divergence needs a full pass, so it falls back to calc(). */
      tail(d2, p, ind) {
        const n = d2.length, st = ind.st, fx = ind.fx;
        if (n < 2 || !st || st.n !== n || !fx || p.div || isBB(p)) return null;
        const pt = RSI_CORE.tail(st, d2[n - 1], p.len, p.src);
        if (!pt) return null;
        put(fx.rsi, pt);
        if (!hasMA(p)) return [pt];
        const { ma } = smoothNum(d2, fx.rsi, p), i = fx.rsi.length - 1;
        if (!Number.isFinite(ma[i])) return [pt, null, null, null];
        const m = { time: pt.time, value: ma[i] };
        return [pt, m, null, null];
      },
      style(ind) {
        const p = ind.p, s = ind.s, show = !!ind.v && !!p.showLevels;
        const lineStyles = { "Solid": 0, "Dotted": 1, "Dashed": 2, "Large dashed": 3 };
        s[0].applyOptions({ color: colorAlpha(p, "color"), lineWidth: p.w, lineStyle: lineStyles[p.rsiStyle] ?? 0, visible: !!ind.v && p.showRsi !== false });
        s[1].applyOptions({ color: colorAlpha(p, "maColor"), lineWidth: 1, lineStyle: lineStyles[p.maStyle] ?? 0, visible: !!ind.v && hasMA(p) && p.showMA !== false });
        const bands2 = !!ind.v && isBB(p) && p.showMA !== false;
        s[2].applyOptions({ color: colorAlpha(p, "bbColor"), lineWidth: 1, visible: bands2 });
        s[3].applyOptions({ color: colorAlpha(p, "bbColor"), lineWidth: 1, visible: bands2 });
        (ind.pl || []).forEach((l) => s[0].removePriceLine(l));
        ind.pl = show ? [[p.ob, "ob"], [p.mid, "mid"], [p.os, "os"]].filter(([, k]) => k === "ob" ? p.showOb !== false : k === "mid" ? p.showMid : p.showOs !== false).map(([price, k]) => s[0].createPriceLine({ price: Number(price), color: k === "mid" ? LEVEL_MID : LEVEL, lineWidth: 1, lineStyle: { Solid: 0, Dotted: 1, Dashed: 2, "Large dashed": 3 }[p[k + "Style"]] ?? 2, axisLabelVisible: false, title: "" })) : [];
        if (ind.fillS) ind.fillS.applyOptions({ visible: show && p.showOb !== false && p.showOs !== false, baseValue: { type: "price", price: Number(p.os) } });
        if (ind.prim) ind.prim.requestUpdate();
      },
      label: (ind) => `RSI ${ind.p.len} ${ind.p.src}` + (hasMA(ind.p) && ind.p.showMA !== false ? ` ${MA_SHORT[ind.p.maType]} ${ind.p.maLen}` : ""),
      color: (p) => p.color,
      fmt: (ind, g2) => {
        const p = ind.p, f = (k, c) => {
          const v = g2(k);
          return v == null ? "" : `<span style="color:${c}">${v.toFixed(2)}</span>`;
        };
        let h = f(0, p.color);
        if (hasMA(p) && p.showMA !== false) h += " " + f(1, p.maColor);
        return h;
      },
      /* Wilder's seed influence falls below 0.005 RSI points; EMA / RMA smoothing needs its own warm-up on top */
      need: (p) => p.len * 10 + (p.maType === "EMA" || p.maType === "SMMA (RMA)" ? p.maLen * 12 : hasMA(p) ? p.maLen : 0) + (p.div ? 70 : 0),
      clear(ind) {
        ind.fx = null;
        if (ind.prim) ind.prim.requestUpdate();
      },
      /* keep the value badges level with their lines, on the right edge */
      frame(ind, ctx2) {
        const p = ind.p, items = [], pane = ind.pane;
        const top = pane ? Math.max(0, pane[0] * ctx2.H) : 0;
        const bottom = pane ? Math.min(ctx2.H, pane[1] * ctx2.H) : ctx2.H;
        const add = (e, y, v, bg, fg, level = false) => {
          if (y == null || !Number.isFinite(y) || y < top || y > bottom || v == null || !Number.isFinite(v)) {
            e.style.display = "none";
            return;
          }
          items.push({ e, y, v, bg, fg, level });
        };
        if (ind.lv) for (const e of ind.lv) {
          const lvl = Number(p[e.dataset.level]), ly = ind.v && p.showLevels ? ind.s[0].priceToCoordinate(lvl) : null;
          add(e, ly, ind.v && p.showLevels ? lvl : null, LEVEL, readableText(LEVEL), true);
        }
        for (const [k, e, bg] of [[0, ind.lb, p.color], [1, ind.lb2, p.maColor]]) {
          const v = ind.v && ind.last && (k === 0 ? p.showRsi !== false : hasMA(p) && p.showMA !== false) ? ind.last[k] : null;
          const y = v == null ? null : ind.s[k].priceToCoordinate(v);
          add(e, y, v, bg, readableText(bg));
        }
        items.sort((a, b) => a.y - b.y);
        const gap = 18;
        for (let pass = 0; pass < 3; pass++) {
          for (let i = 1; i < items.length; i++) {
            if (items[i].y < items[i - 1].y + gap) items[i].y = items[i - 1].y + gap;
          }
          for (let i = 0; i < items.length; i++) {
            items[i].y = Math.max(top + 8, Math.min(bottom - 8, items[i].y));
          }
          for (let i = items.length - 1; i > 0; i--) {
            if (items[i].y - items[i - 1].y < gap) items[i - 1].y = items[i].y - gap;
          }
        }
        for (const { e, y, v, bg, fg } of items) {
          e.style.display = "block";
          e.style.width = ctx2.W;
          e.style.background = bg;
          e.style.color = fg;
          e.textContent = Number(v).toFixed(2);
          e.style.transform = `translateY(${Math.round(y - 8)}px)`;
        }
      },
      destroy: (ind) => {
        if (ind.lb) ind.lb.remove();
        if (ind.lb2) ind.lb2.remove();
        (ind.lv || []).forEach((e) => e.remove());
        if (ind.prim) {
          try {
            ind.s[0].detachPrimitive(ind.prim);
          } catch (e) {
          }
          ind.prim = null;
        }
        if (ind.fillS) {
          chart.removeSeries(ind.fillS);
          ind.fillS = null;
        }
      }
    };
  })());

  // src/indicators/modules/sma.js
  INDREG.register("sma", makeMAModule("SMA", { len: 9, src: "close", color: "#2962FF", w: 1 }, {
    calc(d2, len, s) {
      const n = d2.length, o = [], { srcv } = INDKIT;
      let sum = 0;
      const v = new Array(n);
      for (let i = 0; i < n; i++) {
        v[i] = srcv(d2[i], s);
        sum += v[i];
        if (i >= len)
          sum -= v[i - len];
        if (i >= len - 1)
          o.push({ time: d2[i].time, value: sum / len });
      }
      return [o];
    },
    tail(d2, len, s) {
      const n = d2.length;
      if (n < len)
        return null;
      let sum = 0;
      for (let i = n - len; i < n; i++)
        sum += INDKIT.srcv(d2[i], s);
      if (!Number.isFinite(sum)) return null;
      return [{ time: d2[n - 1].time, value: sum / len }];
    }
  }));

  // src/indicators/modules/smma.js
  INDREG.register("smma", makeMAModule("SMMA", { len: 7, src: "close", color: "#673AB7", w: 1 }, {
    warm: 12,
    /* alpha is 1/len, so it needs about twice the history of an EMA */
    calc(d2, len, s, ind) {
      const n = d2.length, o = [], { srcv } = INDKIT, ai = INDKIT.anchorAt(ind, d2), idx = Math.min(len * 12, 5e3) - 1;
      let sum = 0, m = 0, prev = NaN, av;
      for (let i = 0; i < n; i++) {
        const v = srcv(d2[i], s);
        if (i < len - 1) {
          sum += v;
          continue;
        }
        if (i === n - 1)
          prev = m;
        if (i === ai)
          m = ind.anchor.value;
        else if (i === len - 1) {
          sum += v;
          m = sum / len;
        } else
          m = (m * (len - 1) + v) / len;
        if (i === idx)
          av = m;
        o.push({ time: d2[i].time, value: m });
      }
      INDKIT.setAnchor(ind, d2, idx, av);
      if (ind) ind.st = { n, prev };
      return [o];
    },
    tail(d2, len, s, ind) {
      const n = d2.length, st = ind && ind.st;
      if (n < len + 1 || !st || st.n !== n || st.prev !== st.prev)
        return null;
      return [{ time: d2[n - 1].time, value: (st.prev * (len - 1) + INDKIT.srcv(d2[n - 1], s)) / len }];
    }
  }, { plain: true }));

  // src/indicators/modules/volume.js
  INDREG.register("volume", (function() {
    const { rgba, cmp, line } = INDKIT;
    const isUp = (b, prev, p) => p.pc && prev ? b.close >= prev.close : b.close >= b.open;
    const base = (b, prev, p) => {
      const up = isUp(b, prev, p);
      return p.custom ? up ? p.upColor : p.dnColor : up ? state.cUp : state.cDn;
    };
    const pt = (b, prev, p) => ({ time: b.time, value: b.v || 0, color: rgba(base(b, prev, p), p.op / 100) });
    const maAt = (d2, i, len) => {
      if (i < len - 1) return null;
      let s = 0;
      for (let k = i - len + 1; k <= i; k++) s += d2[k].v || 0;
      return { time: d2[i].time, value: s / len };
    };
    return {
      name: "Volume",
      vol: true,
      /* series: 0 = volume histogram, 1 = volume MA (alerts always calculate the MA, even when its plot is hidden) */
      alertCalc: (d2, p) => [[], [maAt(d2, d2.length - 2, p.maLen), maAt(d2, d2.length - 1, p.maLen)].filter(Boolean)],
      alertPrep: (p) => ({ ...p, showMA: true }),
      alerts: [
        { id: "volumeAboveMA", label: "Volume crosses above its moving average", short: "Crosses above MA", test: (c) => Number(c.prev.v) <= c.before(1) && Number(c.bar.v) > c.now(1) },
        { id: "volumeBelowMA", label: "Volume crosses below its moving average", short: "Crosses below MA", test: (c) => Number(c.prev.v) >= c.before(1) && Number(c.bar.v) < c.now(1) },
        {
          id: "volumeSpike",
          label: "Volume reaches a multiple of its moving average",
          params: [{ k: "mult", l: "Multiple of the average", min: 1.1, max: 50, step: 0.1, def: 2 }],
          test: (c, a) => c.now(1) > 0 && Number(c.bar.v) >= c.now(1) * a.mult && !(Number(c.prev.v) >= c.before(1) * a.mult)
        }
      ],
      fields: [
        { k: "pc", l: "Color based on previous close", t: "b", tab: "inputs" },
        { k: "maLen", l: "Volume MA length", t: "n", min: 1, max: 500, step: 1, tab: "inputs" },
        { k: "upColor", l: "Rising color", t: "c" },
        { k: "dnColor", l: "Falling color", t: "c" },
        { k: "op", l: "Opacity %", t: "n", min: 10, max: 100, step: 5, tab: "style" },
        { k: "showMA", l: "Show volume MA", t: "b" },
        { k: "maColor", l: "Volume MA color", t: "c" },
        { k: "ht", l: "Height %", t: "n", min: 5, max: 60, step: 5, tab: "style" }
      ],
      defaults: { op: 50, ht: 20, custom: false, upColor: "#089981", dnColor: "#F23645", pc: false, maLen: 20, showMA: false, maColor: "#2962FF" },
      create: () => [
        chart.addSeries(LightweightCharts.HistogramSeries, { priceFormat: { type: "volume" }, priceScaleId: "vol", lastValueVisible: false, priceLineVisible: false }),
        line({ priceScaleId: "vol", lineWidth: 1, priceFormat: { type: "volume" } })
      ],
      calc: (d2, p) => {
        const ma = [];
        if (p.showMA) for (let i = 0; i < d2.length; i++) {
          const m = maAt(d2, i, p.maLen);
          if (m) ma.push(m);
        }
        return [d2.map((b, i) => pt(b, d2[i - 1], p)), ma];
      },
      tail: (d2, p) => {
        const n = d2.length;
        return n ? [pt(d2[n - 1], d2[n - 2], p), p.showMA ? maAt(d2, n - 1, p.maLen) : null] : null;
      },
      style: (ind) => {
        ind.s[0].applyOptions({ visible: ind.v });
        ind.s[1].applyOptions({ color: rgba(ind.p.maColor, 1), visible: ind.v && !!ind.p.showMA });
      },
      label: (ind) => "Volume" + (ind.p.showMA ? ` MA ${ind.p.maLen}` : ""),
      color: (p) => p.custom ? p.upColor : "#d1d4dc",
      fmt: (ind, g2) => {
        const a = g2(0), m = ind.p.showMA ? g2(1) : null;
        return (a == null ? "" : cmp(a)) + (m == null ? "" : ` <span style="color:${ind.p.maColor}">${cmp(m)}</span>`);
      },
      /* picking a colour switches the bars from "follow the candle colours" to the chosen colours */
      edited: (ind, k) => {
        if (k === "upColor" || k === "dnColor") ind.p.custom = true;
      },
      need: (p) => Math.max(1, p.showMA ? p.maLen : 1)
    };
  })());

  // src/indicators/core/engine-settings-panel.js
  function escHtml(v) {
    return String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  var INDPANEL = /* @__PURE__ */ (function() {
    function field(ind, f) {
      const v = ind.p[f.k];
      let inp;
      if (f.t === "n")
        inp = `<input type="number" data-k="${escHtml(f.k)}" min="${escHtml(f.min)}" max="${escHtml(f.max)}" step="${escHtml(f.step)}" value="${escHtml(v)}">`;
      else if (f.t === "c") {
        const opacity = ind.p[f.k + "Opacity"] ?? 100;
        inp = `<div class="icolor"><div class="icolor-top"><button type="button" class="icolor-toggle" data-color-toggle="${escHtml(f.k)}" aria-expanded="false"><span class="icolor-swatch" style="background:${escHtml(/^#[0-9a-f]{6}$/i.test(v) ? v : "#888888")}"></span>Color</button></div><div class="icolor-panel" data-color-panel="${escHtml(f.k)}" hidden>${ColorPalette.html((c) => `data-palette="${escHtml(c)}" data-k="${escHtml(f.k)}"`)}<div class="icolor-hex"><label>HEX <input type="text" class="ihex" data-k="${escHtml(f.k)}" value="${escHtml(v)}" maxlength="7" aria-label="HEX color"></label></div><div class="iopacity"><span>Opacity</span><input type="range" min="0" max="100" step="1" data-opacity="${escHtml(f.k)}" value="${escHtml(opacity)}"><output data-opacity-value="${escHtml(f.k)}">${opacity}%</output></div></div></div>`;
      } else if (f.t === "b")
        inp = `<input type="checkbox" data-k="${escHtml(f.k)}" ${v ? "checked" : ""}>`;
      else
        inp = `<select data-k="${escHtml(f.k)}">${f.o.map((o) => `<option${o === v ? " selected" : ""}>${o}</option>`).join("")}</select>`;
      return `<label>${f.l}${inp}</label>`;
    }
    function bindDrag() {
      let settingsDrag = null;
      $("iset").addEventListener("pointerdown", (e) => {
        const head = e.target.closest(".ih");
        if (!head || e.target.closest("button")) return;
        const panel = $("iset"), rect2 = panel.getBoundingClientRect();
        settingsDrag = { x: e.clientX, y: e.clientY, left: rect2.left, top: rect2.top };
        head.setPointerCapture?.(e.pointerId);
        e.preventDefault();
      });
      addEventListener("pointermove", (e) => {
        if (!settingsDrag || $("iset").hidden) return;
        const panel = $("iset"), area = $("cw").getBoundingClientRect();
        const w2 = panel.offsetWidth, h = panel.offsetHeight;
        const left = Math.max(0, Math.min(area.width - w2, settingsDrag.left - area.left + e.clientX - settingsDrag.x));
        const top = Math.max(0, Math.min(area.height - Math.min(h, area.height), settingsDrag.top - area.top + e.clientY - settingsDrag.y));
        panel.style.left = left + "px";
        panel.style.top = top + "px";
      });
      addEventListener("pointerup", () => {
        settingsDrag = null;
      });
      addEventListener("pointercancel", () => {
        settingsDrag = null;
      });
    }
    return { field, bindDrag };
  })();

  // src/indicators/core/engine-oscillator-drag.js
  var INDOSC = /* @__PURE__ */ (function() {
    function bind(ctx2) {
      let rsiScaleDrag = null;
      $("cw").addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || $("iset").contains(e.target)) return;
        const rect2 = $("cw").getBoundingClientRect();
        const ind = ctx2.inds().find((i) => i.v && i.t === "rsi" && i.pane && e.clientY >= rect2.top + i.pane[0] * rect2.height && e.clientY <= rect2.top + i.pane[1] * rect2.height);
        if (!ind || e.clientX < rect2.right - Math.max(52, chart.priceScale("right").width() + 8)) return;
        const range = ind.scaleRange || { min: 0, max: 100 };
        rsiScaleDrag = { id: ind.id, y: e.clientY, min: range.min, max: range.max };
        document.body.classList.add("resizing-oscillator-scale");
        e.preventDefault();
      });
      addEventListener("pointermove", (e) => {
        if (!rsiScaleDrag) return;
        const ind = ctx2.inds().find((i) => i.id === rsiScaleDrag.id);
        if (!ind) return;
        const rect2 = $("cw").getBoundingClientRect();
        const delta = (e.clientY - rsiScaleDrag.y) / Math.max(40, rect2.height * (ind.pane[1] - ind.pane[0]));
        const center = (rsiScaleDrag.min + rsiScaleDrag.max) / 2;
        const span = Math.max(10, Math.min(200, (rsiScaleDrag.max - rsiScaleDrag.min) * Math.exp(delta * 2.5)));
        const min = Math.max(0, Math.min(100 - span, center - span / 2));
        ind.scaleRange = { min, max: Math.min(100, min + span) };
        ctx2.style(ind);
      });
      addEventListener("pointerup", () => {
        rsiScaleDrag = null;
        document.body.classList.remove("resizing-oscillator-scale");
      });
      addEventListener("pointercancel", () => {
        rsiScaleDrag = null;
        document.body.classList.remove("resizing-oscillator-scale");
      });
      let paneDrag = null;
      $("osep").addEventListener("pointerdown", (e) => {
        const handle = e.target.closest(".osc-resize");
        if (!handle) return;
        const ind = ctx2.inds().find((i) => i.id === +handle.dataset.oscId && ctx2.M(i.t).osc && i.v);
        if (!ind) return;
        paneDrag = { y: e.clientY, height: Math.max(12, Math.min(45, Number(store.get(KEYS.rsiPaneHeight, 22)))), id: ind.id };
        handle.setPointerCapture?.(e.pointerId);
        document.body.classList.add("resizing-oscillator");
        e.preventDefault();
      });
      addEventListener("pointermove", (e) => {
        if (!paneDrag) return;
        const rect2 = $("cw").getBoundingClientRect();
        const delta = (paneDrag.y - e.clientY) / Math.max(1, rect2.height) * 100;
        const height = Math.max(12, Math.min(45, paneDrag.height + delta));
        store.set(KEYS.rsiPaneHeight, height);
        ctx2.margins();
      });
      addEventListener("pointerup", () => {
        if (paneDrag) {
          paneDrag = null;
          document.body.classList.remove("resizing-oscillator");
        }
      });
      addEventListener("pointercancel", () => {
        paneDrag = null;
        document.body.classList.remove("resizing-oscillator");
      });
      $("cw").addEventListener("wheel", (e) => {
        if (e.shiftKey || e.ctrlKey || e.metaKey) return;
        const rect2 = $("cw").getBoundingClientRect(), H = Math.max(1, rect2.height - (chart.timeScale().height && chart.timeScale().height() || 28));
        const f = (e.clientY - rect2.top) / H;
        const ind = ctx2.inds().find((i) => i.v && ctx2.M(i.t).osc && i.pane && f >= i.pane[0] && f <= i.pane[1]);
        if (!ind) return;
        e.preventDefault();
        e.stopPropagation();
        const current2 = Math.max(12, Math.min(45, Number(store.get(KEYS.rsiPaneHeight, 22))));
        store.set(KEYS.rsiPaneHeight, Math.max(12, Math.min(45, current2 + (e.deltaY < 0 ? 1 : -1))));
        ctx2.margins();
      }, { capture: true, passive: false });
    }
    return { bind };
  })();

  // src/indicators/core/engine-menu.js
  var INDMENU = /* @__PURE__ */ (function() {
    function bind(onPick, modelOf) {
      $("imenu").innerHTML = INDREG.types().map((t) => `<button data-t="${t}"><b>${modelOf(t).name}</b></button>`).join("");
      function positionIndicatorMenu() {
        const button = $("btnInd"), menu = $("imenu"), main = $("main");
        const b = button.getBoundingClientRect(), m = main.getBoundingClientRect();
        menu.style.left = "8px";
        menu.style.right = "auto";
        menu.style.top = "8px";
        const width = menu.offsetWidth || 220, height = menu.offsetHeight || 260;
        const safeRight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-right")) || 0;
        const safeLeft = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-left")) || 0;
        const left = Math.max(8 + safeLeft, Math.min(b.left - m.left, main.clientWidth - width - 8 - safeRight));
        const below = b.bottom - m.top + 3;
        const top = below + height <= main.clientHeight - 8 ? below : Math.max(8, b.top - m.top - height - 3);
        menu.style.left = left + "px";
        menu.style.top = top + "px";
      }
      $("btnInd").onclick = () => {
        const open = $("imenu").hidden;
        $("imenu").hidden = !open;
        $("btnInd").setAttribute("aria-expanded", String(open));
        $("pop").hidden = true;
        closeTypeMenu();
        if (open)
          positionIndicatorMenu();
      };
      addEventListener("resize", () => {
        if (!$("imenu").hidden)
          positionIndicatorMenu();
      });
      addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !$("imenu").hidden) {
          $("imenu").hidden = true;
          $("btnInd").setAttribute("aria-expanded", "false");
        }
      });
      $("imenu").onclick = (e) => {
        const t = e.target.closest("button")?.dataset.t;
        if (!t)
          return;
        $("imenu").hidden = true;
        $("btnInd").setAttribute("aria-expanded", "false");
        onPick(t);
      };
    }
    return { bind };
  })();

  // src/indicators/core/alert-signals.js
  var INDALERT = /* @__PURE__ */ (function() {
    function create(M, copyP) {
      function resolveAlertParams(def, given) {
        const out = {}, src = given && typeof given === "object" ? given : {};
        for (const x of def.params || []) {
          const v = src[x.k] === void 0 ? x.def : Number(src[x.k]);
          if (!Number.isFinite(v) || v < x.min || v > x.max) return { ok: false, error: `${x.l} must be between ${x.min} and ${x.max}.` };
          out[x.k] = v;
        }
        return { ok: true, params: out };
      }
      const alertDefOf = (indicator, signal) => ((M(indicator) || {}).alerts || []).find((a) => a.id === signal) || null;
      function alertConfigError(indicator, signal, params, settings) {
        const def = alertDefOf(indicator, signal);
        if (!def) return M(indicator) ? "Unsupported indicator condition." : "Unknown indicator.";
        if (def.available && !def.available({ ...M(indicator).defaults, ...settings })) return "Needs a different indicator setting (e.g. smoothing on).";
        const r = resolveAlertParams(def, params);
        return r.ok ? null : r.error;
      }
      function alertSignalsFor(candles, configs) {
        if (!Array.isArray(candles) || candles.length < 2) return [];
        const bar2 = candles[candles.length - 1], prevBar = candles[candles.length - 2], out = [];
        const num2 = (v) => Number.isFinite(v) ? v : NaN;
        const valueAt = (arr, time) => {
          const x = (arr || []).find((q) => q.time === time);
          return x && Number.isFinite(x.value) ? x.value : NaN;
        };
        const crossed = (a0, a1, b0, b1, dir) => [a0, a1, b0, b1].every(Number.isFinite) && (dir === "up" ? a0 <= b0 && a1 > b1 : a0 >= b0 && a1 < b1);
        for (const cfg of configs || []) {
          const t = cfg.indicator, module = M(t);
          if (!module || typeof module.calc !== "function") continue;
          let p = copyP({ ...module.defaults, ...cfg.settings });
          if (typeof module.need === "function" && candles.length < module.need(p)) {
            cfg.onStatus?.("Warming up");
            continue;
          }
          cfg.onStatus?.("");
          if (typeof module.alertPrep === "function") p = module.alertPrep(p);
          const defs = (module.alerts || []).filter((d2) => typeof d2.test === "function" && (!cfg.signal || d2.id === cfg.signal));
          if (!defs.length) continue;
          const cacheKey = t + JSON.stringify(p);
          let temp = { p, mk: [], anchor: null, settled: false }, result;
          try {
            const cached = cfg.calcCache?.get(cacheKey);
            if (cached) ({ temp, result } = cached);
            else {
              result = (module.alertCalc || module.calc)(candles, p, temp);
              cfg.calcCache?.set(cacheKey, { temp, result });
            }
          } catch (err) {
            cfg.onStatus?.("Calculation error");
            log.warn("indicator-alert-calc", err);
            continue;
          }
          const back = (k, n) => valueAt(result[k], candles[candles.length - 1 - n] && candles[candles.length - 1 - n].time);
          const ctx2 = {
            p,
            bar: bar2,
            prev: prevBar,
            candles,
            result,
            temp,
            back,
            num: num2,
            now: (k) => back(k, 0),
            before: (k) => back(k, 1),
            crossed,
            crossSeries: (a, b, dir) => crossed(back(a, 1), back(a, 0), back(b, 1), back(b, 0), dir),
            crossLevel: (k, level, dir) => crossed(back(k, 1), back(k, 0), level, level, dir),
            crossPrice: (k, dir) => crossed(Number(prevBar.close), Number(bar2.close), back(k, 1), back(k, 0), dir)
          };
          for (const def of defs) {
            const params = resolveAlertParams(def, cfg.params);
            if (!params.ok || def.available && !def.available(p)) continue;
            let hit = false;
            try {
              hit = !!def.test(ctx2, params.params);
            } catch (err) {
              cfg.onStatus?.("Signal error");
              log.warn("indicator-alert-test", err);
            }
            if (hit) out.push({ indicator: t, signal: def.id, time: bar2.time, settings: copyP(cfg.settings || p) });
          }
        }
        return out;
      }
      return { alertConfigError, alertSignalsFor, resolveAlertParams };
    }
    return { create };
  })();

  // src/indicators/core/indicator-hit-testing.js
  function bindIndicatorHitTesting(getIndicators, openSet) {
    let lastIndicatorTap = null, lastChartIndicatorTap = null;
    $("lg").addEventListener("dblclick", (e) => {
      const row = e.target.closest(".lr");
      if (!row || e.target.closest("button")) return;
      const ind = getIndicators().find((i) => i.id === +row.dataset.id);
      if (ind) {
        e.preventDefault();
        openSet(ind, row);
      }
    });
    $("lg").addEventListener("pointerup", (e) => {
      if (e.pointerType !== "touch") return;
      const row = e.target.closest(".lr");
      if (!row || e.target.closest("button")) {
        lastIndicatorTap = null;
        return;
      }
      const now = Date.now(), id = +row.dataset.id, last = lastIndicatorTap;
      if (last && last.id === id && now - last.time <= 380 && Math.hypot(e.clientX - last.x, e.clientY - last.y) <= 26) {
        lastIndicatorTap = null;
        const ind = getIndicators().find((i) => i.id === id);
        if (ind) openSet(ind, row);
      } else lastIndicatorTap = { id, time: now, x: e.clientX, y: e.clientY };
    });
    const chartEl = $("chart");
    if (chartEl) chartEl.addEventListener("dblclick", (e) => {
      const rect2 = chartEl.getBoundingClientRect();
      const x = e.clientX - rect2.left, y = e.clientY - rect2.top;
      const time = chart.timeScale().coordinateToTime(x);
      if (time == null) return;
      let hit = null, bestDistance = Infinity;
      for (const ind of getIndicators()) {
        if (!ind.v) continue;
        for (const line of ind.s) {
          if (typeof line.data !== "function" || typeof line.priceToCoordinate !== "function") continue;
          const points = line.data();
          let datum = points.find((pt) => pt.time === time);
          if (!datum && typeof time === "object") {
            const key = time.year * 1e4 + time.month * 100 + time.day;
            datum = points.find((pt) => {
              const t = pt.time;
              return typeof t === "object" && t.year * 1e4 + t.month * 100 + t.day === key;
            });
          }
          if (!datum && points.length) {
            let nearest = null, nearestX = Infinity;
            for (const pt of points) {
              const px = chart.timeScale().timeToCoordinate(pt.time);
              if (px == null) continue;
              const dx = Math.abs(px - x);
              if (dx < nearestX) {
                nearestX = dx;
                nearest = pt;
              }
            }
            if (nearest && nearestX <= 12) datum = nearest;
          }
          if (!datum || typeof datum.value !== "number") continue;
          const lineY = line.priceToCoordinate(datum.value);
          if (lineY == null || !Number.isFinite(lineY)) continue;
          const distance = Math.abs(y - lineY);
          if (distance < bestDistance) {
            bestDistance = distance;
            hit = ind;
          }
        }
      }
      if (hit && bestDistance <= 18) {
        e.preventDefault();
        e.stopPropagation();
        openSet(hit, document.querySelector(`.lr[data-id="${hit.id}"]`) || $("lg"));
      }
    }, true);
    if (typeof chart.subscribeClick === "function") chart.subscribeClick((param) => {
      if (!param || !param.point || !param.seriesData) return;
      const { x, y } = param.point;
      let hit = null, bestDistance = Infinity;
      const tolerance = param.sourceEvent && param.sourceEvent.pointerType === "touch" ? 24 : 16;
      for (const ind of getIndicators()) {
        if (!ind.v) continue;
        for (const series2 of ind.s) {
          const datum = param.seriesData.get(series2);
          if (!datum || typeof datum.value !== "number" || typeof series2.priceToCoordinate !== "function") continue;
          const lineY = series2.priceToCoordinate(datum.value);
          if (lineY == null || !Number.isFinite(lineY)) continue;
          const distance = Math.abs(y - lineY);
          if (distance < bestDistance) {
            bestDistance = distance;
            hit = ind;
          }
        }
      }
      if (!hit || bestDistance > tolerance) {
        lastChartIndicatorTap = null;
        return;
      }
      const now = Date.now(), last = lastChartIndicatorTap;
      if (last && last.id === hit.id && now - last.time <= 600 && Math.hypot(x - last.x, y - last.y) <= 32) {
        lastChartIndicatorTap = null;
        openSet(hit, document.querySelector(`.lr[data-id="${hit.id}"]`) || $("lg"));
      } else lastChartIndicatorTap = { id: hit.id, time: now, x, y };
    });
  }

  // src/indicators/core/engine.js
  var IND = (function() {
    const M = (t) => INDREG.get(t);
    const alertsHost = {
      summaries: (indicator, settings) => typeof window.getIndicatorAlertSummaries === "function" ? window.getIndicatorAlertSummaries(indicator, settings) : [],
      openById: (id) => {
        if (typeof window.openAlertById === "function") window.openAlertById(id);
      },
      openForIndicator: (id, condition) => {
        if (typeof window.openAlertForIndicator === "function") window.openAlertForIndicator(id, condition);
      }
    };
    let inds = [], uid = 0, mkSig = "", tt = 0, setId = 0, wt = 0;
    const save = () => store.set(KEYS.inds, inds.map((i) => ({ t: i.t, p: i.p, v: i.v })));
    const defKey = (t) => KEYS.indicatorDefaultPrefix + t;
    const copyP = (p) => JSON.parse(JSON.stringify(p));
    function remembered(t) {
      const def = M(t).defaults, saved = store.get(defKey(t), null), out = copyP(def);
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) return out;
      for (const k of Object.keys(def))
        if (k in saved && typeof saved[k] === typeof def[k] && (typeof saved[k] !== "number" || Number.isFinite(saved[k]))) out[k] = saved[k];
      return out;
    }
    const remember = (ind) => store.set(defKey(ind.t), copyP(ind.p));
    const forget = (t) => store.set(defKey(t), null);
    const MAXNEED = 5e3;
    const needOf = (i) => Math.min(MAXNEED, M(i.t).need(i.p));
    function applyFull(i) {
      i.settled = state.data.length >= needOf(i);
      apply(i, true);
    }
    function compute(ind) {
      return M(ind.t).calc(state.data, ind.p, ind);
    }
    const candleMarkers = LightweightCharts.createSeriesMarkers(series, []);
    function markers(force) {
      const m = [].concat(...inds.filter((i) => i.v && i.mk).map((i) => i.mk)).sort((a, b) => a.time - b.time), l = m[m.length - 1];
      const sig = m.length + ":" + (l ? l.time + l.shape : "");
      if (!force && sig === mkSig)
        return;
      mkSig = sig;
      candleMarkers.setMarkers(m);
    }
    function apply(ind, full2) {
      const m = M(ind.t);
      if (!full2) {
        const tl = m.tail && state.data.length ? m.tail(state.data, ind.p, ind) : null;
        if (tl) {
          const oldLast = ind.last ? ind.last.slice() : [];
          tl.forEach((pt, i) => {
            if (pt) ind.s[i].update(pt);
          });
          ind.prev = oldLast;
          ind.last = tl.map((pt, i) => pt ? pt.value : ind.last ? ind.last[i] : null);
          axis(ind);
          return;
        }
      }
      const res = compute(ind);
      ind.s.forEach((s, i) => {
        const a = res[i] || [];
        if (full2)
          s.setData(a);
        else if (a.length)
          s.update(a[a.length - 1]);
      });
      ind.prev = res.map((a) => a.length > 1 ? a[a.length - 2].value : null);
      ind.last = res.map((a) => a.length ? a[a.length - 1].value : null);
      axis(ind);
      if (m.markers)
        markers(full2);
    }
    function axis(ind) {
      const m = M(ind.t), s = ind.s[0], v = ind.last ? ind.last[0] : null;
      if (!m.axis) {
        if (ind.pln) {
          s.removePriceLine(ind.pln);
          ind.pln = null;
        }
        return;
      }
      if (!ind.v || v == null) {
        if (ind.pln) {
          s.removePriceLine(ind.pln);
          ind.pln = null;
        }
        return;
      }
      const o = { price: v, color: m.color(ind.p), lineVisible: false, axisLabelVisible: true, title: "" };
      if (ind.pln)
        ind.pln.applyOptions(o);
      else
        ind.pln = s.createPriceLine(o);
    }
    function create(ind) {
      const m = M(ind.t);
      ind.id = ++uid;
      if (m.osc)
        ind.sid = "o" + ind.id;
      ind.s = m.create(ind);
      style(ind);
    }
    let mainTop = 0.08, mainBottom = 0.12;
    function setMainMargins(top, bottom) {
      mainTop = top;
      mainBottom = bottom;
      margins();
    }
    function margins() {
      const os = inds.filter((i) => M(i.t).osc && i.v), n = os.length, v = inds.find((i) => M(i.t).vol && i.v);
      const phone = window.matchMedia("(max-width: 743px)").matches;
      const savedPane = Math.max(12, Math.min(45, Number(store.get(KEYS.rsiPaneHeight, phone ? 15 : 22)))) / 100;
      const h = n ? Math.min(savedPane, (phone ? 0.3 : 0.45) / n) : 0, tot = h * n, vh = v ? Math.min(v.p.ht / 100, 0.8 - tot) : 0;
      os.forEach((o, k) => {
        const t = 1 - tot + k * h;
        o.pane = [t, t + h];
        chart.priceScale(o.sid).applyOptions({ scaleMargins: { top: t + 0.02, bottom: 1 - t - h + 0.02 } });
      });
      if (v)
        chart.priceScale("vol").applyOptions({ scaleMargins: { top: Math.max(0.05, 1 - tot - vh), bottom: tot } });
      chart.priceScale("right").applyOptions({ scaleMargins: { top: mainTop, bottom: tot + (v ? vh + 0.04 : mainBottom) } });
      const th = chart.timeScale().height && chart.timeScale().height() || 28;
      $("osep").innerHTML = os.map((o, k) => `<i class="osc-resize" data-osc-id="${o.id}" role="separator" aria-orientation="horizontal" aria-label="Resize ${M(o.t).name} pane" title="Drag to resize ${M(o.t).name}" style="top:calc((100% - ${th}px)*${1 - tot + k * h})"></i>`).join("");
    }
    function style(ind) {
      const m = M(ind.t);
      m.style(ind);
      axis(ind);
      if (m.osc || m.vol)
        margins();
    }
    chart.applyOptions({ crosshair: { horzLine: { labelVisible: false } } });
    const axMask = document.createElement("div");
    axMask.className = "axmask";
    axMask.hidden = true;
    $("cw").appendChild(axMask);
    const chl = document.createElement("div");
    chl.className = "chl";
    chl.hidden = true;
    $("cw").appendChild(chl);
    chart.subscribeCrosshairMove((param) => {
      const pt = param && param.point, H = $("cw").clientHeight - (chart.timeScale().height && chart.timeScale().height() || 28);
      if (!pt || pt.y < 0 || pt.y > H) {
        chl.hidden = true;
        return;
      }
      const f = pt.y / H, os = inds.find((i) => i.v && M(i.t).osc && i.pane && f >= i.pane[0] && f <= i.pane[1]);
      const v = os ? os.s[0].coordinateToPrice(pt.y) : series.coordinateToPrice(pt.y);
      if (v == null || !Number.isFinite(v)) {
        chl.hidden = true;
        return;
      }
      chl.textContent = os ? v.toFixed(2) : INDKIT.fv(v);
      chl.style.width = chart.priceScale("right").width() + "px";
      chl.style.top = Math.round(pt.y - 9) + "px";
      chl.hidden = false;
    });
    let lgCollapsed = !!store.get(KEYS.lgc, false);
    const lgHead = () => inds.length ? `<div class="lh"><button data-a="c" type="button" aria-label="${lgCollapsed ? "Show" : "Collapse"} indicator list" title="${lgCollapsed ? "Show" : "Collapse"} indicator list"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="${lgCollapsed ? "M3.5 5.5 8 10l4.5-4.5" : "M3.5 10.5 8 6l4.5 4.5"}"/></svg></button></div>` : "";
    function legend() {
      $("lg").innerHTML = lgHead() + (lgCollapsed ? "" : inds.map((i) => `<div class="lr${i.v ? "" : " off"}" data-id="${i.id}"><b style="color:${esc(M(i.t).color(i.p) || "#d1d4dc")}">${esc(M(i.t).label(i))}</b><span class="lv" data-v="${i.id}"></span><span class="lb"><button data-a="v" title="Show / hide">\u{1F441}</button><button data-a="s" title="Settings" aria-label="Settings"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></button><button data-a="x" title="Remove">\u2715</button></span></div>`).join(""));
      vals();
      window.dispatchEvent(new Event("indchange"));
    }
    function vals() {
      for (const i of inds) {
        const el2 = document.querySelector(`[data-v="${i.id}"]`);
        if (!el2)
          continue;
        const g2 = (k) => i.last && i.last[k];
        el2.innerHTML = g2(0) == null ? "" : M(i.t).fmt(i, g2);
      }
    }
    bindIndicatorHitTesting(() => inds, openSet);
    $("lg").onclick = (e) => {
      const b = e.target.closest("button"), r = e.target.closest(".lr");
      if (b && !r && b.dataset.a === "c") {
        lgCollapsed = !lgCollapsed;
        store.set(KEYS.lgc, lgCollapsed);
        legend();
        return;
      }
      if (b && !r && b.dataset.a === "h") {
        const show = !inds.some((i) => i.v);
        inds.forEach((i) => {
          i.v = show;
          style(i);
        });
        markers(true);
        legend();
        save();
        return;
      }
      if (!b || !r)
        return;
      const ind = inds.find((i) => i.id === +r.dataset.id);
      if (!ind)
        return;
      if (b.dataset.a === "s")
        openSet(ind, r);
      else if (b.dataset.a === "v") {
        ind.v = !ind.v;
        style(ind);
        markers(true);
        legend();
        save();
      } else if (b.dataset.a === "x") {
        ind.s.forEach((s) => chart.removeSeries(s));
        M(ind.t).destroy && M(ind.t).destroy(ind);
        inds = inds.filter((i) => i !== ind);
        if (setId === ind.id)
          $("iset").hidden = true;
        margins();
        markers(true);
        legend();
        save();
      }
    };
    const { field } = INDPANEL;
    INDPANEL.bindDrag();
    let setTab = store.get(KEYS.isTab, "inputs") === "style" ? "style" : "inputs";
    function openSet(ind, row) {
      if ($("iset")._alertRefresh) window.removeEventListener("alerts-ui-updated", $("iset")._alertRefresh);
      setId = ind.id;
      const D = M(ind.t), { tabOf } = INDKIT, inputs = D.fields.filter((f) => tabOf(f) === "inputs"), style2 = D.fields.filter((f) => tabOf(f) === "style");
      const alertChoices = D.alerts || [];
      const tabs = [["inputs", "Inputs", inputs], ["style", "Style", style2]].filter((t) => t[2].length);
      if (alertChoices.length) tabs.push(["alerts", "Alerts", []]);
      if (!tabs.some((t) => t[0] === setTab)) setTab = tabs[0][0];
      $("iset").innerHTML = `<div class="ih"><b>${esc(D.name)}</b><button type="button" data-a="close" title="Close settings" aria-label="Close ${esc(D.name)} settings">\u2715</button></div><div class="itabs" role="tablist">${tabs.map((t) => `<button type="button" role="tab" data-itab="${t[0]}" class="${t[0] === setTab ? "on" : ""}" aria-selected="${t[0] === setTab}">${t[1]}</button>`).join("")}</div>` + tabs.filter((t) => t[0] !== "alerts").map((t) => `<div class="ipane" data-ipane="${t[0]}"${t[0] === setTab ? "" : " hidden"}>${t[2].map((f) => field(ind, f)).join("")}</div>`).join("") + (alertChoices.length ? `<div class="ipane ialert-pane" data-ipane="alerts"${setTab === "alerts" ? "" : " hidden"}><div class="ialert-conditions" data-ind-alert-conditions></div><div class="ialert-existing"><div data-ind-alert-list></div></div><div class="ialert-error" data-ind-alert-error></div></div>` : "") + (setTab === "alerts" ? "" : `<div class="if"><button type="button" data-a="def">Reset to Default</button></div>`);
      $("iset").setAttribute("role", "dialog");
      $("iset").setAttribute("aria-label", D.name + " settings");
      $("iset").hidden = false;
      $("iset").querySelector('[data-a="close"]').focus({ preventScroll: true });
      appEvents.emit(APP_EVENTS.MODAL_PANEL_OPENED, { panelType: "indicator" });
      const area = $("cw").getBoundingClientRect(), rr = row.getBoundingClientRect();
      $("iset").style.left = Math.max(0, Math.min(area.width - $("iset").offsetWidth, rr.left - area.left)) + "px";
      $("iset").style.top = Math.max(0, Math.min(area.height - $("iset").offsetHeight, rr.bottom - area.top + 4)) + "px";
      const refreshIndicatorAlertList = () => {
        const host = $("iset").querySelector("[data-ind-alert-list]");
        if (!host) return;
        host.replaceChildren();
        const items = alertsHost.summaries(ind.t, copyP(ind.p));
        if (!items.length) return;
        items.forEach((item) => {
          const card = document.createElement("div");
          card.className = "ialert-existing-item";
          const detail = document.createElement("span");
          detail.textContent = `${item.symbol} \xB7 ${item.summary} \xB7 ${item.interval}`;
          const status = document.createElement("small");
          status.textContent = item.status;
          const edit = document.createElement("button");
          edit.type = "button";
          edit.textContent = "Edit";
          edit.onclick = () => alertsHost.openById(item.id);
          card.append(detail, status, edit);
          host.append(card);
        });
      };
      const conditionHost = $("iset").querySelector("[data-ind-alert-conditions]");
      if (conditionHost) {
        const available = alertIndicators().find((i) => i.id === ind.id);
        (available ? available.alerts : []).forEach((def) => {
          const row2 = document.createElement("div");
          row2.className = "ialert-condition";
          const text2 = document.createElement("span");
          text2.textContent = def.short || def.label;
          text2.title = def.label;
          const create2 = document.createElement("button");
          create2.type = "button";
          create2.dataset.a = "new-ind-alert";
          create2.dataset.condition = def.id;
          create2.textContent = "Create";
          create2.setAttribute("aria-label", "Create alert: " + def.label);
          row2.append(text2, create2);
          conditionHost.append(row2);
        });
      }
      refreshIndicatorAlertList();
      $("iset")._alertRefresh = refreshIndicatorAlertList;
      window.addEventListener("alerts-ui-updated", refreshIndicatorAlertList);
    }
    function changed(ind, keep = true) {
      ind.anchor = null;
      style(ind);
      applyFull(ind);
      markers(true);
      legend();
      save();
      if (keep) remember(ind);
      warm();
    }
    $("iset").addEventListener("input", (e) => {
      const el2 = e.target, k = el2.dataset.k, ind = inds.find((i) => i.id === setId);
      if (!k && !el2.dataset.opacity || !ind)
        return;
      let v;
      if (el2.dataset.opacity) {
        const key = el2.dataset.opacity + "Opacity";
        ind.p[key] = Math.max(0, Math.min(100, +el2.value));
        const out = $("iset").querySelector(`[data-opacity-value="${el2.dataset.opacity}"]`);
        if (out) out.textContent = ind.p[key] + "%";
        changed(ind);
        return;
      }
      if (el2.type === "color" && k) {
        v = el2.value;
        const hex = $("iset").querySelector(`.ihex[data-k="${k}"]`);
        if (hex) hex.value = v;
      } else if (el2.classList.contains("ihex")) {
        if (!/^#[0-9a-f]{6}$/i.test(el2.value)) return;
        v = el2.value;
        const swatch2 = $("iset").querySelector(`[data-color-toggle="${k}"] .icolor-swatch`);
        if (swatch2) swatch2.style.background = v;
      } else if (el2.type === "checkbox")
        v = el2.checked;
      else if (el2.type === "number") {
        v = parseFloat(el2.value);
        if (isNaN(v))
          return;
        v = Math.min(+el2.max, Math.max(+el2.min, v));
        if (+el2.step === 1)
          v = Math.round(v);
      } else
        v = el2.value;
      ind.p[k] = v;
      if (M(ind.t).edited) M(ind.t).edited(ind, k);
      changed(ind);
    });
    function placeColorPalette(toggle, panel) {
      placeColorPanelBesideWindow(panel, toggle, $("iset"));
    }
    $("iset").addEventListener("scroll", (e) => {
      if (e.target.closest?.(".icolor-panel")) return;
      $("iset").querySelectorAll(".icolor-panel:not([hidden])").forEach((p) => {
        if (getComputedStyle(p).position === "fixed") p.hidden = true;
      });
      $("iset").querySelectorAll("[data-color-toggle]").forEach((b) => {
        const panel = $("iset").querySelector(`[data-color-panel="${b.dataset.colorToggle}"]`);
        if (panel?.hidden) b.setAttribute("aria-expanded", "false");
      });
    }, true);
    function dismissSettings() {
      const opener = $("lg").querySelector(`.lr[data-id="${setId}"] button[data-a="s"]`);
      $("iset").hidden = true;
      setId = 0;
      (opener || $("btnInd")).focus({ preventScroll: true });
    }
    $("iset").addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismissSettings();
      }
    });
    $("iset").addEventListener("click", (e) => {
      const tabBtn = e.target.closest("[data-itab]");
      if (tabBtn) {
        setTab = tabBtn.dataset.itab;
        store.set(KEYS.isTab, setTab);
        $("iset").querySelectorAll("[data-itab]").forEach((b) => {
          const on = b === tabBtn;
          b.classList.toggle("on", on);
          b.setAttribute("aria-selected", String(on));
        });
        $("iset").querySelectorAll("[data-ipane]").forEach((p) => {
          p.hidden = p.dataset.ipane !== setTab;
          p.querySelectorAll(".icolor-panel").forEach((x) => {
            x.hidden = true;
          });
        });
        return;
      }
      const toggle = e.target.closest("[data-color-toggle]");
      if (toggle) {
        const k = toggle.dataset.colorToggle, panel = $("iset").querySelector(`[data-color-panel="${k}"]`), wasOpen = panel && !panel.hidden;
        $("iset").querySelectorAll(".icolor-panel").forEach((p) => {
          p.hidden = true;
          p.style.position = "";
        });
        $("iset").querySelectorAll("[data-color-toggle]").forEach((b) => b.setAttribute("aria-expanded", "false"));
        if (panel && !wasOpen) {
          panel.hidden = false;
          panel.style.position = "fixed";
          panel.style.zIndex = "1000";
          panel.style.left = "0px";
          panel.style.top = "0px";
          placeColorPalette(toggle, panel);
          toggle.setAttribute("aria-expanded", "true");
        }
        return;
      }
      const target = e.target.closest("[data-palette]");
      if (target) {
        const ind2 = inds.find((i) => i.id === setId), k = target.dataset.k, v = target.dataset.palette;
        if (ind2 && k) {
          ind2.p[k] = v;
          if (M(ind2.t).edited) M(ind2.t).edited(ind2, k);
          const hex = $("iset").querySelector(`.ihex[data-k="${k}"]`), swatch2 = $("iset").querySelector(`[data-color-toggle="${k}"] .icolor-swatch`);
          if (hex) hex.value = v;
          if (swatch2) swatch2.style.background = v;
          changed(ind2);
        }
        return;
      }
      const action = e.target.closest("button")?.dataset.a, ind = inds.find((i) => i.id === setId);
      if (action === "close") {
        dismissSettings();
      } else if (action === "new-ind-alert" && ind) {
        const condition = e.target.closest("button").dataset.condition;
        alertsHost.openForIndicator(ind.id, condition);
      } else if (action === "def" && ind) {
        forget(ind.t);
        ind.p = copyP(M(ind.t).defaults);
        changed(ind, false);
        openSet(ind, document.querySelector(`.lr[data-id="${ind.id}"]`) || $("lg"));
      }
    });
    INDOSC.bind({ inds: () => inds, M, style, margins });
    INDMENU.bind(add, M);
    appEvents.on(APP_EVENTS.MODAL_PANEL_OPENED, ({ panelType }) => {
      if (panelType !== "indicator" && !$("iset").hidden) {
        $("iset").hidden = true;
        setId = 0;
      }
    });
    document.addEventListener("pointerdown", (e) => {
      if (!$("btnInd").contains(e.target) && !$("imenu").contains(e.target)) {
        $("imenu").hidden = true;
        $("btnInd").setAttribute("aria-expanded", "false");
      }
      if (!$("iset").contains(e.target) && !e.target.closest("#lg,.al-create-backdrop")) {
        $("iset").hidden = true;
        setId = 0;
      }
    }, true);
    function add(t) {
      if (M(t).vol && inds.some((i) => i.t === t))
        return;
      const ind = { t, p: remembered(t), v: true };
      create(ind);
      inds.push(ind);
      margins();
      applyFull(ind);
      legend();
      save();
      warm();
    }
    const need = () => Math.min(MAXNEED, inds.reduce((a, i) => Math.max(a, M(i.t).need(i.p)), 0));
    function warm() {
      clearTimeout(wt);
      wt = setTimeout(() => {
        if (inds.length && state.data.length < need())
          loadOlder();
      }, 0);
    }
    let tn = 0;
    function full() {
      tn = state.data.length;
      inds.forEach(applyFull);
      if (inds.length)
        markers(true);
      vals();
      warm();
    }
    function tick() {
      if (tt || !inds.length)
        return;
      tt = setTimeout(() => {
        tt = 0;
        const n = state.data.length, f = n !== tn;
        tn = n;
        inds.forEach((i) => f ? applyFull(i) : apply(i, false));
        vals();
      }, 100);
    }
    function frame2() {
      const vis = inds.filter((i) => i.v && M(i.t).osc && i.pane);
      if (vis.length) {
        const H = $("cw").clientHeight - (chart.timeScale().height && chart.timeScale().height() || 28), top = Math.round(Math.min(...vis.map((i) => i.pane[0])) * H);
        axMask.hidden = false;
        axMask.style.top = top + "px";
        axMask.style.height = Math.max(0, H - top) + "px";
        axMask.style.width = chart.priceScale("right").width() + "px";
      } else axMask.hidden = true;
      const ctx2 = { H: $("cw").clientHeight, W: chart.priceScale("right").width() + "px" };
      for (const i of inds) {
        const m = M(i.t);
        m.frame && m.frame(i, ctx2);
      }
    }
    function clear() {
      tn = 0;
      inds.forEach((i) => {
        i.s.forEach((s) => s.setData([]));
        i.last = null;
        if (i.pln) {
          i.s[0].removePriceLine(i.pln);
          i.pln = null;
        }
        i.st = null;
        i.anchor = null;
        i.settled = false;
        const m = M(i.t);
        if (m.clear) m.clear(i);
      });
      markers(true);
      vals();
    }
    function colors() {
      inds.filter((i) => i.t === "volume").forEach((i) => apply(i, true));
    }
    const migrate = store.get(KEYS.indsV, 0) < 2;
    store.set(KEYS.indsV, 2);
    function restore(migrating) {
      store.get(KEYS.inds, []).filter((x) => M(x.t)).forEach((x) => {
        const ind = { t: x.t, p: Object.assign({}, M(x.t).defaults, x.p), v: x.v !== false };
        if (x.t === "dmi" && (ind.p.ca === "#ff9800" || ind.p.cp === "#26a69a" && ind.p.cm === "#ef5350" && /^#2962ff$/i.test(ind.p.ca))) Object.assign(ind.p, { cp: "#2962FF", cm: "#FF6D00", ca: "#F23645" });
        if (migrating && "w" in ind.p)
          ind.p.w = 1;
        create(ind);
        inds.push(ind);
      });
      margins();
      legend();
    }
    restore(migrate);
    function reload() {
      inds.forEach((i) => {
        i.s.forEach((s) => chart.removeSeries(s));
        M(i.t).destroy && M(i.t).destroy(i);
        if (i.pln) i.pln = null;
      });
      inds = [];
      $("iset").hidden = true;
      setId = 0;
      restore(false);
      markers(true);
      if (state.data.length)
        full();
    }
    let relT = 0;
    addEventListener("storage", (e) => {
      if (e.key !== KEYS.inds)
        return;
      clearTimeout(relT);
      relT = setTimeout(reload, 60);
    });
    function removeAll() {
      inds.forEach((i) => {
        i.s.forEach((s) => chart.removeSeries(s));
        M(i.t).destroy && M(i.t).destroy(i);
      });
      inds = [];
      $("iset").hidden = true;
      setId = 0;
      margins();
      markers(true);
      legend();
      save();
    }
    function setVisible(show) {
      inds.forEach((i) => {
        i.v = show;
        style(i);
      });
      markers(true);
      legend();
      save();
    }
    const publicAlertDef = (d2) => ({ id: d2.id, label: d2.label, params: (d2.params || []).map((x) => ({ k: x.k, l: x.l, min: x.min, max: x.max, step: x.step, def: x.def })), group: d2.group || "" });
    const alertIndicators = () => inds.filter((i) => Array.isArray(M(i.t).alerts) && M(i.t).alerts.some((a) => !a.hidden)).map((i) => ({ id: i.id, indicator: i.t, name: M(i.t).name, settings: copyP(i.p), alerts: M(i.t).alerts.filter((a) => !a.hidden && (!a.available || a.available(i.p))).map(publicAlertDef) }));
    const { alertConfigError, alertSignalsFor } = INDALERT.create(M, copyP);
    const count = () => inds.length;
    const allHidden = () => inds.length > 0 && inds.every((i) => !i.v);
    return { setMainMargins, full, tick, clear, colors, frame: frame2, removeAll, need, setVisible, count, allHidden, reload, alertSignalsFor, alertConfigError, alertIndicators };
  })();
  features.indicators = IND;

  // src/drawings/core/math.js
  function fmtPrice(p, dec = 2) {
    const v = +p;
    if (!Number.isFinite(v)) return "";
    const a = Math.abs(v);
    const want = a >= 1e3 ? 2 : a >= 100 ? 3 : a >= 1 ? 4 : a >= 0.1 ? 5 : a >= 0.01 ? 6 : a >= 1e-3 ? 7 : 8;
    const keep = Math.max(0, Math.min(8, dec | 0));
    const places = Math.min(8, Math.max(keep, want));
    let t = v.toFixed(places);
    if (places > keep) {
      t = t.replace(/0+$/, "");
      const i = t.indexOf(".");
      const have = i < 0 ? 0 : t.length - i - 1;
      if (have < keep) t = v.toFixed(keep);
      else if (t.endsWith(".")) t = t.slice(0, -1);
    }
    return t;
  }
  var dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function distToSegment(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    if (l2 === 0) return dist(p, a);
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  }
  function clipLine(a, b, r, mode2) {
    const dx = b.x - a.x, dy = b.y - a.y;
    if (dx === 0 && dy === 0) return null;
    let t0 = mode2 === "line" ? -Infinity : 0, t1 = mode2 === "segment" ? 1 : Infinity;
    const p = [-dx, dx, -dy, dy], q = [a.x - r.x, r.x + r.w - a.x, a.y - r.y, r.y + r.h - a.y];
    for (let i = 0; i < 4; i++) {
      if (p[i] === 0) {
        if (q[i] < 0) return null;
        continue;
      }
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
    if (t0 > t1) return null;
    return [{ x: a.x + t0 * dx, y: a.y + t0 * dy }, { x: a.x + t1 * dx, y: a.y + t1 * dy }];
  }
  function pointInPolygon(p, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if (a.y > p.y !== b.y > p.y && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }
  function normRect(a, b) {
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
  }
  function distToPolyline(p, pts2, closed = false) {
    let m = Infinity;
    for (let i = 0; i < pts2.length - 1; i++) m = Math.min(m, distToSegment(p, pts2[i], pts2[i + 1]));
    if (closed && pts2.length > 2) m = Math.min(m, distToSegment(p, pts2[pts2.length - 1], pts2[0]));
    return m;
  }
  function simplify(pts2, eps) {
    const n = pts2.length;
    if (n < 3) return pts2.slice();
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const stack = [0, n - 1];
    while (stack.length) {
      const hi = stack.pop(), lo = stack.pop();
      let idx = -1, dmax = eps;
      for (let i = lo + 1; i < hi; i++) {
        const d2 = distToSegment(pts2[i], pts2[lo], pts2[hi]);
        if (d2 > dmax) {
          dmax = d2;
          idx = i;
        }
      }
      if (idx > 0) {
        keep[idx] = 1;
        stack.push(lo, idx, idx, hi);
      }
    }
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(pts2[i]);
    return out;
  }
  function arrowHead(from, tip, size) {
    const ang = Math.atan2(tip.y - from.y, tip.x - from.x), s = Math.PI / 7;
    return [
      tip,
      { x: tip.x - size * Math.cos(ang - s), y: tip.y - size * Math.sin(ang - s) },
      { x: tip.x - size * Math.cos(ang + s), y: tip.y - size * Math.sin(ang + s) }
    ];
  }

  // src/drawings/core/tool-common.js
  var F = {
    color: { key: "style.color", label: "Color", type: "color" },
    width: { key: "style.width", label: "Line width", type: "number", min: 1, max: 8, step: 1 },
    dash: { key: "style.dash", label: "Line style", type: "select", options: ["solid", "dashed", "dotted"] },
    fill: { key: "style.fill", label: "Fill color", type: "color" },
    fillOp: { key: "style.fillOpacity", label: "Fill opacity", type: "number", min: 0, max: 1, step: 0.05 },
    textColor: { key: "style.textColor", label: "Text color", type: "color" },
    fontSize: { key: "style.fontSize", label: "Font size", type: "number", min: 8, max: 48, step: 1 },
    extL: { key: "style.extL", label: "Extend left", type: "bool" },
    extR: { key: "style.extR", label: "Extend right", type: "bool" }
  };
  var LINE_F = [F.color, F.width, F.dash];
  var FILL_F = [F.color, F.width, F.dash, F.fill, F.fillOp];
  function pts(c, d2) {
    const out = [];
    for (const a of d2.points) {
      const p = c.px(a);
      if (!p) return null;
      out.push(p);
    }
    return out;
  }
  var strokeOf = (s) => ({ stroke: s.color, w: s.width, dash: s.dash });
  var fillOf = (s) => ({ fill: s.fill, fo: s.fillOpacity });
  var label = (c, at, text2, s, extra = {}) => ({ k: "text", at, text: text2, size: s.fontSize - 1, color: s.textColor, hit: "none", ...extra });
  function lineThrough(c, a, b, mode2, s) {
    const r = { x: c.plot.x - 5, y: c.plot.y - 5, w: c.plot.w + 10, h: c.plot.h + 10 };
    const seg = clipLine(a, b, r, mode2);
    return seg ? [{ k: "line", a: seg[0], b: seg[1], ...s }] : [];
  }
  var hLine = (c, y, x0, s) => ({ k: "line", a: { x: x0 == null ? c.plot.x : Math.max(c.plot.x, x0), y }, b: { x: c.plot.x + c.plot.w, y }, ...s });
  var lerpPt = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

  // src/drawings/core/finance.js
  function calcPosition(i) {
    const dir = i.side === "long" ? 1 : -1;
    const riskPerUnit = (i.entry - i.stop) * dir;
    const rewardPerUnit = (i.target - i.entry) * dir;
    const valid = riskPerUnit > 0 && rewardPerUnit > 0;
    const riskAmount = i.account * i.riskPct / 100;
    const lev = i.leverage && i.leverage > 0 ? i.leverage : 1;
    const fee = (i.feePct ?? 0) / 100;
    const qty = riskPerUnit > 0 ? riskAmount / (riskPerUnit + fee * (i.entry + i.stop)) : 0;
    const notional = qty * i.entry;
    const feeIn = notional * fee, feeOutStop = qty * i.stop * fee, feeOutTp = qty * i.target * fee;
    return {
      valid,
      riskPerUnit,
      rewardPerUnit,
      rr: riskPerUnit > 0 ? rewardPerUnit / riskPerUnit : 0,
      riskAmount,
      qty,
      notional,
      margin: notional / lev,
      stopPct: (i.stop - i.entry) / i.entry * 100,
      targetPct: (i.target - i.entry) / i.entry * 100,
      lossAtStop: -(qty * riskPerUnit) - feeIn - feeOutStop,
      profitAtTarget: qty * rewardPerUnit - feeIn - feeOutTp,
      breakevenPct: fee * 2 * 100
    };
  }
  function positionOutcome(side2, stop, target, bars) {
    for (const b of bars) {
      const hitSl = side2 === "long" ? b.low <= stop : b.high >= stop;
      const hitTp = side2 === "long" ? b.high >= target : b.low <= target;
      if (hitSl) return "sl";
      if (hitTp) return "tp";
    }
    return "open";
  }
  function measure(p1, p22, barSeconds, decimals) {
    const priceDiff = p22.price - p1.price;
    const pct = p1.price !== 0 ? priceDiff / p1.price * 100 : 0;
    const seconds = p22.time - p1.time;
    const bars = barSeconds > 0 ? Math.round(seconds / barSeconds) : 0;
    const sg = priceDiff >= 0 ? "+" : "\u2212";
    return { priceDiff, pct, bars, seconds, text: `${sg}${Math.abs(priceDiff).toFixed(decimals)} (${sg}${Math.abs(pct).toFixed(2)}%)  ${bars} bars, ${fmtDuration(seconds)}` };
  }
  function fmtDuration(sec) {
    let s = Math.abs(Math.round(sec));
    const d2 = Math.floor(s / 86400);
    s -= d2 * 86400;
    const h = Math.floor(s / 3600);
    s -= h * 3600;
    const m = Math.floor(s / 60);
    const parts = [];
    if (d2) parts.push(`${d2}d`);
    if (h) parts.push(`${h}h`);
    if (m || !parts.length) parts.push(`${m}m`);
    return parts.join(" ");
  }
  var FIB_RETRACE = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  function fibPrice(p1, p22, level, logScale = false) {
    if (logScale && p1 > 0 && p22 > 0) return Math.exp(Math.log(p22) + (Math.log(p1) - Math.log(p22)) * level);
    return p22 + (p1 - p22) * level;
  }

  // src/drawings/tools/lines.js
  var mode = (d2) => d2.style.extL && d2.style.extR ? "line" : d2.style.extL || d2.style.extR ? "ray" : "segment";
  function trendPrims(c, d2) {
    const p = pts(c, d2);
    if (!p) return [];
    const [a, b] = p, m = mode(d2), s = strokeOf(d2.style);
    const out = m === "ray" && d2.style.extL ? lineThrough(c, b, a, "ray", s) : lineThrough(c, a, b, m, s);
    return out;
  }
  var LABEL_MIDDLE = 0.5;
  var lineLabel = (c, d2, a, b, text2) => label(c, lerpPt(a, b, d2.props.labelT ?? LABEL_MIDDLE), text2, d2.style, { anchor: "middle", vAlign: "middle", bg: d2.style.color, drag: { a, b } });
  var trendFields = [...LINE_F, F.extL, F.extR, { key: "props.labels", label: "Show label", type: "bool" }];
  var trend = {
    type: "trend",
    label: "Trend line",
    group: "lines",
    icon: "trend",
    points: 2,
    hotkey: "Alt+T",
    fields: trendFields,
    props: { labels: false },
    build(c, d2) {
      const out = trendPrims(c, d2), p = pts(c, d2);
      if (p && d2.props.labels) {
        const m = measure(d2.points[0], d2.points[1], c.barSec, c.dec);
        out.push(lineLabel(c, d2, p[0], p[1], m.text));
      }
      return out;
    }
  };
  var arrow = {
    type: "arrow",
    label: "Arrow",
    group: "lines",
    icon: "arrow",
    points: 2,
    fields: LINE_F,
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      const h = arrowHead(p[0], p[1], 8 + d2.style.width * 2);
      return [
        { k: "line", a: p[0], b: p[1], ...strokeOf(d2.style) },
        { k: "poly", pts: h, closed: true, stroke: d2.style.color, w: 1, fill: d2.style.color, fo: 1, hit: "none" }
      ];
    }
  };
  var priceTxt = (c, d2) => c.price(d2.points[0].price);
  var hline = {
    type: "hline",
    label: "Horizontal line",
    group: "lines",
    icon: "hline",
    points: 1,
    hotkey: "Alt+H",
    fields: [
      ...LINE_F,
      F.textColor,
      F.fontSize
    ],
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      const line = hLine(c, p[0].y, null, strokeOf(d2.style));
      const priceLabel = label(c, { x: c.plot.x + c.plot.w - 8, y: p[0].y - 8 }, priceTxt(c, d2), d2.style, { anchor: "end", vAlign: "bottom" });
      return [line, priceLabel];
    }
  };
  var hray = {
    type: "hray",
    label: "Horizontal ray",
    hotkey: "Alt+J",
    group: "lines",
    icon: "hray",
    points: 1,
    fields: [...LINE_F, F.textColor, F.fontSize],
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      const line = hLine(c, p[0].y, p[0].x, strokeOf(d2.style));
      const priceLabel = label(c, { x: c.plot.x + c.plot.w - 8, y: p[0].y - 8 }, priceTxt(c, d2), d2.style, { anchor: "end", vAlign: "bottom" });
      return [line, priceLabel];
    }
  };
  var vline = {
    type: "vline",
    label: "Vertical line",
    group: "lines",
    icon: "vline",
    points: 1,
    hotkey: "Alt+V",
    fields: LINE_F,
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      return [{ k: "line", a: { x: p[0].x, y: c.plot.y }, b: { x: p[0].x, y: c.plot.y + c.plot.h }, ...strokeOf(d2.style) }];
    }
  };
  function vOffset(a, b, p) {
    if (b.x === a.x) return 0;
    return p.y - (a.y + (b.y - a.y) * (p.x - a.x) / (b.x - a.x));
  }
  var pchannel = {
    type: "pchannel",
    label: "Parallel channel",
    group: "channels",
    icon: "pchannel",
    points: 3,
    fields: [
      ...FILL_F,
      F.extL,
      F.extR,
      { key: "props.median", label: "Median line", type: "bool" }
    ],
    props: { median: true },
    style: { fillOpacity: 0.1 },
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      const [a, b, q] = p, off = vOffset(a, b, q);
      const a2 = { x: a.x, y: a.y + off };
      const far = 1e4, dx = b.x - a.x || 1e-6, k = (b.y - a.y) / dx;
      const L = d2.style.extL ? a.x - far : a.x, R = d2.style.extR ? b.x + far : b.x;
      const at = (base, x) => ({ x, y: base.y + k * (x - base.x) });
      const A = at(a, L), B = at(a, R), A2 = at(a2, L), B2 = at(a2, R);
      const out = [{ k: "poly", pts: [A, B, B2, A2], closed: true, ...fillOf(d2.style), hit: "fill" }];
      const st = strokeOf(d2.style);
      out.push(...lineThrough(c, A, B, "segment", st), ...lineThrough(c, A2, B2, "segment", st));
      if (d2.props.median) out.push(...lineThrough(c, lerpPt(A, A2, 0.5), lerpPt(B, B2, 0.5), "segment", { ...st, dash: "dashed", w: 1 }));
      return out;
    }
  };
  var LINE_TOOLS = [trend, hline, hray, vline, arrow, pchannel];

  // src/drawings/tools/shapes.js
  var rect = {
    type: "rect",
    label: "Rectangle",
    group: "shapes",
    icon: "rect",
    points: 2,
    fields: FILL_F,
    hotkey: "Alt+Shift+R",
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      return [{ k: "rect", r: normRect(p[0], p[1]), ...strokeOf(d2.style), ...fillOf(d2.style) }];
    }
  };
  var brush = {
    type: "brush",
    label: "Brush",
    group: "shapes",
    icon: "brush",
    points: "free",
    minPoints: 2,
    fields: LINE_F,
    style: { width: 2 },
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      return [{ k: "poly", pts: p, ...strokeOf(d2.style) }];
    }
  };
  var SHAPE_TOOLS = [brush, rect];

  // src/drawings/tools/position.js
  function positionInput(d2, side2) {
    return {
      side: side2,
      entry: d2.points[0].price,
      stop: d2.points[2].price,
      target: d2.points[1].price,
      account: d2.props.account,
      riskPct: d2.props.riskPct,
      leverage: d2.props.leverage,
      feePct: d2.props.feePct
    };
  }
  function positionResult(d2, side2) {
    return calcPosition(positionInput(d2, side2));
  }
  var GREEN = "#089981";
  var RED = "#f23645";
  var MIN_W = 6;
  function posGeom(d2, fallbackSec) {
    const P = d2.points, et = P[0].time;
    const rt = P[3] && P[3].time > et ? P[3].time : et + (fallbackSec || 60);
    return { et, rt, ep: P[0].price, tp: P[1].price, sp: P[2].price };
  }
  function posSync(d2) {
    const P = d2.points;
    P[1].time = P[0].time;
    P[2].time = P[0].time;
    P[3].price = P[0].price;
  }
  var tickOf = (m) => Math.pow(10, -(m && m.decimals ? m.decimals() : 2));
  var clean = (v) => +Number(v).toFixed(10);
  var mk = (side2) => ({
    type: side2,
    label: side2 === "long" ? "Long position" : "Short position",
    group: "position",
    icon: side2,
    points: 1,
    hotkey: side2 === "long" ? "Ctrl+Alt+Shift+L" : "Ctrl+Alt+Shift+S",
    hideCoords: true,
    fields: [
      { key: "points.0.price", label: "Entry price", type: "number", step: "any", get: (d2, m) => fmtPrice(d2.points[0].price, m.decimals()), set: (d2, v, m) => {
        const dir = side2 === "long" ? 1 : -1, tick = tickOf(m), P = d2.points;
        const lo = (dir > 0 ? P[2].price : P[1].price) + tick, hi = (dir > 0 ? P[1].price : P[2].price) - tick;
        P[0].price = Math.min(Math.max(v, lo), Math.max(lo, hi));
        P[3].price = P[0].price;
      } },
      { key: "points.2.price", label: "Stop loss", type: "number", step: "any", get: (d2, m) => fmtPrice(d2.points[2].price, m.decimals()), set: (d2, v, m) => {
        const dir = side2 === "long" ? 1 : -1, lim = d2.points[0].price - dir * tickOf(m);
        d2.points[2].price = dir > 0 ? Math.min(v, lim) : Math.max(v, lim);
      } },
      { key: "points.1.price", label: "Take profit", type: "number", step: "any", get: (d2, m) => fmtPrice(d2.points[1].price, m.decimals()), set: (d2, v, m) => {
        const dir = side2 === "long" ? 1 : -1, lim = d2.points[0].price + dir * tickOf(m);
        d2.points[1].price = dir > 0 ? Math.max(v, lim) : Math.min(v, lim);
      } },
      { key: "points.rr", label: "Risk/Reward ratio", type: "number", min: 0.01, step: "any", get: (d2) => {
        const k = Math.abs(d2.points[0].price - d2.points[2].price);
        return k > 0 ? +(Math.abs(d2.points[1].price - d2.points[0].price) / k).toFixed(2) : 0;
      }, set: (d2, v) => {
        const k = Math.abs(d2.points[0].price - d2.points[2].price);
        if (k > 0) d2.points[1].price = clean(d2.points[0].price + (side2 === "long" ? 1 : -1) * k * Math.max(0.01, v));
      } },
      { key: "props.profitColor", label: "Profit color", type: "color", get: (d2) => d2.props.profitColor || GREEN },
      { key: "props.stopColor", label: "Stop color", type: "color", get: (d2) => d2.props.stopColor || RED }
    ],
    props: { account: 1e4, riskPct: 1, leverage: 1, feePct: 0, qtyDec: 3, currency: "USDT", profitColor: GREEN, stopColor: RED },
    style: { fontSize: 12 },
    /** Default geometry: stop 3% away, target 3% away (R/R 1); width = up to 20 bars of the creation timeframe, kept inside the visible plot. */
    init(d2, m) {
      const e = d2.points[0], dir = side2 === "long" ? 1 : -1, sec = m.barSec();
      const xe = m.timeToX(e.time), xn = m.timeToX(e.time + sec), pl = m.plot();
      const px = xe == null || xn == null ? null : xn - xe;
      let n = 20;
      if (xe != null && px > 0) n = Math.max(5, Math.min(20, Math.floor((pl.x + pl.w - 24 - xe) / px)));
      d2.points = [e, { time: e.time, price: e.price * (1 + dir * 0.03) }, { time: e.time, price: e.price * (1 - dir * 0.03) }, { time: e.time + sec * n, price: e.price }];
      posSync(d2);
    },
    /** Handle drag: entry moves alone (stays between stop and target), target/stop never cross the entry, right handle sets the width and also moves the entry up/down. */
    /* Keep entry, stop and target ordered during every drag; the mapper supplies price/time values rather than pixel deltas. */
    dragHandle(d2, idx, a, m) {
      const P = d2.points, e = P[0], tick = tickOf(m), dir = side2 === "long" ? 1 : -1, sec = m.barSec();
      const clampEntry = (price) => {
        const lo = (dir > 0 ? P[2].price : P[1].price) + tick, hi = (dir > 0 ? P[1].price : P[2].price) - tick;
        return Math.min(Math.max(price, lo), Math.max(lo, hi));
      };
      if (idx === 0) {
        P[0].price = clampEntry(a.price);
        P[0].time = Math.min(a.time, P[3].time - sec);
      } else if (idx === 1) {
        const lim = e.price + dir * tick;
        P[1].price = dir > 0 ? Math.max(a.price, lim) : Math.min(a.price, lim);
      } else if (idx === 2) {
        const lim = e.price - dir * tick;
        P[2].price = dir > 0 ? Math.min(a.price, lim) : Math.max(a.price, lim);
      } else {
        P[0].price = clampEntry(a.price);
        P[3].time = Math.max(a.time, e.time + sec);
      }
      posSync(d2);
    },
    handles(c, d2) {
      const g2 = posGeom(d2, c.barSec);
      const x0 = c.m.timeToX(g2.et), x1r = c.m.timeToX(g2.rt), ey = c.m.priceToY(g2.ep), ty = c.m.priceToY(g2.tp), sy = c.m.priceToY(g2.sp);
      if (x0 == null || x1r == null || ey == null || ty == null || sy == null) return [null, null, null, null];
      const right = c.plot.x + c.plot.w, x1 = Math.max(x1r, x0 + MIN_W), xr = Math.max(Math.min(x1, right - 12), x0 + MIN_W);
      const xm = Math.max(x0 + 6, Math.min((x0 + x1) / 2, right - 40, xr - 24));
      return [{ x: x0, y: ey }, { x: xm, y: ty }, { x: xm, y: sy }, { x: xr, y: ey }];
    },
    /* Outcome shading is based only on bars after entry and inside the position time span; future bars are not implied. */
    build(c, d2) {
      const g2 = posGeom(d2, c.barSec);
      const X0 = c.m.timeToX(g2.et), X1 = c.m.timeToX(g2.rt), ey = c.m.priceToY(g2.ep), ty = c.m.priceToY(g2.tp), sy = c.m.priceToY(g2.sp);
      if (X0 == null || X1 == null || ey == null || ty == null || sy == null) return [];
      const x0 = X0, x1 = Math.max(X1, X0 + MIN_W);
      const r = positionResult(d2, side2), gc = d2.props.profitColor || GREEN, rc = d2.props.stopColor || RED;
      const after = c.bars.filter((b) => b.time > g2.et && b.time <= g2.rt);
      const out = r.valid ? positionOutcome(side2, g2.sp, g2.tp, after) : "open";
      const prims = [
        { k: "rect", r: { x: x0, y: Math.min(ey, ty), w: x1 - x0, h: Math.abs(ty - ey) }, fill: gc, fo: out === "tp" ? 0.3 : 0.12, hit: "fill" },
        { k: "rect", r: { x: x0, y: Math.min(ey, sy), w: x1 - x0, h: Math.abs(sy - ey) }, fill: rc, fo: out === "sl" ? 0.3 : 0.12, hit: "fill" }
      ];
      const mainLines = [
        { k: "line", a: { x: x0, y: ey }, b: { x: x1, y: ey }, stroke: "#b2b5be", w: 2 },
        { k: "line", a: { x: x0, y: ty }, b: { x: x1, y: ty }, stroke: gc, w: 2 },
        { k: "line", a: { x: x0, y: sy }, b: { x: x1, y: sy }, stroke: rc, w: 2 }
      ];
      if (r.valid && r.rr >= 1) {
        const e0 = d2.points[0].price, riskP = Math.abs(e0 - d2.points[2].price), dirP = side2 === "long" ? 1 : -1, tgt = d2.points[1].price;
        let lastY = ey;
        for (let k = 1; k <= Math.min(5e3, Math.floor(r.rr + 1e-9)); k++) {
          const pr = e0 + dirP * riskP * k;
          if (!(pr > 0) || (dirP > 0 ? pr >= tgt : pr <= tgt)) continue;
          const y = c.m.priceToY(pr);
          if (y == null || Math.abs(y - ty) < 1 || Math.abs(y - ey) < 1) continue;
          if (y < Math.min(ey, ty) - 0.5 || y > Math.max(ey, ty) + 0.5) continue;
          if (Math.abs(y - lastY) < 12 || Math.abs(y - ty) < 12) continue;
          lastY = y;
          prims.push({ k: "line", a: { x: x0, y }, b: { x: x1, y }, stroke: gc, w: 1, op: 0.55, hit: "none" });
          prims.push({ k: "text", at: { x: x1 - 4, y: y - 2 }, text: `RR${k}`, size: 10, color: gc, anchor: "end", vAlign: "bottom", hit: "none" });
        }
      }
      const room = c.plot.x + c.plot.w - x1, inside = room < 56, visible = x1 >= c.plot.x && x0 <= c.plot.x + c.plot.w;
      const num2 = (y, price, col) => {
        if (visible) prims.push(label(c, { x: inside ? x1 - 4 : x1 + 6, y: inside ? y - 2 : y }, c.price(price), d2.style, { anchor: inside ? "end" : "start", vAlign: inside ? "bottom" : "middle", size: 10, color: col, hit: "none" }));
      };
      num2(ey, d2.points[0].price, "#d1d4dc");
      num2(ty, d2.points[1].price, gc);
      num2(sy, d2.points[2].price, rc);
      prims.push(...mainLines);
      return prims;
    }
  });
  var long = mk("long");
  var short = mk("short");
  var POSITION_TOOLS = [long, short];

  // src/drawings/tools/fib.js
  var PALETTE = ["#787b86", "#f23645", "#ff9800", "#4caf50", "#089981", "#00bcd4", "#787b86", "#2962ff", "#9c27b0", "#e91e63", "#f23645", "#ff9800", "#4caf50", "#089981"];
  var mkLevels = (vals) => vals.map((v, i) => ({ v, on: true, color: PALETTE[i % PALETTE.length] }));
  var lv = (d2) => d2.props.levels.filter((l) => l.on);
  var fmtL = (v) => (+v.toFixed(3)).toString();
  var LV_F = { key: "props.levels", label: "Levels", type: "levels" };
  var bgFields = [
    F.color,
    F.width,
    F.dash,
    F.extL,
    F.extR,
    { key: "props.bg", label: "Background", type: "bool" },
    { key: "props.price", label: "Show prices", type: "bool" },
    F.textColor,
    LV_F
  ];
  function bands(c, d2, rows, x0, x1) {
    const out = [];
    const ys = rows.map((r) => c.px({ time: d2.points[0].time, price: r.price })?.y);
    if (ys.some((y) => y == null)) return out;
    let L = x0, R = x1;
    if (d2.style.extL) L = c.plot.x;
    if (d2.style.extR) R = c.plot.x + c.plot.w;
    if (d2.props.bg) for (let i = 0; i < rows.length - 1; i++) {
      const ya = ys[i], yb = ys[i + 1];
      out.push({ k: "rect", r: { x: L, y: Math.min(ya, yb), w: R - L, h: Math.abs(yb - ya) }, fill: rows[i + 1].color, fo: 0.08, hit: "none" });
    }
    rows.forEach((r, i) => {
      out.push({ k: "line", a: { x: L, y: ys[i] }, b: { x: R, y: ys[i] }, stroke: r.color, w: d2.style.width, dash: d2.style.dash });
      out.push(label(c, { x: L + 4, y: ys[i] - 8 }, `${fmtL(r.v)}${d2.props.price ? " (" + c.price(r.price) + ")" : ""}`, d2.style, { color: r.color }));
    });
    return out;
  }
  var fibret = {
    type: "fibret",
    label: "Fib retracement",
    group: "fib",
    icon: "fibret",
    points: 2,
    hotkey: "Alt+F",
    fields: bgFields,
    props: { levels: mkLevels(FIB_RETRACE), bg: true, price: true, reverse: false },
    style: { color: "#787b86", width: 1 },
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      const [a, b] = d2.points, rows = lv(d2).map((l) => ({ v: l.v, price: fibPrice(a.price, b.price, d2.props.reverse ? 1 - l.v : l.v), color: l.color }));
      const x0 = Math.min(p[0].x, p[1].x), x1 = Math.max(p[0].x, p[1].x);
      return [...bands(c, d2, rows, x0, x1), { k: "line", a: p[0], b: p[1], stroke: "#787b86", w: 1, dash: "dashed" }];
    }
  };
  var FIB_TOOLS = [fibret];

  // src/drawings/tools/annotations.js
  var TXT = [
    { key: "props.text", label: "Text", type: "textarea" },
    F.textColor,
    F.fontSize,
    { key: "props.bold", label: "Bold", type: "bool" }
  ];
  var text = {
    type: "text",
    label: "Text",
    group: "annot",
    icon: "text",
    points: 1,
    editsText: true,
    hotkey: "Alt+X",
    fields: [...TXT, { key: "props.bg", label: "Background", type: "bool" }, F.fill],
    props: { text: "Text", bold: false, bg: false },
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      return [label(c, p[0], d2.props.text || " ", { ...d2.style, fontSize: d2.style.fontSize + 1 }, { hit: "both", bold: d2.props.bold, bg: d2.props.bg ? d2.style.fill : void 0, vAlign: "middle" })];
    }
  };
  var pricelabel = {
    type: "pricelabel",
    label: "Price label",
    group: "annot",
    icon: "pricelabel",
    points: 1,
    fields: [F.color, F.textColor, F.fontSize],
    style: { color: "#2962ff", textColor: "#ffffff" },
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      return [
        { k: "poly", pts: [p[0], { x: p[0].x + 8, y: p[0].y - 8 }, { x: p[0].x + 8, y: p[0].y + 8 }], closed: true, fill: d2.style.color, fo: 1, stroke: d2.style.color, w: 1, hit: "both" },
        label(c, { x: p[0].x + 8, y: p[0].y }, c.price(d2.points[0].price), d2.style, { bg: d2.style.color, hit: "both", bold: true })
      ];
    }
  };
  var flag = {
    type: "flag",
    label: "Flag mark",
    group: "annot",
    icon: "flag",
    points: 1,
    fields: [F.color, { key: "props.text", label: "Text", type: "text" }, F.textColor],
    props: { text: "" },
    style: { color: "#f7a600" },
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      const { x, y } = p[0];
      const out = [
        { k: "line", a: { x, y }, b: { x, y: y - 26 }, stroke: d2.style.color, w: 2 },
        { k: "poly", pts: [{ x, y: y - 26 }, { x: x + 18, y: y - 21 }, { x, y: y - 14 }], closed: true, fill: d2.style.color, fo: 1, stroke: d2.style.color, w: 1, hit: "both" }
      ];
      if (d2.props.text) out.push(label(c, { x: x + 22, y: y - 20 }, d2.props.text, d2.style));
      return out;
    }
  };
  var arrowMark = (type, up) => ({
    type,
    label: up ? "Arrow marker up" : "Arrow marker down",
    group: "annot",
    icon: up ? "arrowup" : "arrowdown",
    points: 1,
    fields: [F.color, { key: "props.text", label: "Text", type: "text" }, F.textColor],
    props: { text: "" },
    style: { color: up ? "#089981" : "#f23645", fillOpacity: 1 },
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      const { x, y } = p[0], s = up ? 1 : -1, h = 26;
      const out = [{
        k: "poly",
        closed: true,
        fill: d2.style.color,
        fo: 1,
        stroke: d2.style.color,
        w: 1,
        hit: "both",
        pts: [{ x, y: y + 2 * s * 0 }, { x: x + 9, y: y + s * 11 }, { x: x + 3.5, y: y + s * 11 }, { x: x + 3.5, y: y + s * h }, { x: x - 3.5, y: y + s * h }, { x: x - 3.5, y: y + s * 11 }, { x: x - 9, y: y + s * 11 }]
      }];
      if (d2.props.text) out.push(label(c, { x, y: y + s * (h + 10) }, d2.props.text, d2.style, { anchor: "middle" }));
      return out;
    }
  });
  var arrowup = arrowMark("arrowup", true);
  var arrowdown = arrowMark("arrowdown", false);
  var ANNOT_TOOLS = [text, pricelabel, arrowup, arrowdown, flag];

  // src/drawings/tools/measure.js
  var UP = "#2962ff";
  var DN = "#f23645";
  var colorOf = (up) => up ? UP : DN;
  var mfields = [F.textColor, F.fontSize, { key: "props.up", label: "Up color", type: "color" }, { key: "props.dn", label: "Down color", type: "color" }];
  var cols = (d2, up) => (up ? d2.props.up : d2.props.dn) || colorOf(up);
  var fmtVol = (v) => v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e3 ? (v / 1e3).toFixed(2) + "K" : v.toFixed(0);
  var measureTool = {
    type: "measure",
    label: "Measure (price, % and time)",
    group: "measure",
    icon: "measure",
    points: 2,
    hotkey: "Alt+M",
    fields: mfields,
    props: { up: UP, dn: DN },
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      const m = measure(d2.points[0], d2.points[1], c.barSec, c.dec), col = cols(d2, m.priceDiff >= 0), r = normRect(p[0], p[1]);
      const mx = (p[0].x + p[1].x) / 2, my = (p[0].y + p[1].y) / 2, h = arrowHead({ x: mx, y: p[0].y }, { x: mx, y: p[1].y }, 8), hx = arrowHead({ x: p[0].x, y: my }, { x: p[1].x, y: my }, 8);
      const sg = m.priceDiff >= 0 ? "+" : "\u2212", t0 = Math.min(d2.points[0].time, d2.points[1].time), t1 = Math.max(d2.points[0].time, d2.points[1].time);
      let vol = 0;
      for (const b of c.bars) {
        if (b.time > t1) break;
        if (b.time >= t0) vol += b.v || 0;
      }
      const txt = `${sg}${Math.abs(m.priceDiff).toFixed(c.dec)} (${sg}${Math.abs(m.pct).toFixed(2)}%)
${m.bars} bars, ${fmtDuration(m.seconds)}` + (vol ? `
Vol ${fmtVol(vol)}` : "");
      return [
        { k: "rect", r, fill: col, fo: 0.2, stroke: col, w: 1 },
        { k: "line", a: { x: mx, y: p[0].y }, b: { x: mx, y: p[1].y }, stroke: col, w: 1, hit: "none" },
        { k: "line", a: { x: p[0].x, y: my }, b: { x: p[1].x, y: my }, stroke: col, w: 1, hit: "none" },
        { k: "poly", pts: h, closed: true, fill: col, fo: 1, stroke: col, w: 1, hit: "none" },
        { k: "poly", pts: hx, closed: true, fill: col, fo: 1, stroke: col, w: 1, hit: "none" },
        label(c, { x: mx, y: p[1].y + (p[1].y <= p[0].y ? -8 : 8) }, txt, d2.style, { anchor: "middle", bg: col, color: "#fff", vAlign: p[1].y <= p[0].y ? "bottom" : "top" })
      ];
    }
  };
  var MEASURE_TOOLS = [measureTool];

  // src/drawings/tools/volume-profile.js
  function barVolume(bar2) {
    const raw = Number.isFinite(Number(bar2.v)) && bar2.v != null ? Number(bar2.v) : Number(bar2.volume);
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  }
  function vpRange(c, d2) {
    if (!d2.points || d2.points.length < 2 || !c.bars?.length) return null;
    const t0 = Math.min(d2.points[0].time, d2.points[1].time), t1 = Math.max(d2.points[0].time, d2.points[1].time);
    const selected = c.bars.filter((bar2) => bar2.time >= t0 && bar2.time <= t1 && Number.isFinite(bar2.high) && Number.isFinite(bar2.low) && barVolume(bar2) > 0);
    if (!selected.length) return null;
    let lo = Infinity, hi = -Infinity;
    for (const bar2 of selected) {
      lo = Math.min(lo, bar2.low);
      hi = Math.max(hi, bar2.high);
    }
    return hi > lo ? { t0, t1, lo, hi, selected } : null;
  }
  var volumeProfile = {
    type: "volumeprofile",
    label: "Fixed Range Volume Profile",
    group: "measure",
    icon: "volumeprofile",
    points: 2,
    hotkey: "Ctrl+Alt+Shift+P",
    fields: [
      F.color,
      { key: "props.rows", label: "Rows", type: "number", min: 12, max: 120, step: 4 },
      { key: "props.valueArea", label: "Value area (%)", type: "number", min: 50, max: 90, step: 1 },
      { key: "props.width", label: "Width (% of the box)", type: "number", min: 1, max: 100, step: 1 },
      { key: "props.showPoc", label: "Show POC", type: "bool" },
      { key: "props.showValueArea", label: "Show value area", type: "bool" }
    ],
    props: { rows: 24, valueArea: 70, width: 30, showPoc: true, showValueArea: true },
    style: { color: "#2962ff", fillOpacity: 0.62 },
    handles(c, d2) {
      const r = vpRange(c, d2);
      if (!r) return d2.points.map((a) => c.px(a));
      const y = c.m.priceToY((r.lo + r.hi) / 2);
      return y == null ? [null, null] : d2.points.map((a) => {
        const x = c.m.timeToX(a.time);
        return x == null ? null : { x, y };
      });
    },
    // handles slide along time only, like TradingView
    dragHandle(d2, idx, a) {
      d2.points[idx] = { time: a.time, price: d2.points[idx].price };
    },
    build(c, d2) {
      const r = vpRange(c, d2);
      if (!r) return [];
      const { t0, t1, lo, hi, selected } = r;
      const rows = Math.max(12, Math.min(120, Math.round(Number(d2.props?.rows) || 24)));
      const step = (hi - lo) / rows, bins = Array(rows).fill(0), up = Array(rows).fill(0), down = Array(rows).fill(0);
      for (const bar2 of selected) {
        const vol = barVolume(bar2), low = Math.max(lo, bar2.low), high = Math.min(hi, bar2.high);
        if (high <= low) {
          const i = Math.max(0, Math.min(rows - 1, Math.floor(((bar2.close ?? low) - lo) / step)));
          bins[i] += vol;
          (bar2.close >= bar2.open ? up : down)[i] += vol;
          continue;
        }
        const first = Math.max(0, Math.floor((low - lo) / step)), last = Math.min(rows - 1, Math.floor((high - lo - Number.EPSILON) / step));
        const per = vol / Math.max(1, last - first + 1);
        for (let i = first; i <= last; i++) {
          bins[i] += per;
          (bar2.close >= bar2.open ? up : down)[i] += per;
        }
      }
      const total = bins.reduce((s, v) => s + v, 0), max = Math.max(...bins);
      if (!(total > 0) || !(max > 0)) return [];
      const xa = c.m.timeToX(t0), xb = c.m.timeToX(t1);
      if (xa == null || xb == null) return [];
      const left = Math.min(xa, xb), right = Math.max(xa, xb);
      const widthPct = Math.max(1, Math.min(100, Number(d2.props?.width) || 30)), profileW = (right - left) * widthPct / 100, out = [];
      const yTop = c.m.priceToY(hi), yBot = c.m.priceToY(lo);
      const poc = bins.indexOf(max), pocPrice = lo + (poc + 0.5) * step;
      const target = total * Math.max(0.5, Math.min(0.9, (Number(d2.props?.valueArea) || 70) / 100));
      let lowI = poc, highI = poc, acc = bins[poc];
      while (acc < target && (lowI > 0 || highI < rows - 1)) {
        const lv2 = lowI > 0 ? bins[lowI - 1] : -1, hv = highI < rows - 1 ? bins[highI + 1] : -1;
        if (hv >= lv2 && highI < rows - 1) acc += bins[++highI];
        else if (lowI > 0) acc += bins[--lowI];
        else break;
      }
      const useVA = d2.props?.showValueArea !== false, fo = d2.style.fillOpacity ?? 0.62;
      if ((d2.draft || c.selected) && yTop != null && yBot != null) {
        const edge = { stroke: d2.style.color, w: 1, dash: "dashed", hit: "none" };
        out.push({ k: "line", a: { x: xa, y: yTop }, b: { x: xa, y: yBot }, ...edge }, { k: "line", a: { x: xb, y: yTop }, b: { x: xb, y: yBot }, ...edge });
        if (d2.draft) {
          const e = { ...edge, dash: "solid", w: 1.5 };
          out.push({ k: "line", a: { x: xa, y: c.plot.y }, b: { x: xa, y: c.plot.y + c.plot.h }, ...e });
        }
      }
      for (let i = 0; i < rows; i++) {
        const yHi = c.m.priceToY(lo + (i + 1) * step), yLo = c.m.priceToY(lo + i * step);
        if (yHi == null || yLo == null) continue;
        const y = Math.min(yHi, yLo), h = Math.max(1, Math.abs(yLo - yHi) - 0.4), w2 = profileW * bins[i] / max;
        if (!(w2 > 0)) continue;
        const f = useVA && (i < lowI || i > highI) ? fo * 0.5 : fo, upW = w2 * up[i] / (bins[i] || 1);
        out.push({ k: "rect", r: { x: left, y, w: upW, h }, fill: "#26a69a", fo: f, stroke: "none", hit: "fill" });
        if (w2 - upW > 0.1) out.push({ k: "rect", r: { x: left + upW, y, w: w2 - upW, h }, fill: "#ef5350", fo: f, stroke: "none", hit: "fill" });
      }
      const line = (price, color, dash2) => {
        const y = c.m.priceToY(price);
        return y == null ? null : { k: "line", a: { x: left, y }, b: { x: right, y }, stroke: color, w: 1.5, dash: dash2, hit: "stroke" };
      };
      const tag = (p, text2, color) => label(c, { x: right - 5, y: p.a.y - 8 }, text2, d2.style, { anchor: "end", color });
      if (d2.props?.showPoc !== false) {
        const p = line(pocPrice, "#ff9800", "solid");
        if (p) out.push(p, tag(p, "POC " + c.price(pocPrice), "#ff9800"));
      }
      if (useVA) for (const [price, name] of [[lo + lowI * step, "VAL"], [lo + (highI + 1) * step, "VAH"]]) {
        const p = line(price, "#8c9eff", "dashed");
        if (p) out.push(p, tag(p, name + " " + c.price(price), "#8c9eff"));
      }
      out.push(label(c, { x: left, y: c.plot.y + 12 }, "Fixed Range Volume Profile \xB7 " + fmtVol(bins.reduce((a, b) => a + b, 0)), d2.style, { color: d2.style.textColor }));
      return out;
    }
  };
  var VOLUME_PROFILE_TOOLS = [volumeProfile];

  // src/drawings/runtime/registry.js
  var TABS = [
    { group: { id: "lines", label: "Lines", icon: "hline" }, tools: [LINE_TOOLS.find((x) => x.type === "hline"), ...LINE_TOOLS.filter((x) => x.type !== "hline"), rect] },
    { group: { id: "other", label: "Tools", icon: "fibret" }, tools: [...POSITION_TOOLS, ...FIB_TOOLS, ...SHAPE_TOOLS.filter((x) => x.type !== "rect"), ...ANNOT_TOOLS, ...MEASURE_TOOLS, ...VOLUME_PROFILE_TOOLS] }
  ];
  var TOOLS = TABS.flatMap((t) => t.tools.map((x) => (x.group = t.group.id, x)));
  var TOOL_MAP = Object.fromEntries(TOOLS.map((t) => [t.type, t]));
  var GROUPS = TABS.map((t) => t.group);

  // src/drawings/core/types.js
  var DEFAULT_STYLE = {
    color: "#2962ff",
    width: 2,
    dash: "solid",
    fill: "#2962ff",
    fillOpacity: 0.15,
    textColor: "#d1d4dc",
    fontSize: 12,
    extL: false,
    extR: false
  };

  // src/drawings/runtime/store.js
  var VERSION = 1;
  var seq = 0;
  var newId = () => "d" + Date.now().toString(36) + (seq++).toString(36) + Math.random().toString(36).slice(2, 5);
  var clone = (x) => JSON.parse(JSON.stringify(x));
  function makeDrawing(type, points, defaults) {
    const t = TOOL_MAP[type];
    return {
      id: newId(),
      type,
      points: clone(points),
      style: { ...DEFAULT_STYLE, ...t?.style ?? {}, ...defaults?.style ?? {} },
      props: clone({ ...t?.props ?? {}, ...defaults?.props ?? {} }),
      locked: false,
      hidden: false,
      z: 0
    };
  }
  function validDrawing(x) {
    return x && typeof x.id === "string" && /^[\w-]{1,64}$/.test(x.id) && TOOL_MAP[x.type] && Array.isArray(x.points) && x.style && typeof x.style === "object" && x.props && typeof x.props === "object" && Object.values(x.style).every((v) => typeof v !== "string" || !/[<>"]/.test(v)) && x.points.every((p) => p && Number.isFinite(p.time) && Number.isFinite(p.price));
  }
  var SAVE_DELAY = 300;
  var setTimeout2 = globalThis.setTimeout || (() => 0);
  var clearTimeout2 = globalThis.clearTimeout || (() => {
  });
  var DrawingStore = class {
    constructor(storage, limit = 100, keys = {}) {
      this.storage = storage;
      this.prefix = keys.prefix || `dr:v${VERSION}:`;
      this.defPrefix = keys.defPrefix || "dr:def:";
      this.limit = limit;
      this.items = [];
      this.rev = 0;
      this.undo = [];
      this.redo = [];
      this.pending = null;
      this.listeners = /* @__PURE__ */ new Set();
      this.symbol = "";
      this.clipboard = [];
      this.saveTimer = 0;
      this.dirty = false;
      if (typeof addEventListener === "function") {
        addEventListener("pagehide", () => this.flush());
        addEventListener("visibilitychange", () => {
          if (document.visibilityState === "hidden") this.flush();
        });
      }
    }
    on(fn2) {
      this.listeners.add(fn2);
      return () => this.listeners.delete(fn2);
    }
    emit() {
      this.rev++;
      this.listeners.forEach((f) => f());
    }
    key(s) {
      return this.prefix + s;
    }
    snap() {
      return JSON.stringify(this.items);
    }
    /* Flush before changing the symbol so a debounced drag can never be written under the next coin's key. */
    load(symbol) {
      this.flush();
      this.symbol = symbol;
      this.undo = [];
      this.redo = [];
      this.pending = null;
      const raw = this.storage.get(this.key(symbol), []);
      this.items = Array.isArray(raw) ? raw.filter(validDrawing) : [];
      this.emit();
    }
    /** Persist; returns false when storage refused (quota/private mode) so the UI can tell the user instead of losing edits silently. */
    save() {
      this.cancelSave();
      if (!this.symbol) return true;
      const ok = this.storage.set(this.key(this.symbol), this.items) !== false;
      if (!ok && !this.saveWarned) {
        this.saveWarned = true;
        this.listeners.forEach((f) => f({ saveFailed: true }));
      }
      if (ok) {
        this.saveWarned = false;
        globalThis.dispatchEvent?.(new Event("tv:drawings-saved"));
      }
      return ok;
    }
    cancelSave() {
      if (this.saveTimer) clearTimeout2(this.saveTimer);
      this.saveTimer = 0;
      this.dirty = false;
    }
    /** Write now if a live change is waiting (called on drag end, symbol switch, tab hide, page close). */
    flush() {
      return this.dirty ? this.save() : true;
    }
    /** Persist a live change soon: during a drag touch() fires on every mouse move, so writes are coalesced. */
    scheduleSave() {
      this.dirty = true;
      if (this.saveTimer) return;
      this.saveTimer = setTimeout2(() => {
        this.saveTimer = 0;
        this.flush();
      }, SAVE_DELAY);
    }
    /** Per-tool remembered style (TradingView-like "default settings"). */
    toolDefaults(type) {
      const raw = this.storage.get(this.defPrefix + type, null);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
      const props = raw.props && typeof raw.props === "object" ? { ...raw.props } : {};
      delete props.text;
      delete props.labelT;
      return { style: raw.style && typeof raw.style === "object" ? raw.style : {}, props };
    }
    /** Remember a drawing's look as the default for every future drawing of the same tool (saved on every change). */
    saveToolDefaults(d2) {
      if (!d2 || !TOOL_MAP[d2.type]) return;
      const props = clone(d2.props || {});
      delete props.text;
      delete props.labelT;
      this.storage.set(this.defPrefix + d2.type, { style: clone(d2.style || {}), props });
    }
    /** Reset one tool: forget its remembered settings and restore this drawing to the tool's original defaults
        (geometry, text and lock state are kept). */
    resetTool(d2) {
      this.storage.set(this.defPrefix + d2.type, null);
      const fresh = makeDrawing(d2.type, d2.points);
      d2.style = fresh.style;
      d2.props = { ...fresh.props, ...d2.props && "text" in d2.props ? { text: d2.props.text } : {} };
      this.touch();
    }
    get(id) {
      return this.items.find((d2) => d2.id === id);
    }
    /** Run a mutation as one undo step (no-op if nothing changed). */
    mutate(fn2) {
      const before = this.snap();
      fn2();
      this.finish(before);
    }
    begin() {
      if (this.pending == null) this.pending = this.snap();
    }
    /** live change during a drag: repaint + persist, but no history entry until end() */
    touch() {
      this.scheduleSave();
      this.emit();
    }
    end() {
      const b = this.pending;
      this.pending = null;
      if (b != null) this.finish(b);
    }
    /* A gesture contributes one history entry regardless of how many live touch() updates occurred while it was moving. */
    finish(before) {
      const after = this.snap();
      if (after !== before) {
        this.undo.push(before);
        if (this.undo.length > this.limit) this.undo.shift();
        this.redo = [];
      }
      this.save();
      this.emit();
    }
    add(d2) {
      this.mutate(() => {
        d2.z = this.items.reduce((m, x) => Math.max(m, x.z), 0) + 1;
        this.items.push(d2);
      });
      return d2;
    }
    remove(ids) {
      this.mutate(() => {
        this.items = this.items.filter((d2) => !ids.includes(d2.id));
      });
    }
    /** remove every drawing, or only those matching `pred` */
    clear(pred) {
      this.mutate(() => {
        this.items = pred ? this.items.filter((d2) => !pred(d2)) : [];
      });
    }
    update(id, fn2) {
      this.mutate(() => {
        const d2 = this.get(id);
        if (d2) fn2(d2);
      });
    }
    /* Copies receive fresh identities and unlocked state; their geometry is translated in absolute time/price space. */
    duplicate(ids, dt, dp) {
      const out = [];
      this.mutate(() => {
        for (const id of ids) {
          const s = this.get(id);
          if (!s) continue;
          const c = clone(s);
          c.id = newId();
          c.locked = false;
          c.points = c.points.map((p) => ({ time: p.time + dt, price: p.price + dp }));
          c.z = this.items.reduce((m, x) => Math.max(m, x.z), 0) + 1;
          this.items.push(c);
          out.push(c);
        }
      });
      return out;
    }
    copy(ids) {
      this.clipboard = ids.map((i) => this.get(i)).filter(Boolean).map((d2) => clone(d2));
      return this.clipboard.length;
    }
    paste(dt, dp) {
      const out = [];
      this.mutate(() => {
        for (const s of this.clipboard) {
          const c = clone(s);
          c.id = newId();
          c.locked = false;
          c.points = c.points.map((p) => ({ time: p.time + dt, price: p.price + dp }));
          c.z = this.items.reduce((m, x) => Math.max(m, x.z), 0) + 1;
          this.items.push(c);
          out.push(c);
        }
      });
      return out;
    }
    bringToFront(id) {
      this.mutate(() => {
        const d2 = this.get(id);
        if (d2) d2.z = this.items.reduce((m, x) => Math.max(m, x.z), 0) + 1;
      });
    }
    sendToBack(id) {
      this.mutate(() => {
        const d2 = this.get(id);
        if (d2) d2.z = this.items.reduce((m, x) => Math.min(m, x.z), 0) - 1;
      });
    }
    /** set a property on every drawing, or only on those matching `pred` */
    setAll(prop, v, pred) {
      this.mutate(() => {
        this.items.forEach((d2) => {
          if (!pred || pred(d2)) d2[prop] = v;
        });
      });
    }
    canUndo() {
      return this.undo.length > 0;
    }
    canRedo() {
      return this.redo.length > 0;
    }
    /* Undo/redo swap complete snapshots so compound tool geometry and per-point metadata stay internally consistent. */
    doUndo() {
      const s = this.undo.pop();
      if (s == null) return false;
      this.redo.push(this.snap());
      this.items = JSON.parse(s);
      this.save();
      this.emit();
      return true;
    }
    doRedo() {
      const s = this.redo.pop();
      if (s == null) return false;
      this.undo.push(this.snap());
      this.items = JSON.parse(s);
      this.save();
      this.emit();
      return true;
    }
    sorted() {
      return [...this.items].sort((a, b) => a.z - b.z);
    }
  };

  // src/drawings/runtime/coords.js
  var TimeAxis = class {
    constructor(times, barSec) {
      this.times = times;
      this.barSec = barSec;
    }
    toLogical(t) {
      const n = this.times.length, ts = this.times;
      if (!n) return 0;
      if (t <= ts[0]) return (t - ts[0]) / this.barSec;
      if (t >= ts[n - 1]) return n - 1 + (t - ts[n - 1]) / this.barSec;
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) {
        const mid2 = lo + hi >> 1;
        if (ts[mid2] <= t) lo = mid2;
        else hi = mid2;
      }
      return lo + (t - ts[lo]) / (ts[hi] - ts[lo]);
    }
    fromLogical(l) {
      const n = this.times.length, ts = this.times;
      if (!n) return 0;
      if (l <= 0) return ts[0] + l * this.barSec;
      if (l >= n - 1) return ts[n - 1] + (l - (n - 1)) * this.barSec;
      const i = Math.floor(l);
      return ts[i] + (l - i) * (ts[i + 1] - ts[i]);
    }
  };
  var LwcMapper = class {
    constructor(chart2, series2, getBars, container, getDecimals) {
      this.chart = chart2;
      this.series = series2;
      this.getBars = getBars;
      this.container = container;
      this.getDecimals = getDecimals;
      this.axis = new TimeAxis([], 60);
      this.key = "";
    }
    /* Rebuild the time axis only when the loaded candle endpoints/count change; viewport movement does not invalidate it. */
    sync() {
      const b = this.getBars(), n = b.length;
      const key = n + ":" + (n ? b[0].time + ":" + b[n - 1].time : "");
      if (key === this.key) return;
      this.key = key;
      const sec = n > 1 ? Math.max(1, b[n - 1].time - b[n - 2].time) : 60;
      this.axis = new TimeAxis(b.map((x) => x.time), sec);
    }
    /** logical index of candle 0 as the chart sees it (0 unless another series has earlier points) */
    /* Calibrate against actual chart coordinates because indicators/future-axis series can shift logical indices. */
    offset() {
      const ts = this.axis.times, n = ts.length, sc = this.chart.timeScale();
      if (!n) return null;
      for (const i of [n - 1, n >> 1, 0]) {
        const x = sc.timeToCoordinate(ts[i]);
        if (x == null) continue;
        const l = sc.coordinateToLogical(x);
        if (l != null && Number.isFinite(l)) return Math.round(l) - i;
      }
      return 0;
    }
    bars() {
      return this.getBars();
    }
    barSec() {
      this.sync();
      return this.axis.barSec;
    }
    decimals() {
      return this.getDecimals();
    }
    /** pixel x of candle i, taken straight from the chart by its real time (no logical-index assumptions) */
    cx(i) {
      const x = this.chart.timeScale().timeToCoordinate(this.axis.times[i]);
      return x == null || !Number.isFinite(x) ? null : x;
    }
    /** Time -> x using only the chart's own coordinate of real candle times:
        inside the loaded candles it interpolates linearly in REAL TIME between the two neighbouring candles,
        outside (older than the first / newer than the last candle, e.g. the blank future area) it extrapolates with
        the pixel width of one candle. So any timeframe places the same UTC moment at the same horizontal moment. */
    /* Interpolate by real timestamps between candles; extrapolate by bar spacing outside history for the blank future area. */
    timeToX(t) {
      this.sync();
      const ts = this.axis.times, n = ts.length;
      if (!n || !Number.isFinite(t)) return null;
      let a, b;
      if (t <= ts[0] || n === 1) {
        a = 0;
        b = n > 1 ? 1 : null;
      } else if (t >= ts[n - 1]) {
        a = n - 2;
        b = n - 1;
      } else {
        let lo = 0, hi = n - 1;
        while (hi - lo > 1) {
          const mid2 = lo + hi >> 1;
          if (ts[mid2] <= t) lo = mid2;
          else hi = mid2;
        }
        a = lo;
        b = lo + 1;
      }
      const xa = this.cx(a);
      if (xa == null) return this.timeToXLogical(t);
      if (b == null) {
        const sp = this.chart.timeScale().options().barSpacing || 6;
        return xa + (t - ts[a]) / this.axis.barSec * sp;
      }
      const xb = this.cx(b);
      if (xb == null) return this.timeToXLogical(t);
      return xa + (xb - xa) * (t - ts[a]) / (ts[b] - ts[a]);
    }
    /** x -> time, exact inverse of timeToX */
    xToTime(x) {
      this.sync();
      const ts = this.axis.times, n = ts.length;
      if (!n || !Number.isFinite(x)) return null;
      const x0 = this.cx(0), xl = this.cx(n - 1);
      if (x0 == null || xl == null) return this.xToTimeLogical(x);
      if (n === 1) {
        const sp = this.chart.timeScale().options().barSpacing || 6;
        return ts[0] + (x - x0) / sp * this.axis.barSec;
      }
      let a, b;
      if (x <= x0) {
        a = 0;
        b = 1;
      } else if (x >= xl) {
        a = n - 2;
        b = n - 1;
      } else {
        let lo = 0, hi = n - 1;
        while (hi - lo > 1) {
          const mid2 = lo + hi >> 1, xm = this.cx(mid2);
          if (xm == null) return this.xToTimeLogical(x);
          if (xm <= x) lo = mid2;
          else hi = mid2;
        }
        a = lo;
        b = lo + 1;
      }
      const xa = this.cx(a), xb = this.cx(b);
      if (xa == null || xb == null || xb === xa) return this.xToTimeLogical(x);
      return ts[a] + (ts[b] - ts[a]) * (x - xa) / (xb - xa);
    }
    /* fallbacks through logical indices (only used if the chart cannot give a candle's coordinate) */
    timeToXLogical(t) {
      const off = this.offset();
      if (off == null || !Number.isFinite(t)) return null;
      const x = this.chart.timeScale().logicalToCoordinate(this.axis.toLogical(t) + off);
      return x == null ? null : x;
    }
    xToTimeLogical(x) {
      const off = this.offset();
      if (off == null) return null;
      const l = this.chart.timeScale().coordinateToLogical(x);
      return l == null ? null : this.axis.fromLogical(l - off);
    }
    priceToY(p) {
      const y = this.series.priceToCoordinate(p);
      return y == null ? null : y;
    }
    yToPrice(y) {
      const p = this.series.coordinateToPrice(y);
      return p == null ? null : p;
    }
    plot() {
      const ts = this.chart.timeScale();
      const w2 = ts.width ? ts.width() : this.container.clientWidth - this.chart.priceScale("right").width();
      const th = ts.height ? ts.height() : 28;
      return { x: 0, y: 0, w: Math.max(0, w2), h: Math.max(0, this.container.clientHeight - th) };
    }
    /* Compact view signature drives redraws for viewport, scale, size, candle and precision changes. */
    signature() {
      const b = this.getBars(), n = b.length, last = n ? b[n - 1] : null, r = this.chart.timeScale().getVisibleLogicalRange();
      const ref = last ? last.close : 1;
      const y0 = this.series.priceToCoordinate(ref), y1 = this.series.priceToCoordinate(ref * 1.1 + 1);
      return [
        r ? r.from.toFixed(3) + "," + r.to.toFixed(3) : "",
        y0 == null ? "" : (+y0).toFixed(2),
        y1 == null ? "" : (+y1).toFixed(2),
        this.container.clientWidth,
        this.container.clientHeight,
        n,
        n ? b[0].time : 0,
        last ? last.time + ":" + last.high + ":" + last.low + ":" + last.close : "",
        this.getDecimals()
      ].join("|");
    }
    barAtX(x) {
      this.sync();
      const off = this.offset();
      const l = this.chart.timeScale().coordinateToLogical(x);
      if (l == null || off == null) return -1;
      const i = Math.round(l - off), n = this.axis.times.length;
      return i < 0 || i >= n ? -1 : i;
    }
  };
  function pointToAnchor(m, x, y) {
    const time = m.xToTime(x), price = m.yToPrice(y);
    if (time == null || price == null) return null;
    return { time, price };
  }

  // src/drawings/runtime/controller-input.js
  var withInput = (Base) => class extends Base {
    /* Pointer and keyboard handlers of Controller, created per instance (they close over `this`); called once from the constructor. */
    bindInputHandlers() {
      this.onCompat = (e) => {
        if (this.swallow) {
          e.stopPropagation();
        }
      };
      this.onDown = (e) => {
        this.swallow = false;
        if (e.button !== 0 || this.ignoreTarget(e)) return;
        const p = this.local(e);
        this.lastPointer = p;
        if (!this.inPlot(p)) return;
        if (e.pointerType === "touch" && this.mode === "cursor" && !this.tool && !this.draft) {
          const now = Date.now(), d2 = this.hitTest(p), last = this.lastDrawingTap;
          if (d2 && last && last.id === d2.id && now - last.time <= 380 && Math.hypot(p.x - last.x, p.y - last.y) <= 26) {
            this.lastDrawingTap = null;
            this.select([d2.id]);
            if (TOOL_MAP[d2.type].editsText) this.hooks.editText?.(d2);
            else this.hooks.openSettings?.(d2);
            this.swallow = true;
            e.stopPropagation();
            e.preventDefault();
            return;
          }
          this.lastDrawingTap = d2 ? { id: d2.id, time: now, x: p.x, y: p.y } : null;
        }
        if (this.qm?.waiting) {
          this.qmSecond(p, e);
          this.swallow = true;
          e.stopPropagation();
          e.preventDefault();
          return;
        }
        if (this.qm) this.clearQM();
        if (this.mode === "cursor" && (this.tool === "measure" || !this.tool && e.shiftKey)) {
          if (this.startQM(p, e)) {
            this.swallow = true;
            e.stopPropagation();
            e.preventDefault();
            window.addEventListener("pointermove", this.onMove);
            window.addEventListener("pointerup", this.onUp);
            window.addEventListener("pointercancel", this.onUp);
          }
          return;
        }
        let handled = false;
        if (this.mode === "eraser") {
          handled = this.startErase(p);
        } else if (this.tool) {
          this.drawDown(p, e);
          handled = true;
        } else handled = this.selectDown(p, e);
        if (handled) {
          this.swallow = true;
          e.stopPropagation();
          e.preventDefault();
          window.addEventListener("pointermove", this.onMove);
          window.addEventListener("pointerup", this.onUp);
          window.addEventListener("pointercancel", this.onUp);
        }
      };
      this.onHover = (e) => {
        if (this.ignoreTarget(e)) return;
        const p = this.local(e);
        this.lastPointer = p;
        if (this.qm?.waiting) {
          this.qmTo(p, e);
          return;
        }
        if (this.gesture) return;
        if (this.draft) {
          this.updatePreview(p, e);
          return;
        }
        if (this.tool || this.mode === "eraser") return;
        if (!this.inPlot(p)) {
          this.setHoverCursor("");
          return;
        }
        const hd = this.handleAt(p);
        if (hd) {
          this.setHoverCursor("dr-handle");
          return;
        }
        this.setHoverCursor(this.labelAt(p) || this.hitTest(p) ? "dr-move" : "");
      };
      this.onLeave = () => {
        this.lastPointer = null;
      };
      this.hoverClass = "";
      this.onMove = (e) => {
        const p = this.local(e);
        this.lastPointer = p;
        const g2 = this.gesture;
        if (g2?.k === "move") {
          const dx = p.x - g2.start.x, dy = p.y - g2.start.y;
          if (!g2.moved && Math.hypot(dx, dy) < 3) return;
          g2.moved = true;
          const t0 = this.m.xToTime(g2.start.x), t1 = this.m.xToTime(p.x), p0 = this.m.yToPrice(g2.start.y), p1 = this.m.yToPrice(p.y);
          if (t0 == null || t1 == null || p0 == null || p1 == null) return;
          const dt = t1 - t0;
          let dp = p1 - p0;
          let minP = Infinity;
          for (const [, pts2] of g2.orig) for (const q of pts2) minP = Math.min(minP, q.price);
          if (minP > 0 && minP + dp <= 0) dp = -minP * 0.999;
          for (const [id, pts2] of g2.orig) {
            const d2 = this.store.get(id);
            if (d2) d2.points = pts2.map((a) => ({ time: a.time + dt, price: a.price + dp }));
          }
          this.store.touch();
        } else if (g2?.k === "handle") {
          const d2 = this.store.get(g2.id);
          if (!d2) return;
          const t = TOOL_MAP[d2.type];
          const prev = d2.points[g2.idx > 0 ? g2.idx - 1 : 0];
          const from = this.ctx().px(prev) ?? void 0;
          const pp = g2.off ? { x: p.x + g2.off.x, y: p.y + g2.off.y } : p;
          let a = this.anchorAt(pp, e, d2.points.length > 1 && !t.dragHandle ? from : void 0, d2.points.length > 1 && !t.dragHandle ? prev : void 0);
          if (!a) return;
          if (t.dragHandle) {
            t.dragHandle(d2, g2.idx, a, this.m);
            g2.moved = true;
            this.store.touch();
            return;
          }
          if (t.constrain) a = t.constrain(d2, g2.idx, a);
          d2.points[g2.idx] = a;
          g2.moved = true;
          this.store.touch();
        } else if (g2?.k === "label") {
          const d2 = this.store.get(g2.id);
          const axis = d2 && this.primsOf(d2).find((pr) => pr.drag)?.drag;
          if (!axis) return;
          const t = this.labelFraction(axis, p) + g2.off;
          d2.props.labelT = +Math.min(0.95, Math.max(0.05, t)).toFixed(4);
          g2.moved = true;
          this.store.touch();
        } else if (g2?.k === "erase") {
          const d2 = this.hitTest(p);
          if (d2) {
            this.store.remove([d2.id]);
          }
        } else if (g2?.k === "draw") this.drawMove(p, e);
        else if (g2?.k === "qm") this.qmTo(p, e);
      };
      this.onUp = (e) => {
        window.removeEventListener("pointermove", this.onMove);
        window.removeEventListener("pointerup", this.onUp);
        window.removeEventListener("pointercancel", this.onUp);
        const g2 = this.gesture;
        this.gesture = null;
        if (g2?.k === "move" || g2?.k === "handle" || g2?.k === "label") {
          this.store.end();
        } else if (g2?.k === "draw") this.drawUp(this.local(e), e);
        else if (g2?.k === "qm") this.qmUp(this.local(e), e);
        else if (g2?.k === "erase") {
          this.store.end();
        }
        if (this.holdPending) {
          this.holdPending = false;
          this.endHoldBrush();
        }
      };
      this.onDbl = (e) => {
        if (this.ignoreTarget(e)) return;
        const p = this.local(e);
        if (this.draft && TOOL_MAP[this.draft.d.type].points === "multi") {
          const pts2 = this.draft.d.points;
          if (pts2.length > 1) pts2.pop();
          e.stopPropagation();
          e.preventDefault();
          this.finishDraft();
          return;
        }
        if (this.tool || this.mode === "eraser" || !this.inPlot(p)) return;
        const d2 = this.hitTest(p);
        if (d2) {
          e.stopPropagation();
          e.preventDefault();
          this.select([d2.id]);
          if (TOOL_MAP[d2.type].editsText) this.hooks.editText?.(d2);
          else this.hooks.openSettings?.(d2);
        }
      };
      this.onCtx = (e) => {
        if (this.ignoreTarget(e)) return;
        const p = this.local(e);
        if (!this.inPlot(p) || this.tool) return;
        const d2 = this.hitTest(p);
        if (!d2) return;
        e.stopPropagation();
        e.preventDefault();
        if (!this.selection.has(d2.id)) this.select([d2.id]);
        this.hooks.menu?.(e.clientX, e.clientY, this.menuItems(d2));
      };
      this.keysOff = () => false;
      this.onArrow = (e) => {
        if (this.keysOff()) return;
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || this.tool || this.draft || this.gesture) return;
        const t = e.target;
        if (t && (t.isContentEditable || t.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"]'))) return;
        const pos = this.selected().filter((d2) => !d2.locked && !d2.hidden);
        if (!pos.length) return;
        e.preventDefault();
        e.stopPropagation();
        const sec = this.m.barSec(), dt = e.key === "ArrowLeft" ? -sec : e.key === "ArrowRight" ? sec : 0;
        this.store.begin();
        for (const d2 of pos) {
          let dp = 0;
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            const y0 = this.m.priceToY(d2.points[0].price);
            const p1 = y0 == null ? null : this.m.yToPrice(y0 + (e.key === "ArrowUp" ? -4 : 4));
            if (p1 == null) continue;
            dp = p1 - d2.points[0].price;
            let minP = Infinity;
            for (const q of d2.points) minP = Math.min(minP, q.price);
            if (minP > 0 && minP + dp <= 0) continue;
          }
          d2.points = d2.points.map((a) => ({ ...a, time: a.time + dt, price: a.price + dp }));
        }
        this.store.touch();
        clearTimeout(this.arrowT);
        this.arrowT = setTimeout(() => this.store.end(), 500);
      };
      this.onShift = (e) => {
        if (this.keysOff()) return;
        if (e.key === "Shift" && this.draft && !this.draft.free && this.lastPointer) this.updatePreview(this.lastPointer, { shiftKey: e.type === "keydown" });
      };
      this.onKey = (e) => {
        if (this.keysOff()) return;
        const t = e.target;
        if (t && (t.isContentEditable || t.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"]'))) return;
        const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
        if (mod && k === "z") {
          e.preventDefault();
          e.shiftKey ? this.store.doRedo() : this.store.doUndo();
          this.pruneSelection();
          return;
        }
        if (mod && k === "y") {
          e.preventDefault();
          this.store.doRedo();
          this.pruneSelection();
          return;
        }
        if (mod && k === "c" && this.selection.size) {
          e.preventDefault();
          this.copy();
          return;
        }
        if (mod && k === "v") {
          e.preventDefault();
          this.paste();
          return;
        }
        if (mod && k === "d" && this.selection.size) {
          e.preventDefault();
          this.duplicateSelection();
          return;
        }
        if (mod && k === "a" && (!this.tool || this.hold)) {
          e.preventDefault();
          this.select(this.store.items.filter((d2) => !d2.hidden).map((d2) => d2.id));
          return;
        }
        if ((e.key === "Delete" || e.key === "Backspace") && !this.draft) {
          if (this.selection.size) {
            e.preventDefault();
            this.deleteSelection();
          }
          return;
        }
        if (e.key === "Backspace" && this.draft && this.draft.d.points.length > 1) {
          this.draft.d.points.pop();
          this.dirty = true;
          return;
        }
        if (e.key === "Enter" && this.draft) {
          this.finishDraft();
          return;
        }
        if (e.key === "Escape") {
          if (this.qm) {
            this.clearQM();
            if (this.tool === "measure") this.setTool(null);
            return;
          }
          if (this.draft) {
            const def = TOOL_MAP[this.draft.d.type];
            if (def.points === "multi" && this.draft.d.points.length >= 2) this.finishDraft();
            else this.cancelDraft();
          } else if (this.tool || this.mode === "eraser") this.setTool(null), this.setMode("cursor");
          else if (this.selection.size) {
            this.selection.clear();
            this.dirty = true;
            this.hooks.changed?.();
          }
          return;
        }
        if (e.repeat) return;
        const keyName = e.code?.startsWith("Key") ? e.code.slice(3).toUpperCase() : e.key.toUpperCase();
        const isMac = /Mac|iPhone|iPad/.test(navigator.platform || "");
        const pressed = {
          // Treat Ctrl-based custom shortcuts as the platform's primary modifier.
          CTRL: e.ctrlKey || isMac && e.metaKey,
          ALT: e.altKey,
          SHIFT: e.shiftKey,
          META: e.metaKey && !isMac
        };
        const normalize = (part) => part.toUpperCase() === "CMD" || part.toUpperCase() === "META" ? "META" : part.toUpperCase();
        const t2 = Object.values(TOOL_MAP).find((toolDef) => {
          if (!toolDef.hotkey) return false;
          const parts = toolDef.hotkey.split("+").map(normalize);
          const expectedKey = parts.pop();
          if (expectedKey !== keyName) return false;
          return ["CTRL", "ALT", "SHIFT", "META"].every((modifier) => !!pressed[modifier] === parts.includes(modifier));
        });
        if (t2) {
          e.preventDefault();
          e.stopPropagation();
          if (["hline", "hray", "vline"].includes(t2.type) && this.placeSinglePointAtPointer(t2.type)) return;
          this.setTool(t2.type);
        }
      };
      this.onCtrlDown = (e) => {
        if (this.keysOff()) return;
        if (e.key !== "Control" || e.repeat) return;
        const t = e.target;
        if (t && (t.isContentEditable || t.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"]'))) return;
        this.beginHoldBrush();
      };
      this.onCtrlUp = (e) => {
        if (e.key === "Control") this.endHoldBrush();
      };
      this.onBlur = () => this.endHoldBrush();
    }
  };

  // src/drawings/runtime/controller-shared.js
  var HIT_TOL = 6;
  var HANDLE_R = 8;
  var HANDLE_TOUCH_R = 30;
  var COARSE = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

  // src/drawings/runtime/primitives.js
  var textWidth = (t, size, bold) => t.length * size * (bold ? 0.62 : 0.57);
  function textBox(p) {
    const size = p.size ?? 12, lines = p.text.split("\n"), pad = 4;
    const w2 = Math.max(...lines.map((l) => textWidth(l, size, p.bold))) + pad * 2, h = lines.length * (size + 3) + pad * 2 - 3;
    const anchor = p.anchor ?? "start", v = p.vAlign ?? "middle";
    const x = anchor === "start" ? p.at.x - pad : anchor === "end" ? p.at.x - w2 + pad : p.at.x - w2 / 2;
    const y = v === "top" ? p.at.y - pad : v === "bottom" ? p.at.y - h + pad : p.at.y - h / 2;
    return { x, y, w: w2, h, size, lines, pad };
  }
  function hitPrim(p, q, tol) {
    const mode2 = p.hit ?? (p.fill ? "both" : "stroke");
    if (mode2 === "none") return false;
    const stroke = mode2 === "stroke" || mode2 === "both", fill = mode2 === "fill" || mode2 === "both";
    switch (p.k) {
      case "line":
        return stroke && distToSegment(q, p.a, p.b) <= tol;
      case "poly": {
        if (stroke && distToPolyline(q, p.pts, !!p.closed) <= tol) return true;
        return fill && p.pts.length > 2 && pointInPolygon(q, p.pts);
      }
      case "path": {
        if (stroke && distToPolyline(q, p.pts, false) <= tol) return true;
        return fill && p.pts.length > 2 && pointInPolygon(q, p.pts);
      }
      case "rect": {
        const { x, y, w: w2, h } = p.r;
        const inside = q.x >= x && q.x <= x + w2 && q.y >= y && q.y <= y + h;
        if (fill && inside) return true;
        if (!stroke) return false;
        const near = q.x >= x - tol && q.x <= x + w2 + tol && q.y >= y - tol && q.y <= y + h + tol;
        return near && (Math.min(Math.abs(q.x - x), Math.abs(q.x - x - w2)) <= tol || Math.min(Math.abs(q.y - y), Math.abs(q.y - y - h)) <= tol);
      }
      case "ell": {
        const c = Math.cos(-(p.rot || 0) * Math.PI / 180), s = Math.sin(-(p.rot || 0) * Math.PI / 180);
        const dx = q.x - p.c.x, dy = q.y - p.c.y, lx = dx * c - dy * s, ly = dx * s + dy * c;
        const rx = Math.max(Math.abs(p.rx), 0.5), ry = Math.max(Math.abs(p.ry), 0.5);
        const n = Math.hypot(lx / rx, ly / ry);
        if (fill && n <= 1) return true;
        return stroke && Math.abs(n - 1) * Math.min(rx, ry) <= tol;
      }
      case "text": {
        const b = textBox(p);
        return q.x >= b.x && q.x <= b.x + b.w && q.y >= b.y && q.y <= b.y + b.h && (p.hit !== void 0 || !!p.bg);
      }
    }
  }

  // src/drawings/runtime/controller-gestures.js
  var withGestures = (Base) => class extends Base {
    /* Pointer geometry and gestures: hit-testing, selecting, drawing, erasing (methods of Controller; see controller.js). */
    /* Test in reverse z-order so the visually topmost eligible drawing wins the pointer. */
    hitTest(p, onlyId, touchTol) {
      const c = this.ctx(), tol = touchTol ?? HIT_TOL;
      const list = this.store.sorted().filter((d2) => !d2.hidden && (!onlyId || d2.id === onlyId)).reverse();
      for (const d2 of list) {
        for (const pr of this.primsOf(d2, c)) if (hitPrim(pr, p, Math.max(tol, (pr.w ?? 1) / 2 + 3))) return d2;
      }
      return null;
    }
    /* On-line labels (primitives carrying `drag: {a, b}`) can be slid along their line. Topmost unlocked drawing wins. */
    labelAt(p) {
      const c = this.ctx();
      const list = this.store.sorted().filter((d2) => !d2.hidden && !d2.locked).reverse();
      for (const d2 of list) {
        for (const pr of this.primsOf(d2, c)) {
          if (pr.k !== "text" || !pr.drag) continue;
          const b = textBox(pr);
          if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) return { d: d2, axis: pr.drag };
        }
      }
      return null;
    }
    /* Position of a pointer along a label axis, as a 0..1 fraction of the axis. */
    labelFraction(axis, p) {
      const dx = axis.b.x - axis.a.x, dy = axis.b.y - axis.a.y;
      return ((p.x - axis.a.x) * dx + (p.y - axis.a.y) * dy) / (dx * dx + dy * dy || 1);
    }
    handleAt(p, radius = HANDLE_R + 2) {
      const c = this.ctx();
      let best = null, bd = Infinity;
      for (const d2 of this.selected()) {
        if (d2.locked || d2.hidden) continue;
        const hs = this.handlePts(d2, c);
        for (let i = 0; i < hs.length; i++) {
          const q = hs[i], k = q ? dist(q, p) : Infinity;
          if (k <= radius && k < bd) {
            bd = k;
            best = { d: d2, idx: i };
          }
        }
      }
      return best;
    }
    local(e) {
      const r = this.svg.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    inPlot(p) {
      const r = this.m.plot();
      return p.x >= 0 && p.y >= 0 && p.x <= r.w && p.y <= r.h;
    }
    /* Convert pointer pixels to absolute chart anchors, then apply optional Shift snapping against the previous point. */
    /* Coordinate snapping uses both the previous pixel and its absolute anchor so horizontal/vertical constraints survive chart scales. */
    anchorAt(p, e, from, fromA) {
      let q = p, snap = 0;
      if (e.shiftKey && from) {
        const dx = p.x - from.x, dy = p.y - from.y, r = Math.hypot(dx, dy), k = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)), a = k * (Math.PI / 4);
        q = { x: from.x + r * Math.cos(a), y: from.y + r * Math.sin(a) };
        snap = k % 4 === 0 ? 1 : Math.abs(k) % 4 === 2 ? 2 : 0;
      }
      const an = pointToAnchor(this.m, q.x, q.y);
      if (an && fromA) {
        if (snap === 1) an.price = fromA.price;
        else if (snap === 2) an.time = fromA.time;
      }
      return an;
    }
    /* ---------- event handlers ---------- */
    ignoreTarget(e) {
      return !!e.target?.closest?.("[data-dr-ui]");
    }
    setHoverCursor(c) {
      if (c === this.hoverClass) return;
      this.host.classList.remove("dr-move", "dr-handle");
      if (c) this.host.classList.add(c);
      this.hoverClass = c;
    }
    updateCursor() {
      this.host.classList.toggle("dr-draw", !!this.tool);
      this.host.classList.toggle("dr-erase", this.mode === "eraser");
      if (this.tool || this.mode === "eraser") this.setHoverCursor("");
    }
    /* --- selection / dragging --- */
    /* Selection and handle drags are separate gesture modes; locked drawings can be selected but cannot be moved. */
    selectDown(p, e) {
      const touch = e.pointerType === "touch", pen = e.pointerType === "pen";
      const hd = this.handleAt(p, touch ? HANDLE_TOUCH_R : pen ? 16 : void 0);
      if (hd) {
        this.store.begin();
        const q = this.handlePts(hd.d)[hd.idx];
        this.gesture = { k: "handle", id: hd.d.id, idx: hd.idx, moved: false, off: q ? { x: q.x - p.x, y: q.y - p.y } : null };
        return true;
      }
      const lb = this.labelAt(p);
      if (lb) {
        if (!this.selection.has(lb.d.id)) {
          this.selection.clear();
          this.selection.add(lb.d.id);
        }
        this.dirty = true;
        this.hooks.changed?.();
        this.store.begin();
        this.gesture = { k: "label", id: lb.d.id, moved: false, off: (lb.d.props.labelT ?? 0.5) - this.labelFraction(lb.axis, p) };
        return true;
      }
      const d2 = this.hitTest(p, void 0, touch ? 14 : pen ? 9 : void 0);
      if (!d2) {
        if (this.selection.size) {
          this.selection.clear();
          this.dirty = true;
          this.hooks.changed?.();
        }
        return false;
      }
      if (e.shiftKey) {
        this.selection.has(d2.id) ? this.selection.delete(d2.id) : this.selection.add(d2.id);
      } else if (!this.selection.has(d2.id)) {
        this.selection.clear();
        this.selection.add(d2.id);
      }
      this.dirty = true;
      this.hooks.changed?.();
      if (d2.locked) return true;
      const orig = /* @__PURE__ */ new Map();
      for (const s of this.selected()) if (!s.locked) orig.set(s.id, s.points.map((a) => ({ ...a })));
      this.store.begin();
      this.gesture = { k: "move", start: p, orig, moved: false };
      return true;
    }
    /* --- eraser --- */
    /* Erasing uses the same hit-test as selection, keeping visible hit areas and deletion behaviour aligned. */
    startErase(p) {
      this.store.begin();
      this.gesture = { k: "erase" };
      const d2 = this.hitTest(p);
      if (d2) this.store.remove([d2.id]);
      return true;
    }
    /* --- drawing --- */
    /* Drafts are kept outside the store until enough points exist, so cancelled gestures never create undo history. */
    drawDown(p, e) {
      const def = TOOL_MAP[this.tool];
      const a = this.anchorAt(p, e, this.draft ? this.ctx().px(this.draft.d.points[this.draft.d.points.length - 1]) ?? void 0 : void 0, this.draft ? this.draft.d.points[this.draft.d.points.length - 1] : void 0);
      this.gesture = { k: "draw" };
      if (!a) return;
      if (!this.draft) {
        const d2 = makeDrawing(def.type, [a], this.store.toolDefaults(def.type));
        this.draft = { d: d2, preview: a, down: p, moved: false, free: def.points === "free", px: def.points === "free" ? [{ x: p.x, y: p.y }] : null };
        if (def.points === 1) {
          this.finishDraft();
          return;
        }
      } else {
        this.draft.d.points.push(a);
        this.draft.down = p;
        this.draft.moved = false;
        if (def.points !== "multi" && def.points !== "free" && this.draft.d.points.length >= def.points) {
          this.finishDraft();
          return;
        }
      }
      this.dirty = true;
    }
    updatePreview(p, e) {
      if (!this.draft) return;
      const pts2 = this.draft.d.points, last = this.ctx().px(pts2[pts2.length - 1]) ?? void 0;
      const a = this.anchorAt(p, e, last, pts2[pts2.length - 1]);
      if (a) {
        this.draft.preview = a;
        this.draftDirty = true;
      }
    }
    drawMove(p, e) {
      const dr = this.draft;
      if (!dr) return;
      if (Math.hypot(p.x - dr.down.x, p.y - dr.down.y) > 4) dr.moved = true;
      if (dr.free) {
        const px = dr.px || (dr.px = []), last = px[px.length - 1];
        if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 2) {
          if (px.length >= 6e3) return;
          const a = pointToAnchor(this.m, p.x, p.y);
          if (a) {
            px.push({ x: p.x, y: p.y });
            dr.d.points.push(a);
            this.draftDirty = true;
          }
        }
      } else this.updatePreview(p, e);
    }
    drawUp(p, e) {
      const dr = this.draft;
      if (!dr) return;
      const def = TOOL_MAP[dr.d.type];
      if (dr.free) {
        this.finishDraft();
        return;
      }
      if (dr.moved && dr.d.points.length === 1 && typeof def.points === "number" && def.points >= 2) {
        this.updatePreview(p, e);
        dr.d.points.push(dr.preview);
        dr.moved = false;
        if (dr.d.points.length >= def.points) this.finishDraft();
        this.dirty = true;
      }
    }
    cancelDraft() {
      this.draft = null;
      this.gesture = null;
      this.dirty = true;
    }
    /* Commit only complete, non-degenerate geometry; freehand paths are simplified before their pixel samples become anchors. */
    finishDraft() {
      const dr = this.draft;
      if (!dr) return;
      this.draft = null;
      const d2 = dr.d, def = TOOL_MAP[d2.type], need = typeof def.points === "number" ? def.points : def.minPoints ?? 2;
      if (d2.points.length < need) {
        this.dirty = true;
        return;
      }
      if (need >= 2) {
        const c = this.ctx(), ps = d2.points.map((a) => c.px(a));
        if (ps.every((q) => q && ps[0] && dist(q, ps[0]) < 2)) {
          this.dirty = true;
          return;
        }
      }
      if (def.points === "free") {
        const c = this.ctx(), px = d2.points.map((a) => c.px(a)).filter(Boolean);
        if (px.length === d2.points.length) {
          const keep = simplify(px, 0.8);
          d2.points = keep.map((q) => ({ time: this.m.xToTime(q.x), price: this.m.yToPrice(q.y) }));
        }
      }
      def.init?.(d2, this.m);
      this.store.add(d2);
      this.gesture = null;
      if (!this.stay && !this.hold) {
        this.tool = null;
        this.updateCursor();
      }
      this.selection.clear();
      this.selection.add(d2.id);
      this.hooks.changed?.();
      if (def.editsText) this.hooks.editText?.(d2);
    }
  };

  // src/drawings/runtime/svg-patch.js
  var ns = "http://www.w3.org/2000/svg";
  var num = (n) => Number.isFinite(n) ? +n.toFixed(2) : 0;
  var dash = { dashed: "8 5", dotted: "2 4" };
  function patch(group, specs) {
    let node = group.firstElementChild;
    for (const [tag, attrs, content] of specs) {
      if (node?.localName !== tag) {
        const next = document.createElementNS(ns, tag);
        if (node) node.replaceWith(next);
        else group.append(next);
        node = next;
      }
      for (let i = node.attributes.length - 1; i >= 0; i--) {
        const key = node.attributes[i].name;
        if (attrs[key] == null) node.removeAttribute(key);
      }
      for (const [key, v] of Object.entries(attrs)) if (v != null && node.getAttribute(key) !== String(v)) node.setAttribute(key, v);
      if (typeof content === "string") {
        if (node.textContent !== content) node.textContent = content;
      } else if (content) patch(node, content);
      node = node.nextElementSibling;
    }
    while (node) {
      const next = node.nextElementSibling;
      node.remove();
      node = next;
    }
  }
  function shapes(prims) {
    const out = [];
    for (const p of prims) {
      const opacity = p.op == null ? null : num(+p.op);
      const a = p.stroke ? { stroke: p.stroke, "stroke-width": num(+p.w || 1), "stroke-dasharray": dash[p.dash], "stroke-linejoin": "round", "stroke-linecap": "round", opacity } : { stroke: "none", opacity };
      if (p.k !== "line") Object.assign(a, { fill: p.fill || "none", "fill-opacity": p.fill ? num(+(p.fo ?? 0.15)) : null });
      switch (p.k) {
        case "line": {
          const dpr = globalThis.devicePixelRatio || 1, width = Math.round((+p.w || 1) * dpr);
          const snap = (v) => (Math.round(v * dpr - width / 2) + width / 2) / dpr;
          const x = p.a.x === p.b.x ? snap : (p3) => p3, y = p.a.y === p.b.y ? snap : (p3) => p3;
          out.push(["line", { ...a, x1: num(x(p.a.x)), y1: num(y(p.a.y)), x2: num(x(p.b.x)), y2: num(y(p.b.y)) }]);
          break;
        }
        case "poly":
          out.push([p.closed ? "polygon" : "polyline", { ...a, points: p.pts.map((q) => `${num(q.x)},${num(q.y)}`).join(" ") }]);
          break;
        case "rect":
          out.push(["rect", { ...a, x: num(p.r.x), y: num(p.r.y), width: num(p.r.w), height: num(p.r.h) }]);
          break;
        case "ell":
          out.push(["ellipse", { ...a, cx: num(p.c.x), cy: num(p.c.y), rx: num(Math.abs(p.rx)), ry: num(Math.abs(p.ry)), transform: p.rot ? `rotate(${num(p.rot)} ${num(p.c.x)} ${num(p.c.y)})` : null }]);
          break;
        case "path":
          out.push(["path", { ...a, d: p.d }]);
          break;
        case "text": {
          const b = textBox(p), anchor = p.anchor ?? "start";
          if (p.bg) out.push(["rect", { x: num(b.x), y: num(b.y), width: num(b.w), height: num(b.h), rx: 3, fill: p.bg, stroke: p.stroke, "stroke-width": p.stroke ? num(+p.w || 1) : null, opacity }]);
          const x = num(anchor === "start" ? b.x + b.pad : anchor === "end" ? b.x + b.w - b.pad : b.x + b.w / 2);
          out.push(["text", { x, "text-anchor": anchor, fill: p.color ?? "#d1d4dc", "font-size": b.size, "font-weight": p.bold ? "700" : null, opacity }, b.lines.map((s, i) => ["tspan", { x, y: num(b.y + b.pad + b.size * 0.85 + i * (b.size + 3)) }, s])]);
          break;
        }
      }
    }
    return out;
  }

  // src/drawings/host.js
  var g = () => typeof window !== "undefined" ? window : globalThis;
  var fn = (name) => {
    const f = g()[name];
    return typeof f === "function" ? f : null;
  };
  var hostAlerts = {
    isDrawingAlertable,
    canAlertOnDrawing: (d2) => {
      const f = fn("canAlertOnDrawing");
      return !!f && f(d2);
    },
    hasDrawingAlert: (d2) => {
      const f = fn("hasDrawingAlert");
      return !!f && f(d2);
    },
    canOpenForDrawing: () => !!fn("openAlertForDrawing"),
    toggleDrawingAlert: (d2) => {
      const f = fn("toggleDrawingAlert");
      if (f) f(d2);
    },
    openForDrawing: (d2) => {
      const f = fn("openAlertForDrawing");
      if (f) f(d2);
    },
    openById: (id) => {
      const f = fn("openAlertById");
      if (f) f(id);
    },
    openManager: () => {
      const f = fn("openAlertManager");
      if (f) f();
    },
    summariesForDrawing: (id) => {
      const f = fn("getDrawingAlertSummaries");
      return f ? f(id) : [];
    }
  };
  var hostIndicators = {
    api: () => features.indicators,
    removeAll: () => {
      features.indicators?.removeAll?.();
    },
    setVisible: (v) => {
      features.indicators?.setVisible?.(v);
    }
  };
  var hostMenu = () => showMenu;

  // src/drawings/runtime/controller-edit.js
  var canAlertOn = (d2) => hostAlerts.isDrawingAlertable(d2) && hostAlerts.canOpenForDrawing();
  var withEdit = (Base) => class extends Base {
    /* Editing actions: context menu items, delete/duplicate/copy/paste and the quick-measure gesture (methods of Controller). */
    /* The alert engine (app bundle) decides which drawings can carry an alert; the drawings bundle only asks. */
    menuItems(d2) {
      return [
        ["Settings\u2026", () => this.hooks.openSettings?.(d2)],
        ...canAlertOn(d2) ? [["Add alert on this drawing\u2026", () => hostAlerts.openForDrawing(d2)]] : [],
        ["Clone", () => this.duplicateSelection()],
        [d2.locked ? "Unlock" : "Lock", () => this.store.mutate(() => {
          const v = !d2.locked;
          this.selected().forEach((x) => {
            x.locked = v;
          });
        })],
        ["Hide", () => {
          this.store.mutate(() => {
            this.selected().forEach((x) => {
              x.hidden = true;
            });
          });
          this.selection.clear();
          this.hooks.changed?.();
        }],
        ["Bring to front", () => this.store.bringToFront(d2.id)],
        ["Send to back", () => this.store.sendToBack(d2.id)],
        ["Delete", () => this.deleteSelection(true)]
      ];
    }
    /* ---------- commands ---------- */
    /* Normal deletion respects locks; explicit context-menu deletion can opt into force without changing lock state. */
    deleteSelection(force = false) {
      const ids = this.selected().filter((d2) => force || !d2.locked).map((d2) => d2.id);
      if (!ids.length) return;
      this.store.remove(ids);
      this.selection.clear();
      this.hooks.changed?.();
    }
    /* Place copies a few bars forward and slightly below the latest close so they are visible and do not cover the originals. */
    duplicateSelection() {
      const ids = [...this.selection];
      if (!ids.length) return;
      const dt = this.m.barSec() * 3, p = this.lastClose(), dp = p * -0.01;
      const out = this.store.duplicate(ids, dt, dp);
      this.selection = new Set(out.map((d2) => d2.id));
      this.hooks.changed?.();
    }
    lastClose() {
      const b = this.m.bars();
      return b.length ? b[b.length - 1].close : 0;
    }
    copy() {
      return this.store.copy([...this.selection]);
    }
    paste() {
      const dt = this.m.barSec() * 3, p = this.lastClose();
      const out = this.store.paste(dt, p * -0.01);
      if (out.length) {
        this.selection = new Set(out.map((d2) => d2.id));
        this.hooks.changed?.();
      }
    }
    pruneSelection() {
      for (const id of [...this.selection]) if (!this.store.get(id)) this.selection.delete(id);
      this.dirty = true;
      this.hooks.changed?.();
    }
    qmAnchor(p, e) {
      return pointToAnchor(this.m, p.x, p.y);
    }
    /* Quick measure uses a temporary drawing-shaped model only to reuse the measure renderer; it never enters DrawingStore. */
    /* Quick measure reuses the measure tool renderer without persisting a drawing or creating undo history. */
    startQM(p, e) {
      const a = this.qmAnchor(p, e);
      if (!a) return false;
      const d2 = makeDrawing("measure", [a, a], this.store.toolDefaults("measure"));
      this.qm = { d: d2, a, down: p, moved: false, viaTool: this.tool === "measure", waiting: false, frozen: false };
      this.gesture = { k: "qm" };
      this.qmDirty = true;
      this.host.classList.add("dr-draw");
      return true;
    }
    qmTo(p, e) {
      const q = this.qm;
      if (!q) return;
      if (Math.hypot(p.x - q.down.x, p.y - q.down.y) > 3) q.moved = true;
      const b = this.qmAnchor(p, e);
      if (b) {
        q.d.points = [q.a, b];
        this.qmDirty = true;
      }
    }
    /* A drag completes immediately; a click from the dedicated Measure tool waits for its second point. */
    qmUp(p, e) {
      const q = this.qm;
      if (!q) return;
      this.qmTo(p, e);
      if (q.moved) {
        if (q.viaTool) this.qmFreeze();
        else this.clearQM();
        return;
      }
      if (q.viaTool) {
        q.waiting = true;
        return;
      }
      this.clearQM();
      const d2 = this.hitTest(p);
      if (d2) {
        this.selection.has(d2.id) ? this.selection.delete(d2.id) : this.selection.add(d2.id);
        this.dirty = true;
        this.hooks.changed?.();
      }
    }
    qmSecond(p, e) {
      this.qmTo(p, e);
      this.qm.moved = true;
      this.qmFreeze();
    }
    qmFreeze() {
      const q = this.qm;
      q.waiting = false;
      q.frozen = true;
      this.qmDirty = true;
      if (!this.stay) {
        this.tool = null;
        this.updateCursor();
        this.hooks.changed?.();
      }
    }
    clearQM() {
      if (!this.qm) return;
      this.qm = null;
      this.qmDirty = true;
      if (this.gesture?.k === "qm") this.gesture = null;
      this.updateCursor();
    }
    renderQM() {
      const q = this.qm;
      patch(this.qmLayer, q ? shapes(this.primsOf(q.d, this.ctx())) : []);
    }
  };

  // src/drawings/runtime/controller-render.js
  function drawingOpacity(style = {}) {
    const value = Number(style.opacity ?? 100);
    return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) / 100 : 1;
  }
  var withRender = (Base) => class extends Base {
    /* Frame loop and SVG rendering of drawings, draft and selection box (methods of Controller). */
    /* ---------- rendering ---------- */
    invalidate() {
      this.dirty = true;
    }
    /* Chart signature catches pan/zoom/resize/live-price changes even when no drawing-store event fired. */
    frame() {
      const s = this.m.signature();
      if (this.dirty || s !== this.sig || this.store.rev !== this.lastRev) {
        this.sig = s;
        this.lastRev = this.store.rev;
        this.dirty = false;
        this.draftDirty = false;
        this.render();
        this.qmDirty = !!this.qm || this.qmDirty;
      } else if (this.draftDirty) {
        this.draftDirty = false;
        this.renderDraft(this.ctx());
      }
      if (this.qmDirty) {
        this.qmDirty = false;
        this.renderQM();
      }
    }
    /* Rebuild persistent drawings and handles together so z-order, selection and hit targets describe one frame. */
    render() {
      const pl = this.m.plot();
      this.svg.style.width = pl.w + "px";
      this.svg.style.height = pl.h + "px";
      const c = this.ctx(), groups = this.groups ??= /* @__PURE__ */ new Map(), keep = /* @__PURE__ */ new Set();
      let at = this.layer.firstElementChild;
      for (const d2 of this.store.sorted()) {
        if (d2.hidden) continue;
        const prims = this.primsOf(d2, c);
        let g2 = groups.get(d2.id);
        if (!g2) {
          g2 = document.createElementNS(this.layer.namespaceURI, "g");
          g2.dataset.id = d2.id.replace(/[^\w-]/g, "");
          groups.set(d2.id, g2);
        }
        keep.add(d2.id);
        if (g2 !== at) this.layer.insertBefore(g2, at);
        at = g2.nextElementSibling;
        g2.classList.toggle("dr-locked", !!d2.locked);
        g2.setAttribute("opacity", String(drawingOpacity(d2.style)));
        patch(g2, shapes(prims));
      }
      for (const [id, g2] of groups) if (!keep.has(id)) {
        g2.remove();
        groups.delete(id);
      }
      this.renderDraft(c);
      const hp = [];
      for (const d2 of this.selected()) {
        if (d2.hidden) continue;
        for (const q of this.handlePts(d2, c)) if (q) hp.push(["circle", { cx: q.x.toFixed(1), cy: q.y.toFixed(1), r: COARSE ? 9 : 5, class: d2.locked ? "dr-h lk" : "dr-h" }]);
      }
      patch(this.handlesLayer, hp);
      this.hooks.changed?.();
    }
    /* Preview geometry is rendered on its own SVG layer to avoid rebuilding committed drawings on every pointer sample. */
    renderDraft(c) {
      if (!this.draft) {
        patch(this.draftLayer, []);
        return;
      }
      const dr = this.draft, t = TOOL_MAP[dr.d.type];
      if (dr.free && dr.px) {
        const prim = { k: "poly", pts: dr.px, ...strokeOf(dr.d.style) };
        patch(this.draftLayer, [["g", { opacity: 0.9 * drawingOpacity(dr.d.style) }, shapes([prim])]]);
        return;
      }
      const need = typeof t.points === "number" ? t.points : dr.d.points.length + 1;
      const pts2 = [...dr.d.points];
      if (!dr.free) while (pts2.length < need) pts2.push(dr.preview);
      if (t.points === "multi") pts2.push(dr.preview);
      const tmp = { ...dr.d, points: pts2, draft: true };
      patch(this.draftLayer, [["g", { opacity: 0.9 * drawingOpacity(tmp.style) }, shapes(this.primsOf(tmp, c))]]);
    }
    /** bounding box (svg-local px) of the current selection's handles, for the floating toolbar */
    selectionBox() {
      const c = this.ctx(), xs = [], ys = [];
      for (const d2 of this.selected()) {
        if (d2.hidden) continue;
        for (const pr of this.primsOf(d2, c)) {
          if (pr.k === "line") xs.push(pr.a.x, pr.b.x), ys.push(pr.a.y, pr.b.y);
          else if (pr.k === "poly" || pr.k === "path") pr.pts.forEach((q) => (xs.push(q.x), ys.push(q.y)));
          else if (pr.k === "rect") xs.push(pr.r.x, pr.r.x + pr.r.w), ys.push(pr.r.y, pr.r.y + pr.r.h);
          else if (pr.k === "ell") xs.push(pr.c.x - pr.rx, pr.c.x + pr.rx), ys.push(pr.c.y - pr.ry, pr.c.y + pr.ry);
        }
        this.handlePts(d2, c).forEach((q) => q && (xs.push(q.x), ys.push(q.y)));
      }
      if (!xs.length) return null;
      const x = Math.min(...xs), y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
  };

  // src/drawings/runtime/controller.js
  var Controller = class extends withRender(withEdit(withGestures(withInput(class {
  })))) {
    constructor(host, m, store2, hooks = {}) {
      super();
      this.host = host;
      this.m = m;
      this.store = store2;
      this.hooks = hooks;
      this.tool = null;
      this.mode = "cursor";
      this.stay = false;
      this.selection = /* @__PURE__ */ new Set();
      this.draft = null;
      this.sig = "";
      this.lastRev = -1;
      this.dirty = true;
      this.gesture = null;
      this.swallow = false;
      this.raf = 0;
      this.lastPointer = null;
      this.hold = null;
      this.holdPending = false;
      this.draftDirty = false;
      this.lastDrawingTap = null;
      this.qm = null;
      this.qmDirty = false;
      this.bindInputHandlers();
      const NS = "http://www.w3.org/2000/svg";
      this.svg = document.createElementNS(NS, "svg");
      this.svg.setAttribute("class", "dr-svg");
      this.svg.setAttribute("font-family", "Trebuchet MS,Roboto,sans-serif");
      this.layer = document.createElementNS(NS, "g");
      this.draftLayer = document.createElementNS(NS, "g");
      this.handlesLayer = document.createElementNS(NS, "g");
      this.qmLayer = document.createElementNS(NS, "g");
      this.svg.append(this.layer, this.draftLayer, this.qmLayer, this.handlesLayer);
      host.appendChild(this.svg);
      this.offStore = store2.on(() => {
        this.dirty = true;
      });
      const h = host;
      h.addEventListener("pointerdown", this.onDown, true);
      h.addEventListener("pointermove", this.onHover, true);
      h.addEventListener("pointerleave", this.onLeave, true);
      for (const t of ["mousedown", "touchstart"]) h.addEventListener(t, this.onCompat, true);
      h.addEventListener("dblclick", this.onDbl, true);
      h.addEventListener("contextmenu", this.onCtx, true);
      document.addEventListener("keydown", this.onKey);
      document.addEventListener("keydown", this.onArrow, true);
      document.addEventListener("keydown", this.onShift);
      document.addEventListener("keyup", this.onShift);
      document.addEventListener("keydown", this.onCtrlDown);
      document.addEventListener("keyup", this.onCtrlUp);
      window.addEventListener("blur", this.onBlur);
      const loop2 = () => {
        this.raf = requestAnimationFrame(loop2);
        this.frame();
      };
      this.raf = requestAnimationFrame(loop2);
    }
    destroy() {
      this.offStore();
      this.groups?.clear();
      cancelAnimationFrame(this.raf);
      document.removeEventListener("keydown", this.onKey);
      document.removeEventListener("keydown", this.onArrow, true);
      document.removeEventListener("keydown", this.onShift);
      document.removeEventListener("keyup", this.onShift);
      document.removeEventListener("keydown", this.onCtrlDown);
      document.removeEventListener("keyup", this.onCtrlUp);
      window.removeEventListener("blur", this.onBlur);
      this.host.removeEventListener("pointerdown", this.onDown, true);
      this.host.removeEventListener("pointermove", this.onHover, true);
      this.host.removeEventListener("pointerleave", this.onLeave, true);
      for (const type of ["mousedown", "touchstart"]) this.host.removeEventListener(type, this.onCompat, true);
      this.host.removeEventListener("dblclick", this.onDbl, true);
      this.host.removeEventListener("contextmenu", this.onCtx, true);
      window.removeEventListener("pointermove", this.onMove);
      window.removeEventListener("pointerup", this.onUp);
      window.removeEventListener("pointercancel", this.onUp);
      this.svg.remove();
    }
    /* ---------- state setters ---------- */
    /** Place a one-point drawing at the current pointer without entering click-to-place mode. */
    placeSinglePointAtPointer(type) {
      const p = this.lastPointer;
      if (!p || !this.inPlot(p)) return false;
      return this.commitSinglePoint(type, pointToAnchor(this.m, p.x, p.y));
    }
    /** Place a one-point drawing at an exact price (the time anchor is the middle of the visible plot). Used by the chart's "+" button. */
    placeSinglePointAtPrice(type, price) {
      if (!Number.isFinite(price) || price <= 0) return false;
      const time = this.m.xToTime(this.m.plot().w / 2);
      return this.commitSinglePoint(type, time == null ? null : { time, price });
    }
    /* Shared commit for one-point tools: one undo step, the new drawing becomes the selection. */
    commitSinglePoint(type, anchor) {
      const def = TOOL_MAP[type];
      if (!def || def.points !== 1 || !anchor) return false;
      this.clearQM();
      if (this.draft) this.cancelDraft();
      const drawing = makeDrawing(type, [anchor], this.store.toolDefaults(type));
      def.init?.(drawing, this.m);
      this.store.add(drawing);
      this.tool = null;
      this.mode = "cursor";
      this.selection.clear();
      this.selection.add(drawing.id);
      this.dirty = true;
      this.updateCursor();
      this.hooks.changed?.();
      return true;
    }
    beginHoldBrush() {
      if (this.hold || this.draft || this.gesture || this.qm || !TOOL_MAP.brush) return;
      this.hold = { tool: this.tool, mode: this.mode };
      this.tool = "brush";
      this.mode = "cursor";
      this.dirty = true;
      this.updateCursor();
      this.hooks.changed?.();
    }
    endHoldBrush() {
      if (!this.hold) return;
      if (this.gesture?.k === "draw") {
        this.holdPending = true;
        return;
      }
      const h = this.hold;
      this.hold = null;
      this.holdPending = false;
      if (this.draft) this.cancelDraft();
      this.tool = h.tool;
      this.mode = h.mode;
      this.dirty = true;
      this.updateCursor();
      this.hooks.changed?.();
    }
    setTool(t) {
      this.hold = null;
      this.clearQM();
      if (this.draft) this.cancelDraft();
      this.tool = t;
      if (t) {
        this.mode = "cursor";
        this.selection.clear();
      }
      this.dirty = true;
      this.updateCursor();
      this.hooks.changed?.();
    }
    setMode(m) {
      this.hold = null;
      this.clearQM();
      this.cancelDraft();
      this.tool = null;
      this.mode = m;
      this.selection.clear();
      this.dirty = true;
      this.updateCursor();
      this.hooks.changed?.();
    }
    select(ids, additive = false) {
      if (!additive) this.selection.clear();
      ids.forEach((i) => this.selection.add(i));
      this.dirty = true;
      this.hooks.changed?.();
    }
    selected() {
      return [...this.selection].map((i) => this.store.get(i)).filter(Boolean);
    }
    /* ---------- context / geometry ---------- */
    ctx() {
      const m = this.m, dec = m.decimals();
      return {
        m,
        plot: m.plot(),
        bars: m.bars(),
        dec,
        barSec: m.barSec(),
        selected: false,
        draft: false,
        px: (a) => {
          const x = m.timeToX(a.time), y = m.priceToY(a.price);
          return x == null || y == null ? null : { x, y };
        },
        price: (p) => fmtPrice(p, dec)
      };
    }
    /* A malformed or temporarily unrenderable tool must not break the whole overlay frame. */
    primsOf(d2, c = this.ctx()) {
      try {
        return TOOL_MAP[d2.type].build({ ...c, selected: this.selection.has(d2.id) }, d2);
      } catch {
        return [];
      }
    }
    handlePts(d2, c = this.ctx()) {
      const t = TOOL_MAP[d2.type];
      if (t.handles) return t.handles(c, d2);
      return d2.points.map((a) => c.px(a));
    }
    /* `from` = pixel of the previous point, `fromA` = its exact anchor. Shift snaps the segment to the nearest 45 degrees;
       horizontal / vertical results copy the price / time of `fromA` so the line is exactly level / plumb. */
    /* ---------- quick measure (Shift+drag / Measure tool) ----------
       Lives outside the drawing store: no undo entries, no full re-render while dragging. */
  };

  // src/drawings/ui/panel-shared.js
  var el = (tag, cls = "", html = "") => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html) e.innerHTML = html;
    e.setAttribute("data-dr-ui", "");
    return e;
  };
  var getPath = (d2, path) => path.split(".").reduce((o, k) => o == null ? o : o[k], d2);
  function setPath(d2, path, v) {
    const ks = path.split(".");
    let o = d2;
    for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]];
    o[ks[ks.length - 1]] = v;
  }
  var esc2 = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  var hexOf = (c) => /^#[0-9a-f]{6}$/i.test(c) ? c : "#888888";
  var drTab = "style";
  var setDrTab = (id) => {
    drTab = id;
  };

  // src/drawings/ui/icons.js
  var d = (p) => `<path d="${p}" fill="none"/>`;
  var dot = (x, y) => `<circle cx="${x}" cy="${y}" r="1.8" fill="currentColor" stroke="none"/>`;
  var circ = (x, y) => `<circle cx="${x}" cy="${y}" r="2" fill="none"/>`;
  var posIcon = (side2) => {
    const long2 = side2 === "long", g2 = "#089981", r = "#f23645";
    const top = long2 ? g2 : r, bot = long2 ? r : g2;
    const letter = long2 ? '<path d="M10 5.300v4.500h4" fill="none" stroke="' + g2 + '" stroke-width="1.800"/>' : '<path d="M14 14.800c-.5-.8-1.200-1.100-2-1.100-1.100 0-1.900.5-1.900 1.300 0 1.700 4 .8 4 2.600 0 .9-.9 1.400-2.100 1.400-1 0-1.800-.3-2.300-1" fill="none" stroke="' + g2 + '" stroke-width="1.500"/>';
    return '<rect x="3.500" y="3" width="17" height="9" rx="1.500" fill="' + top + '" fill-opacity=".22" stroke="' + top + '"/><rect x="3.500" y="12" width="17" height="9" rx="1.500" fill="' + bot + '" fill-opacity=".22" stroke="' + bot + '"/><path d="M3.500 12h17" stroke="currentColor" stroke-width="1.300"/>' + letter;
  };
  var IC = {
    cursor: d("M5 3l13 8-6 1.5L9.5 19z"),
    trend: d("M4 19L20 5") + circ(4, 19) + circ(20, 5),
    hline: d("M2 12h20") + dot(12, 12),
    hray: d("M4 12h18") + circ(4, 12),
    vline: d("M12 2v20") + dot(12, 12),
    arrow: d("M4 20L19 5M19 5h-7M19 5v7"),
    pchannel: d("M3 17L19 7M3 23L19 13") + d("M3 17v6M19 7v6"),
    volumeprofile: d("M3 4h18M3 8h13M3 12h18M3 16h10M3 20h15"),
    fibret: d("M3 5h18M3 10h18M3 15h18M3 20h18") + d("M6 5v15"),
    long: posIcon("long"),
    short: posIcon("short"),
    brush: d("M4 20c3 0 4-2 4-3.500L18 4l2 2L10 16.500c0 2-2 3.500-6 3.500z"),
    rect: d("M4 6h16v12H4z"),
    text: d("M5 6V4h14v2M12 4v16M9 20h6"),
    pricelabel: d("M3 12l5-5h13v10H8z") + dot(9, 12),
    flag: d("M6 21V4M6 4h12l-3 4 3 4H6"),
    arrowup: d("M12 20V5M5 11l7-7 7 7"),
    arrowdown: d("M12 4v15M5 13l7 7 7-7"),
    measure: d("M4 20L20 4M4 20h6M4 20v-6M20 4h-6M20 4v6"),
    stay: d("M12 3l9 4-9 4-9-4zM3 12l9 4 9-4M3 17l9 4 9-4"),
    lock: d("M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3"),
    unlock: d("M6 11h12v9H6zM8 11V8a4 4 0 0 1 7-2.500"),
    eye: d("M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z") + circ(12, 12),
    eyeoff: d("M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM3 3l18 18"),
    trash: d("M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13"),
    undo: d("M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"),
    redo: d("M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3"),
    copy: d("M8 8h11v13H8zM5 16V3h11"),
    bell: d("M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4") + circ(12, 18),
    gear: d("M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z") + `<circle cx="12" cy="12" r="3" fill="none"/>`
  };
  var icon = (k, s = 20) => {
    if (k === "long" || k === "short") {
      const src = k === "long" ? "assets/images/long-position.png" : "assets/images/short-position.png";
      return `<img class="dr-position-icon" src="${src}" alt="" aria-hidden="true" loading="lazy" decoding="async" draggable="false" width="${s}" height="${s}" style="width:${s}px;height:${s}px;object-fit:contain;vertical-align:middle;display:inline-block" />`;
    }
    return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${IC[k] ?? IC.trend}</svg>`;
  };

  // src/drawings/ui/panel-floating.js
  var withFloating = (Base) => class extends Base {
    /* Floating style toolbar above the selected drawing and inline text editing (methods of DrawingUI; see panel.js). */
    /* The floating bar follows the selected geometry, but remains separate from the left tool palette and settings dialog. */
    updateFloating() {
      const sel = this.c.selected();
      if (!sel.length || this.c.draft || this.c.tool) {
        this.fb.hidden = true;
        this.fbKey = "";
        return;
      }
      const box = this.c.selectionBox();
      if (!box) {
        this.fb.hidden = true;
        return;
      }
      const d2 = sel[0], def = TOOL_MAP[d2.type];
      const key = sel.map((x2) => x2.id).join() + d2.locked + sel.length + d2.style.color + d2.style.width + d2.style.dash + d2.style.fill;
      if (key !== this.fbKey) {
        this.fbKey = key;
        const hasFill = def.fields.some((f) => f.key === "style.fill"), hasLine = def.fields.some((f) => f.key === "style.color");
        this.fb.innerHTML = "";
        const add = (n) => this.fb.appendChild(n);
        const addColorPicker = (key2, title) => {
          const wrap = el("div", "dr-float-color");
          const toggle = el("button", "icolor-toggle", `<span class="icolor-swatch" style="background:${hexOf(d2.style[key2])}"></span><span class="dr-fb-label">${title}</span>`);
          toggle.title = title;
          toggle.type = "button";
          toggle.setAttribute("aria-expanded", "false");
          const panel = el("div", "dr-color-panel");
          panel.hidden = true;
          panel.innerHTML = `${ColorPalette.html((c) => `data-float-color="${c}"`)}<label>HEX <input type="text" class="ihex" value="${hexOf(d2.style[key2])}" maxlength="7"></label><div class="iopacity"><span>Opacity</span><input type="range" min="0" max="100" value="${d2.style.opacity ?? 100}"><output>${d2.style.opacity ?? 100}%</output></div>`;
          toggle.onclick = () => {
            const open = panel.hidden;
            this.fb.querySelectorAll(".dr-color-panel").forEach((x2) => x2.hidden = true);
            this.fb.querySelectorAll(".dr-float-color .icolor-toggle").forEach((x2) => x2.setAttribute("aria-expanded", "false"));
            panel.hidden = !open;
            toggle.setAttribute("aria-expanded", String(open));
            if (open) {
              panel.removeAttribute("style");
              if (matchMedia("(max-width: 743px), (pointer: coarse) and (max-height: 500px)").matches) placeColorPanelBesideWindow(panel, toggle, toggle);
            }
          };
          const setColor = (hex2) => {
            this.store.begin();
            sel.forEach((x2) => {
              x2.style[key2] = hex2;
              if (key2 === "color" && !hasFill) x2.style.fill = hex2;
            });
            sel.forEach((x2) => this.store.saveToolDefaults(x2));
            this.store.touch();
            this.store.end();
            toggle.querySelector(".icolor-swatch").style.background = hex2;
            panel.querySelector(".ihex").value = hex2;
          };
          panel.querySelectorAll("[data-float-color]").forEach((b) => b.onclick = () => setColor(b.dataset.floatColor));
          const hex = panel.querySelector(".ihex");
          hex.onchange = () => {
            if (/^#[0-9a-f]{6}$/i.test(hex.value)) setColor(hex.value);
            else hex.value = hexOf(d2.style[key2]);
          };
          const range = panel.querySelector('input[type="range"]'), output = panel.querySelector("output");
          range.onpointerdown = () => this.store.begin();
          range.oninput = () => {
            const opacity = Math.max(0, Math.min(100, +range.value));
            sel.forEach((x2) => {
              x2.style.opacity = opacity;
              this.store.saveToolDefaults(x2);
            });
            this.store.touch();
            output.textContent = opacity + "%";
          };
          range.onchange = () => this.store.end();
          wrap.append(toggle, panel);
          add(wrap);
        };
        if (hasLine) addColorPicker("color", "Color");
        if (hasFill) addColorPicker("fill", "Fill");
        if (def.fields.some((f) => f.key === "style.width")) {
          const w3 = el("select");
          w3.title = "Line width";
          w3.innerHTML = [1, 2, 3, 4, 6].map((n) => `<option ${n === d2.style.width ? "selected" : ""}>${n}</option>`).join("");
          w3.onchange = () => this.store.mutate(() => sel.forEach((x2) => {
            x2.style.width = +w3.value;
            this.store.saveToolDefaults(x2);
          }));
          add(w3);
          const ds = el("select");
          ds.title = "Line style";
          ds.innerHTML = ["solid", "dashed", "dotted"].map((n) => `<option ${n === d2.style.dash ? "selected" : ""}>${n}</option>`).join("");
          ds.onchange = () => this.store.mutate(() => sel.forEach((x2) => {
            x2.style.dash = ds.value;
            this.store.saveToolDefaults(x2);
          }));
          add(ds);
        }
        const mk2 = (ic, t, fn2) => {
          const b = el("button", "dr-fbb", icon(ic, 16));
          b.title = t;
          b.onclick = fn2;
          add(b);
        };
        mk2("gear", "Settings", () => this.openSettings(d2));
        if (hostAlerts.canAlertOnDrawing(d2)) {
          const hasAlert = () => hostAlerts.hasDrawingAlert(d2);
          mk2("bell", "", () => {
            hostAlerts.toggleDrawingAlert(d2);
            syncBell();
          });
          const bell = this.fb.lastElementChild;
          bell.classList.add("dr-alert-action");
          const syncBell = () => {
            const active = hasAlert();
            bell.classList.toggle("is-active", active && hostAlerts.summariesForDrawing(d2.id).some((item) => item.status === "Active"));
            bell.title = active ? "Delete alert on this drawing" : "Add alert on this drawing";
            bell.setAttribute("aria-pressed", String(active));
          };
          syncBell();
          const onAlertsChanged = () => {
            if (bell.isConnected) syncBell();
            else window.removeEventListener("alerts-ui-updated", onAlertsChanged);
          };
          window.addEventListener("alerts-ui-updated", onAlertsChanged);
        }
        mk2(d2.locked ? "lock" : "unlock", d2.locked ? "Unlock" : "Lock", () => this.store.mutate(() => {
          const v = !d2.locked;
          sel.forEach((x2) => {
            x2.locked = v;
          });
        }));
        mk2("eyeoff", "Hide", () => {
          this.store.mutate(() => sel.forEach((x2) => {
            x2.hidden = true;
          }));
          this.c.selection.clear();
          this.c.hooks.changed?.();
        });
        mk2("copy", "Clone (Ctrl+D)", () => this.c.duplicateSelection());
        mk2("trash", "Delete (Del)", () => this.c.deleteSelection(true));
      }
      this.fb.hidden = false;
      const hr = this.host.getBoundingClientRect(), sr = this.c.svg.getBoundingClientRect();
      this.fb.style.setProperty("--plot-tools-width", `${Math.max(0, sr.width - 8)}px`);
      const w2 = this.fb.offsetWidth, h = this.fb.offsetHeight;
      let x = sr.left - hr.left + box.x + box.w / 2 - w2 / 2, y = sr.top - hr.top + box.y - h - 10;
      if (y < 4) y = sr.top - hr.top + box.y + box.h + 10;
      x = Math.max(sr.left - hr.left + 4, Math.min(x, sr.left - hr.left + sr.width - w2 - 4));
      y = Math.max(4, Math.min(y, hr.height - h - 40));
      this.fb.style.left = x + "px";
      this.fb.style.top = y + "px";
    }
    /* ---------- text editor ---------- */
    /* Inline text editing writes content to the selected drawing; it is not part of the reusable tool-style defaults. */
    editText(d2) {
      const box = this.c.selectionBox(), sr = this.c.svg.getBoundingClientRect(), hr = this.host.getBoundingClientRect();
      const ta = el("textarea", "dr-ta");
      ta.value = d2.props.text ?? "";
      ta.rows = 2;
      ta.style.left = sr.left - hr.left + (box?.x ?? 40) + "px";
      ta.style.top = sr.top - hr.top + (box?.y ?? 40) + "px";
      this.host.appendChild(ta);
      ta.focus();
      ta.select();
      let done = false;
      const end = (ok) => {
        if (done) return;
        done = true;
        if (ok && ta.value !== d2.props.text) this.store.update(d2.id, (x) => {
          x.props.text = ta.value || " ";
        });
        ta.remove();
      };
      ta.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          end(true);
        }
        if (e.key === "Escape") end(false);
      };
      ta.onblur = () => end(true);
    }
  };

  // src/drawings/ui/wall-time.js
  var tzName = () => currentTimeZone();
  var wallFmts = {};
  var wallFmt = () => {
    const zone = tzName();
    return wallFmts[zone] ??= new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  };
  var wallParts = (t) => {
    const o = {};
    for (const x of wallFmt().formatToParts(new Date(t * 1e3))) o[x.type] = x.value;
    return o;
  };
  var toWall = (t) => {
    const o = wallParts(t);
    return `${o.year}-${o.month}-${o.day}T${o.hour}:${o.minute}:${o.second}`;
  };
  var fromWall = (str) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(str || "");
    if (!m) return NaN;
    const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) / 1e3;
    let t = asUtc;
    for (let k = 0; k < 2; k++) {
      const o = wallParts(t);
      t += asUtc - Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour, +o.minute, +o.second) / 1e3;
    }
    return t;
  };

  // src/drawings/ui/panel-settings.js
  var withSettings = (Base) => class extends Base {
    /* Per-drawing settings dialog, its field rows and the context menu (methods of DrawingUI). */
    /* ---------- settings dialog ---------- */
    /* Settings edit the live drawing inside one store transaction; closing the dialog commits it as a single undo step. */
    openSettings(d2) {
      this.closeSettings();
      const def = TOOL_MAP[d2.type], p = el("div", "dr-set");
      p.setAttribute("role", "dialog");
      p.setAttribute("aria-label", def.label + " settings");
      this.settings = p;
      this.settingsId = d2.id;
      appEvents.emit(APP_EVENTS.MODAL_PANEL_OPENED, { panelType: "drawing" });
      p.innerHTML = `<div class="dr-sh"><b>${esc2(def.label)}</b><button class="dr-x" type="button" title="Close" aria-label="Close" data-dr-ui>\u2715</button></div><div class="dr-tabs" role="tablist" data-dr-ui></div><div class="dr-sb dr-sb-style"></div><div class="dr-sb dr-sb-coords" hidden></div><div class="dr-sb dr-alert-pane" hidden><div class="dr-alert-state"></div><div class="dr-alert-list"></div><div class="dr-alert-actions"><button type="button" class="primary" data-dr-alert-create>Create alert</button><button type="button" data-dr-alert-manage>Manage all alerts</button></div></div>
    <div class="dr-sf"><button type="button" data-a="def" data-dr-ui>Reset to Default</button><button data-a="ok" class="pri" data-dr-ui>Done</button></div>`;
      const body = p.querySelector(".dr-sb-style"), cbody = p.querySelector(".dr-sb-coords"), abody = p.querySelector(".dr-alert-pane"), tabs = p.querySelector(".dr-tabs");
      this.store.begin();
      const rows = [];
      const live = () => {
        this.store.saveToolDefaults(d2);
        this.store.touch();
        rows.forEach((r) => r.sync?.());
      };
      for (const f of colorFieldsTogether(def.fields)) {
        if (f.when && !f.when(d2)) continue;
        const r = this.fieldRow(d2, f, live);
        rows.push(r);
        body.appendChild(r);
      }
      const refreshDrawingAlerts = () => {
        const items = hostAlerts.summariesForDrawing(d2.id);
        const state2 = abody.querySelector(".dr-alert-state"), list = abody.querySelector(".dr-alert-list");
        state2.textContent = `${items.length} alert${items.length === 1 ? "" : "s"} attached to this drawing`;
        list.replaceChildren();
        if (!items.length) {
          const empty = el("div", "dr-alert-item");
          empty.innerHTML = `<b>No alerts yet</b><span>Create an alert to monitor price interaction with this drawing.</span>`;
          list.append(empty);
        }
        items.forEach((item) => {
          const row = el("div", "dr-alert-item"), title = el("b", "", `${item.symbol} \xB7 ${item.summary}`), meta = el("span", "", item.status), edit = el("button", "", "Edit");
          edit.type = "button";
          edit.onclick = () => hostAlerts.openById(item.id);
          row.append(title, meta, edit);
          list.append(row);
        });
      };
      abody.querySelector("[data-dr-alert-create]").onclick = () => hostAlerts.openForDrawing(d2);
      abody.querySelector("[data-dr-alert-manage]").onclick = () => hostAlerts.openManager();
      refreshDrawingAlerts();
      window.addEventListener("alerts-ui-updated", refreshDrawingAlerts);
      p._refreshDrawingAlerts = refreshDrawingAlerts;
      const hasCoords = !def.hideCoords && d2.points.length, showTime = def.group !== "lines";
      if (hasCoords) {
        const pts2 = el("div", "dr-pts"), n = d2.points.length, dec = this.c.m.decimals();
        pts2.innerHTML = `<div class="dr-cr dr-cr-h"><span></span><span>Price</span>${showTime ? "<span>Time</span>" : ""}</div>`;
        if (!showTime) pts2.classList.add("no-time");
        const names = n === 2 ? ["Start", "End"] : n === 3 ? ["A", "B", "C"] : null;
        d2.points.forEach((a, i) => {
          const row = el("div", "dr-cr");
          row.innerHTML = `<span title="Point ${i + 1}">${names ? names[i] : "P" + (i + 1)}</span>`;
          const pr = el("input");
          pr.type = "number";
          pr.step = "any";
          pr.value = fmtPrice(a.price, dec);
          pr.title = "Price";
          pr.onchange = () => {
            if (Number.isFinite(+pr.value) && pr.value !== "") {
              d2.points[i].price = +pr.value;
              live();
            }
          };
          const tm = showTime ? el("input") : null;
          if (tm) tm.type = "datetime-local";
          if (tm) {
            tm.step = "1";
            tm.title = "Time (" + tzName() + ")";
            tm.value = toWall(a.time);
            tm.onchange = () => {
              const t = fromWall(tm.value);
              if (Number.isFinite(t)) {
                d2.points[i].time = t;
                live();
              }
            };
          }
          row.sync = () => {
            if (document.activeElement !== pr) pr.value = fmtPrice(d2.points[i].price, dec);
            if (tm && document.activeElement !== tm) tm.value = toWall(d2.points[i].time);
          };
          rows.push(row);
          tm ? row.append(pr, tm) : row.append(pr);
          pts2.appendChild(row);
        });
        cbody.appendChild(pts2);
      }
      const hasStyle = body.children.length > 0;
      const hasAlerts = hostAlerts.canOpenForDrawing() && hostAlerts.canAlertOnDrawing(d2);
      const showTab = (id) => {
        if (id === "coords" && !hasCoords) id = hasStyle ? "style" : "alerts";
        if (id === "style" && !hasStyle) id = hasCoords ? "coords" : "alerts";
        if (id === "alerts" && !hasAlerts) id = hasCoords ? "coords" : "style";
        if (id === "alerts") refreshDrawingAlerts();
        setDrTab(id);
        body.hidden = id !== "style";
        cbody.hidden = id !== "coords";
        abody.hidden = id !== "alerts";
        tabs.querySelectorAll("button").forEach((x) => {
          const on = x.dataset.tab === id;
          x.classList.toggle("on", on);
          x.setAttribute("aria-selected", String(on));
        });
      };
      const tabDefs = [["style", "Style", hasStyle], ["coords", "Coordinates", hasCoords], ["alerts", "Alerts", hasAlerts]].filter((x) => x[2]);
      if (tabDefs.length > 1) {
        for (const [id, label2] of tabDefs) {
          const tb = el("button", "", label2);
          tb.type = "button";
          tb.dataset.tab = id;
          tb.setAttribute("role", "tab");
          tb.onclick = () => showTab(id);
          tabs.appendChild(tb);
        }
      } else tabs.hidden = true;
      showTab(drTab);
      const head = p.querySelector(".dr-sh");
      head.setAttribute("data-dr-ui", "");
      head.style.cursor = "move";
      head.style.userSelect = "none";
      head.style.touchAction = "none";
      let dragS = null;
      head.addEventListener("pointerdown", (e) => {
        if (e.target.closest("button")) return;
        const hr = this.host.getBoundingClientRect(), pr = p.getBoundingClientRect();
        dragS = { x: e.clientX, y: e.clientY, left: pr.left - hr.left, top: pr.top - hr.top, w: pr.width, h: pr.height, hw: hr.width, hh: hr.height };
        head.setPointerCapture?.(e.pointerId);
        e.preventDefault();
        e.stopPropagation();
      });
      head.addEventListener("pointermove", (e) => {
        if (!dragS) return;
        const l = Math.max(0, Math.min(dragS.hw - dragS.w, dragS.left + e.clientX - dragS.x));
        const t = Math.max(0, Math.min(dragS.hh - Math.min(dragS.h, dragS.hh), dragS.top + e.clientY - dragS.y));
        p.style.left = l + "px";
        p.style.top = t + "px";
      });
      const endDrag = () => {
        dragS = null;
      };
      head.addEventListener("pointerup", endDrag);
      head.addEventListener("pointercancel", endDrag);
      const close = () => this.closeSettings();
      p.querySelector(".dr-x").onclick = close;
      p.querySelector("[data-a=ok]").onclick = close;
      p.querySelector("[data-a=def]").onclick = () => {
        const left = p.style.left, top = p.style.top;
        this.store.resetTool(d2);
        this.openSettings(d2);
        if (this.settings && left) {
          this.settings.style.left = left;
          this.settings.style.top = top;
        }
      };
      this.host.appendChild(p);
      requestAnimationFrame(() => {
        if (!p.isConnected) return;
        const hostRect = this.host.getBoundingClientRect();
        const panelRect = p.getBoundingClientRect();
        const watchlist = document.querySelector("#side:not(.hidden)");
        const watchRect = watchlist?.getBoundingClientRect();
        let left = Math.max(8, panelRect.left - hostRect.left);
        let top = Math.max(8, panelRect.top - hostRect.top);
        if (watchRect && panelRect.right > watchRect.left && panelRect.left < watchRect.right && panelRect.bottom > watchRect.top && panelRect.top < watchRect.bottom) {
          const leftOfWatchlist = watchRect.left - hostRect.left - panelRect.width - 12;
          left = leftOfWatchlist >= 8 ? leftOfWatchlist : Math.max(8, Math.min(left, watchRect.left - hostRect.left - panelRect.width - 8));
        }
        left = Math.min(left, Math.max(8, hostRect.width - panelRect.width - 8));
        top = Math.min(top, Math.max(8, hostRect.height - Math.min(panelRect.height, hostRect.height) - 8));
        p.style.left = `${left}px`;
        p.style.top = `${top}px`;
      });
      p.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Escape") close();
      });
    }
    closeSettings() {
      if (this.settings) {
        if (this.settings._refreshDrawingAlerts) window.removeEventListener("alerts-ui-updated", this.settings._refreshDrawingAlerts);
        this.settings.remove();
        this.settings = null;
        this.store.end();
      }
    }
    /* Field descriptors are supplied by each tool, keeping this renderer generic across different drawing types. */
    fieldRow(d2, f, live) {
      const row = el("div", "dr-row");
      row.innerHTML = `<span>${esc2(f.label)}</span>`;
      const m = this.c.m;
      const v = f.get ? f.get(d2, m) : getPath(d2, f.key);
      const set = (x) => {
        if (f.set) f.set(d2, x, m);
        else setPath(d2, f.key, x);
        live();
      };
      let inp;
      switch (f.type) {
        case "color": {
          const wrap = el("div", "dr-color-control");
          const toggle = el("button", "icolor-toggle", `<span class="icolor-swatch" style="background:${hexOf(v)}"></span>${esc2(f.label)}`);
          toggle.type = "button";
          toggle.setAttribute("aria-expanded", "false");
          toggle.setAttribute("aria-label", f.label);
          const panel = el("div", "dr-color-panel");
          panel.hidden = true;
          panel.innerHTML = `${ColorPalette.html((c) => `data-draw-color="${c}"`)}<label>HEX <input type="text" class="ihex" value="${hexOf(v)}" maxlength="7"></label><div class="iopacity"><span>Opacity</span><input type="range" min="0" max="100" value="${d2.style.opacity ?? 100}"><output>${d2.style.opacity ?? 100}%</output></div>`;
          toggle.onclick = () => {
            panel.hidden = !panel.hidden;
            toggle.setAttribute("aria-expanded", String(!panel.hidden));
            if (panel.hidden) return;
            placeColorPanelBesideWindow(panel, toggle, toggle.closest(".dr-set") || toggle);
            toggle.closest(".dr-sb")?.addEventListener("scroll", () => {
              panel.hidden = true;
              toggle.setAttribute("aria-expanded", "false");
            }, { once: true });
          };
          const update = (hex) => {
            set(hex);
            toggle.querySelector(".icolor-swatch").style.background = hex;
            panel.querySelector(".ihex").value = hex;
          };
          panel.querySelectorAll("[data-draw-color]").forEach((b) => b.onclick = () => update(b.dataset.drawColor));
          const hi = panel.querySelector(".ihex");
          hi.onchange = () => {
            if (/^#[0-9a-f]{6}$/i.test(hi.value)) update(hi.value);
            else hi.value = hexOf(f.get ? f.get(d2, m) : getPath(d2, f.key));
          };
          const range = panel.querySelector('input[type="range"]'), out = panel.querySelector("output");
          range.onpointerdown = () => live();
          range.oninput = () => {
            d2.style.opacity = Math.max(0, Math.min(100, +range.value));
            out.textContent = range.value + "%";
            live();
          };
          if (f.noOpacity) range.parentElement.remove();
          inp = wrap;
          wrap.append(toggle, panel);
          break;
        }
        case "number": {
          const i = el("input");
          i.type = "number";
          i.value = String(v);
          if (f.min != null) i.min = String(f.min);
          if (f.max != null) i.max = String(f.max);
          i.step = String(f.step ?? 1);
          i.onchange = () => {
            let n = +i.value;
            if (!Number.isFinite(n)) return;
            if (f.min != null) n = Math.max(f.min, n);
            if (f.max != null) n = Math.min(f.max, n);
            i.value = String(n);
            set(n);
            if (f.get) i.value = String(f.get(d2, m));
          };
          if (f.get) row.sync = () => {
            if (document.activeElement !== i) i.value = String(f.get(d2, m));
          };
          inp = i;
          break;
        }
        case "bool": {
          const i = el("input");
          i.type = "checkbox";
          i.checked = !!v;
          i.onchange = () => set(i.checked);
          inp = i;
          break;
        }
        case "select": {
          const i = el("select");
          i.innerHTML = (f.options ?? []).map((o) => {
            const [val, lab] = Array.isArray(o) ? o : [o, o];
            return `<option value="${esc2(val)}" ${val === v ? "selected" : ""}>${esc2(lab)}</option>`;
          }).join("");
          i.onchange = () => set(i.value);
          inp = i;
          break;
        }
        case "text": {
          const i = el("input");
          i.type = "text";
          i.value = v ?? "";
          i.oninput = () => set(i.value);
          inp = i;
          break;
        }
        case "textarea": {
          const i = el("textarea");
          i.rows = 3;
          i.value = v ?? "";
          i.oninput = () => set(i.value);
          inp = i;
          break;
        }
        case "levels": {
          const wrap = el("div", "dr-lv");
          row.classList.add("col");
          v.forEach((l) => {
            const r = el("div", "dr-lr"), cb = el("input");
            cb.type = "checkbox";
            cb.checked = l.on;
            cb.onchange = () => {
              l.on = cb.checked;
              live();
            };
            const nv = el("input");
            nv.type = "number";
            nv.step = "any";
            nv.value = String(l.v);
            nv.onchange = () => {
              if (Number.isFinite(+nv.value)) {
                l.v = +nv.value;
                live();
              }
            };
            const colorRow = this.fieldRow(d2, { type: "color", label: "Level color", noOpacity: true, get: () => l.color, set: (_, hex) => {
              l.color = hex;
            } }, live);
            r.append(cb, nv, colorRow.querySelector(".dr-color-control"));
            wrap.appendChild(r);
          });
          inp = wrap;
          break;
        }
      }
      row.appendChild(inp);
      return row;
    }
    /* ---------- tiny context menu (falls back if app's showMenu is unavailable) ---------- */
    menu(x, y, items, railAnchor) {
      const above = !!railAnchor && matchMedia("(max-width: 743px), (pointer: coarse) and (max-height: 500px)").matches;
      if (above) {
        x = railAnchor.left;
        y = railAnchor.top - 4;
      }
      this.closeFly?.();
      this.fallbackMenu?.remove();
      const showMenu2 = hostMenu();
      if (showMenu2) {
        showMenu2(x, y, items, { above });
        return;
      }
      const m = el("div", "dr-menu");
      m.style.left = x + "px";
      m.style.top = y + "px";
      items.forEach(([t, fn2]) => {
        const b = el("button", "", esc2(t));
        b.onclick = () => {
          m.remove();
          fn2();
        };
        m.appendChild(b);
      });
      this.fallbackMenu = m;
      m.classList.toggle("rail-menu", above);
      document.body.appendChild(m);
      if (above) {
        m.style.left = Math.max(4, Math.min(x, innerWidth - m.offsetWidth - 4)) + "px";
        m.style.top = Math.max(4, y - m.offsetHeight) + "px";
      }
      const off = (e) => {
        if (!m.contains(e.target)) {
          m.remove();
          document.removeEventListener("pointerdown", off, true);
        }
      };
      document.addEventListener("pointerdown", off, true);
    }
  };
  function colorFieldsTogether(fields) {
    const textIndex = fields.findIndex((f) => f.key === "style.textColor");
    const colorIndex = fields.findIndex((f) => f.key === "style.color");
    if (textIndex < 0 || colorIndex < 0 || textIndex === colorIndex + 1) return fields;
    const ordered = fields.filter((_, i) => i !== textIndex);
    ordered.splice(ordered.indexOf(fields[colorIndex]) + 1, 0, fields[textIndex]);
    return ordered;
  }

  // src/drawings/ui/panel.js
  var inGroup = (g2) => (d2) => TOOL_MAP[d2.type]?.group === g2;
  var DrawingUI = class extends withSettings(withFloating(class {
  })) {
    constructor(host, c, store2) {
      super();
      this.host = host;
      this.c = c;
      this.store = store2;
      this.bar = el("div", "dr-tb");
      this.fly = el("div", "dr-fly");
      this.fb = el("div", "dr-fb");
      this.hint = el("div", "dr-hint");
      this.settings = null;
      this.settingsId = "";
      this.lastTool = {};
      this.flyGroup = "";
      this.btns = /* @__PURE__ */ new Map();
      this.fbKey = "";
      this.fly.hidden = true;
      this.fb.hidden = true;
      this.hint.hidden = true;
      host.append(this.bar, this.fly, this.fb, this.hint);
      for (const g2 of GROUPS) this.lastTool[g2.id] = TOOLS.find((t) => t.group === g2.id).type;
      appEvents.on(APP_EVENTS.MODAL_PANEL_OPENED, ({ panelType }) => {
        if (panelType !== "drawing" && this.settings) {
          this.closeSettings();
        }
      });
      this.buildBar();
      this.onDocumentPointerDown = (e) => {
        const target = e.target;
        if (this.settings && !this.settings.contains(target) && !target.closest(".al-create-backdrop")) this.closeSettings();
        if (target && (this.bar.contains(target) || this.fly.contains(target))) return;
        this.closeFly();
      };
      document.addEventListener("pointerdown", this.onDocumentPointerDown, true);
      c.hooks.changed = () => this.refresh();
      c.hooks.editText = (d2) => this.editText(d2);
      c.hooks.openSettings = (d2) => this.openSettings(d2);
      c.hooks.menu = (x, y, items) => this.menu(x, y, items);
      store2.on(() => this.refresh());
      window.addEventListener("indchange", () => this.refresh());
    }
    btn(id, ic, title, fn2, cls = "", eventType = "click") {
      const b = el("button", "dr-b " + cls, icon(ic));
      b.title = title;
      b.dataset.id = id;
      b.addEventListener(eventType, (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (eventType !== "pointerdown") this.closeFly();
        this.closeToolbarMenu();
        fn2();
      }, { passive: false });
      this.btns.set(id, b);
      return b;
    }
    sep() {
      return el("div", "dr-sep");
    }
    /* The toolbar is generated from registry groups so its visible order stays coupled to the registered tool set. */
    buildBar() {
      const c = this.c, bar2 = this.bar;
      bar2.append(
        this.btn("cursor", "cursor", "Cursor / select (Esc)", () => {
          c.setTool(null);
          c.setMode("cursor");
        }),
        this.sep()
      );
      for (const g2 of GROUPS) {
        const b = this.btn("g:" + g2.id, g2.icon, g2.label, () => this.openFly(g2.id, b), "dr-grp", "pointerdown");
        b.oncontextmenu = (e) => {
          e.preventDefault();
          this.openFly(g2.id, b);
        };
        bar2.appendChild(b);
      }
      bar2.append(
        this.sep(),
        this.btn("lockall", "lock", "Lock / unlock all drawings", () => {
          const v = !store2(this).items.every((d2) => d2.locked);
          store2(this).setAll("locked", v);
        }),
        this.btn("hideall", "eye", "Hide / show\u2026", () => {
          const b = this.btns.get("hideall").getBoundingClientRect(), st = this.hideState();
          const lHide = st.l !== true, tHide = st.t !== true, iHide = st.i !== true;
          this.menu(b.right + 4, b.top, [
            [lHide ? "Hide lines" : "Show lines", () => this.setGroupHidden("lines", lHide)],
            [tHide ? "Hide tools" : "Show tools", () => this.setGroupHidden("other", tHide)],
            [iHide ? "Hide indicators" : "Show indicators", () => this.setIndicatorsHidden(iHide)]
          ], b);
        }),
        this.btn("clear", "trash", "Delete\u2026", () => {
          const b = this.btns.get("clear").getBoundingClientRect();
          const drop = (pred) => () => {
            store2(this).clear(pred);
            c.selection.clear();
            c.hooks.changed?.();
          };
          this.menu(b.right + 4, b.top, [
            ["Delete Lines", drop(inGroup("lines"))],
            ["Delete Tools", drop(inGroup("other"))],
            ["Delete Indicators", () => {
              hostIndicators.removeAll();
            }]
          ], b);
        }),
        this.sep(),
        this.btn("undo", "undo", "Undo (Ctrl+Z)", () => {
          store2(this).doUndo();
        }),
        this.btn("redo", "redo", "Redo (Ctrl+Shift+Z)", () => {
          store2(this).doRedo();
        })
      );
      function store2(u) {
        return u.store;
      }
    }
    /* Hidden state per category: true = everything hidden, false = something visible, null = nothing to hide.
       l = lines, t = tools, d = all drawings (lines + tools), i = indicators. */
    hideState() {
      const items = this.store.items, ind = hostIndicators.api();
      const of = (g2) => {
        const xs = items.filter(inGroup(g2));
        return xs.length ? xs.every((d2) => d2.hidden) : null;
      };
      return {
        l: of("lines"),
        t: of("other"),
        d: items.length ? items.every((d2) => d2.hidden) : null,
        i: ind && ind.count && ind.count() ? ind.allHidden() : null
      };
    }
    setDrawingsHidden(v) {
      this.store.setAll("hidden", v);
      if (v) this.c.selection.clear();
      this.refresh();
    }
    /* Hide / show only the drawings of one toolbar tab ("lines" or "other" = Tools), independent of the other tab. */
    setGroupHidden(g2, v) {
      this.store.setAll("hidden", v, inGroup(g2));
      if (v) {
        for (const id of [...this.c.selection]) if (this.store.get(id)?.hidden) this.c.selection.delete(id);
      }
      this.refresh();
    }
    setIndicatorsHidden(v) {
      hostIndicators.setVisible(!v);
      this.refresh();
    }
    /* The shared context menu (hide / delete lists) is a second popup that must not stay open beside a flyout. */
    closeToolbarMenu() {
      const shared = document.getElementById("ctx");
      if (shared) shared.hidden = true;
      this.fallbackMenu?.remove();
      this.fallbackMenu = null;
    }
    openFly(gid, anchor) {
      this.closeToolbarMenu();
      if (this.flyGroup === gid && !this.fly.hidden) {
        this.closeFly();
        return;
      }
      this.flyGroup = gid;
      const tools = TOOLS.filter((t) => t.group === gid);
      this.fly.innerHTML = `<div class="dr-fh">${esc2(GROUPS.find((g2) => g2.id === gid).label)}</div>` + tools.map((t) => `<button data-t="${t.type}" data-dr-ui>${icon(t.icon, 18)}<span>${esc2(t.label)}</span><em>${t.hotkey ?? ""}</em></button>`).join("");
      this.fly.querySelectorAll("button").forEach((b) => b.onclick = () => {
        const t = b.dataset.t;
        this.lastTool[gid] = t;
        this.closeFly();
        this.c.setTool(t);
      });
      const r = anchor.getBoundingClientRect(), h = this.host.getBoundingClientRect();
      this.fly.hidden = false;
      if (window.matchMedia("(max-width: 743px), (pointer: coarse) and (max-height: 500px)").matches) {
        const left = Math.max(4, Math.min(r.left - h.left + r.width / 2 - this.fly.offsetWidth / 2, h.width - this.fly.offsetWidth - 4));
        const top = Math.max(4, h.height - this.bar.offsetHeight - this.fly.offsetHeight - 8);
        this.fly.style.left = left + "px";
        this.fly.style.top = top + "px";
      } else {
        this.fly.style.left = r.right - h.left + 4 + "px";
        this.fly.style.top = Math.max(4, Math.min(r.top - h.top, h.height - this.fly.offsetHeight - 4)) + "px";
      }
    }
    closeFly() {
      this.fly.hidden = true;
      this.flyGroup = "";
    }
    destroy() {
      document.removeEventListener("pointerdown", this.onDocumentPointerDown, true);
      this.closeFly();
    }
    /* ---------- refresh (toolbar state, floating bar, hint) ---------- */
    /* Derive button state from controller/store state instead of maintaining a second mutable UI model. */
    refresh() {
      const c = this.c, cur = c.tool ? TOOL_MAP[c.tool] : null;
      if (cur && !c.hold) this.lastTool[cur.group] = cur.type;
      const on = (id, v) => this.btns.get(id)?.classList.toggle("on", v);
      on("cursor", !c.tool && c.mode === "cursor");
      for (const g2 of GROUPS) {
        const b = this.btns.get("g:" + g2.id);
        const t = TOOL_MAP[this.lastTool[g2.id]];
        b.classList.toggle("on", cur?.group === g2.id);
        b.innerHTML = icon(t.icon);
        b.title = `${g2.label}: ${t.label}`;
      }
      const items = this.store.items;
      this.btns.get("lockall").innerHTML = icon(items.length && items.every((d2) => d2.locked) ? "lock" : "unlock");
      on("lockall", !!items.length && items.every((d2) => d2.locked));
      const hs = this.hideState(), hAny = hs.d === true || hs.i === true || hs.l === true || hs.t === true, hAll = hAny && hs.d !== false && hs.i !== false;
      this.btns.get("hideall").innerHTML = icon(hAll ? "eyeoff" : "eye");
      on("hideall", hAny);
      this.btns.get("undo").disabled = !this.store.canUndo();
      this.btns.get("redo").disabled = !this.store.canRedo();
      if (cur) {
        const n = c.draft ? c.draft.d.points.length : 0, need = typeof cur.points === "number" ? cur.points : 0;
        this.hint.hidden = false;
        this.hint.textContent = cur.points === "free" ? `${cur.label}: press and drag` : cur.points === "multi" ? `${cur.label}: click to add points \xB7 double-click / Enter to finish` : `${cur.label}: click ${need === 1 ? "to place" : `point ${n + 1} of ${need}`} \xB7 Esc to cancel`;
      } else if (c.mode === "eraser") {
        this.hint.hidden = false;
        this.hint.textContent = "Eraser: click or drag over drawings to delete them";
      } else this.hint.hidden = true;
      this.updateFloating();
    }
  };

  // src/drawings/index.js
  function initDrawings(b, host, chartEl) {
    const store2 = new DrawingStore(b.store, 100, b.keys);
    const mapper = new LwcMapper(b.chart, b.series, b.bars, chartEl, b.dec);
    const ctl = new Controller(host, mapper, store2);
    const ui = new DrawingUI(host, ctl, store2);
    let cur = "";
    const watch = () => {
      requestAnimationFrame(watch);
      const s = b.sym();
      if (s && s !== cur) {
        cur = s;
        ctl.cancelDraft();
        ctl.selection.clear();
        store2.load(s);
        ui.closeSettings();
        ui.refresh();
      }
    };
    watch();
    ui.refresh();
    return { store: store2, ctl, ui, mapper, toolMap: TOOL_MAP };
  }
  var w = window;
  if (w.TVDR && w.LightweightCharts) {
    w.DR = initDrawings(w.TVDR, document.getElementById("cw"), document.getElementById("chart"));
    w.DRX = { DrawingUI };
    const idx = typeof PANE === "number" ? PANE : 0;
    const bridge = () => idx ? w.PaneBridge.host() : w.MC;
    const notify = () => {
      try {
        const m = bridge();
        m && m.barChanged && m.barChanged(idx);
      } catch (_) {
      }
    };
    w.DR.store.on(notify);
    const prevChanged = w.DR.ctl.hooks.changed;
    w.DR.ctl.hooks.changed = function() {
      if (prevChanged) prevChanged.apply(this, arguments);
      notify();
    };
    if (!idx) w.DR.ctl.keysOff = () => !!(w.MC && w.MC.keysBlocked && w.MC.keysBlocked());
    w.addEventListener("storage", (e) => {
      const st = w.DR.store;
      if (!st.symbol || e.key !== st.key(st.symbol)) return;
      w.DR.ctl.cancelDraft();
      w.DR.ctl.selection.clear();
      st.load(st.symbol);
    });
    w.dispatchEvent(new Event("tvdr:ready"));
  }

  // src/core/startup.js
  var timezoneLabel = document.getElementById("replay-tz-label");
  if (timezoneLabel) {
    const showTimeZone = () => {
      timezoneLabel.textContent = currentTimeZone();
    };
    showTimeZone();
    addEventListener("tzchange", showTimeZone);
  }
  appEvents.emit(APP_EVENTS.APP_START);
})();

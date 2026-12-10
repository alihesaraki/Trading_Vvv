# Architecture

## Runtime shape

`index.html` holds the loading skeleton, the CSP and two small scripts: `assets/js/pane-bootstrap.js` (marks an iframe pane and strips the phone-layout media rules; it publishes no globals) and `assets/js/loader.js` at the end of `<body>`. The loader runs strictly in this order:

1. `assets/js/alert-database.js` is loaded and `openLocalAlertDB()` is awaited for at most 6 s. IndexedDB is optional: if the script fails to load, the open rejects (`database-missing`, `unsupported-browser`, any other error) or times out, the app still starts and keeps alerts in localStorage. `window.alertStorageStatus = { mode: 'fallback', reason }` makes the alert UI show a notice (see [ALERTS.md](ALERTS.md#storage)). A late result of an abandoned open is ignored, so the alert list never changes source mid-session.
2. Lightweight Charts 5.3.0 (local file first, then jsDelivr, cdnjs and unpkg, each checked by Subresource Integrity against `LIB_INTEGRITY`).
3. `dist/min/app.js`: the whole application as **one esbuild IIFE** (`"use strict"`).

The application is a single ES-module graph with the entry `src/application.js`; alerts, indicators and drawings are part of it. Modules use each other through `import`, so there are no bare globals. The remaining coupling goes through `window` and is limited to: `TVDR` (chart bridge, `chart/chart.js`), `DR` / `DRX` (`drawings/index.js`), `MC` and `MCP` (multi-chart), `isDrawingAlertable`, and the alert helpers the drawings layer reads through `src/drawings/host.js` (`openAlertForDrawing`, `canAlertOnDrawing`, `toggleDrawingAlert`, `hasDrawingAlert`, `getDrawingAlertSummaries`). The indicator engine is published as `features.indicators` (`core/features.js`).

- Evaluation order is the import order in `src/application.js`; it stays a runtime contract (for example `core/startup.js` must be last, because it emits `APP_START` after every listener exists).
- `scripts/esm.mjs` is not part of the production build. Only the unit-test loader (`tests/helpers/load-fragments.mjs`) uses it, to run modules inside `node:vm` contexts with stubbed globals.
- Chart history, the live socket and the ticker list start independently. Initial REST requests use the same timeout, retry and host cooldown rules as later requests.

## Build

```
src/application.js (+ everything it imports)  ->  dist/app.js        readable IIFE (scripts/build.mjs)
                                              ->  dist/min/app.js    minified IIFE + external dist/min/app.js.map (scripts/build-min.mjs)
src/<feature>/styles/*.css (manifest order)   ->  dist/style.css     concatenated (scripts/build.mjs)
                                              ->  dist/min/style.css minified + external map
```

`npm run build` (and `build:ci`) produce all four outputs. `scripts/manifest.mjs` owns two things only: the app entry and the **CSS cascade order**. A stylesheet that is not listed makes the build fail. JavaScript needs no list: esbuild follows the imports. `dist/` is committed except `dist/min/` (git-ignored); CI rebuilds `dist/` and fails on a diff, and the e2e job builds `dist/min` itself.

Deployment (`.github/workflows/deploy.yml`) first calls the whole CI workflow (`ci.yml`, `verify` job: lint, reproducible `dist`, syntax, integrity, registry, tests, browser tests); `build` needs `verify` and `deploy` needs both, so a failing check publishes nothing. `ci.yml` itself runs on pull requests and on branches other than main/master (those are verified by the deploy workflow). `build` runs `npm run build:ci` and then `node scripts/package-site.mjs`, which writes `_site/`: content-hashed files under `static/` (immutable cache headers), a rewritten `index.html` and the minified loader. **Source maps are never published.** The `.map` files stay in `dist/min/`; `package-site.mjs` removes the `sourceMappingURL` comment from every published JS and CSS file and aborts the deploy if a `.map` file or such a reference is still found in `_site/`.

## Source ownership

| Folder | Responsibility |
| --- | --- |
| `src/core/` | bootstrap (constants, `store`, `log`, `KEYS`, `PANE`), event hub, time formatting, shared state, startup |
| `src/chart/` | chart creation, chart types, candle colours, background, fit/reset, cache, countdown, price scale, header |
| `src/data/` | candle updates, history (initial, older, sync), rollover, daily open, ticker data, market caps, WebSocket, watchdog |
| `src/watchlist/` | watchlist core, sections, drag & drop, columns, panel |
| `src/alerts/` | alert rules, storage, evaluation, firing, alert UI |
| `src/replay/` | bar replay |
| `src/multichart/` | multi-chart layout, pane bridge, pane mode |
| `src/ui/` | context menu, toolbar, confirm dialog, mobile navigation |
| `src/indicators/core/` | `kit.js` (registry `INDREG`, helpers `INDKIT`, module contract), `engine.js` (legend, series lifecycle, settings logic; exports `IND`, published as `features.indicators`), engine view fragments, `alert-signals.js` |
| `src/indicators/shared/` | calculation cores reused by several indicators (`ma-base`, `rsi-core`) |
| `src/indicators/modules/` | one file per indicator; each registers itself |
| `src/drawings/` | `core/` types, math, finance; `tools/` tool families; `runtime/` registry, store, coords, primitives, controller (+ `controller-*` fragments); `ui/` icons, panel, floating bar, settings; `index.js` entry (`initDrawings`, sets `window.DR`) |
| `src/<feature>/styles/` | CSS partials, one folder per feature (`styles/` inside each feature folder) |
| `scripts/` | build, manifest, test selector and registry tooling |

## Load order (summary; the import list in `src/application.js` is authoritative)

1. core: `error-boundary`, `bootstrap`, `events`, `http`, `dom`, `app-state`, `exchange`; then `chart/color-palette`, `time-format`, `state`
2. chart: `chart` (creates `chart`, `series`, `window.TVDR`), `chart-type`, `candle-colors`, `background`, `fit`, `cache`
3. candle data: `candle-updates`, `history`, `history-sync`, `older-history`, `candle-rollover`; then `chart/countdown`, context menus, `plus-button`, `price-scale`, `ui/toolbar`, `symbol-switch`, `chart/header`, `replay`
4. watchlist: `core`, `daily-open`, `sections`, `drag-drop`, `columns`, `panel`; `market-caps`, `ticker-data`
5. alert engine (no DOM): `alert-conditions` -> `alert-storage` -> `alert-leader` -> `alert-state` -> `alert-log` -> `alert-normalize` -> `alert-indicator` -> `alert-actions` -> `alert-eval`
6. `data/websocket`, `data/watchdog`
7. alert UI: `confirm-dialog`, `alert-common`, `alert-sound`, `alert-notify`, `alert-dialog`, `alert-chart-lines`, panel, toolbar, rows, drag
8. multi-chart: `pane-bridge`, `pane-mode`, `ui/mobile-nav`, `multichart`
9. indicators: `kit` -> `shared/*` -> `modules/*` -> `engine-settings-panel`, `engine-oscillator-drag`, `engine-menu`, `alert-signals` -> `engine` (must stay last of the group)
10. drawings: `drawings/index.js` (the registry defines exactly two toolbar tabs: **Lines** and **Tools**; the `controller-*` and `panel-*` files extend their class prototype and are pulled in by the class file)
11. `core/startup.js`: always last (see above)

**`dist/style.css`:** `bundles.styles.files` in `scripts/manifest.mjs` defines the cascade. The readable build concatenates these files in order; the minified build imports them in the same order.

## Enforced contracts

| Contract | Where it lives | Enforced by |
| --- | --- | --- |
| JavaScript inclusion and startup order | imports from `src/application.js` | `load-order.test.mjs` checks startup placement in the static module graph |
| CSS manifest completeness | `scripts/build.mjs`, `scripts/manifest.mjs` | `manifest-completeness.test.mjs` checks CSS coverage and JS reachability |
| `dist/` equals a fresh build | `dist/` | `build-reproducible.test.mjs`, CI |
| Exchange details (REST paths, stream names, frame envelope) | `src/core/exchange.js` (`EXCHANGE`) | `module-boundaries.test.mjs` |
| Crossing the iframe boundary (`parent`, `contentWindow`) | `src/multichart/pane-bridge.js` (`PaneBridge`) | `module-boundaries.test.mjs` |
| Cross-feature notifications (price, kline, stream open, streams changed, stream request) | `src/core/events.js` (`appEvents`, `APP_EVENTS`): the stream layer publishes, the alert engine subscribes | `module-boundaries.test.mjs` (the WebSocket layer never names the alert engine) |
| localStorage keys | `KEYS` in `src/core/bootstrap.js` | `storage-keys.test.mjs` |
| Boot, live tick, alert firing, multi-chart pane wiring | built `dist/min/` served over http with Binance mocked | `tests/e2e/smoke.e2e.cjs` (`npm run test:e2e`; needs `npm run build:ci`, Playwright and Chrome). **Not currently valid**: it reads bare globals the bundle no longer publishes, see [TECHNICAL_DEBT.md](TECHNICAL_DEBT.md) |

Known gaps in these contracts: `index.html` reads `chartSelectedSymbol` and `chartSelectedTimeframe` as literals because it runs before the bundle; the drawings layer reaches the alert engine through the `window.*` facades in `drawings/host.js`; kline payloads are still read in their raw Binance shape by their consumers.

## Persistence

All storage goes through `store`, a safe `localStorage` wrapper that never throws. Key names live in `KEYS` (`core/bootstrap.js`). Stored values are user data: never rename a key or change a stored shape without migration code.

| Area | Keys |
| --- | --- |
| Selection and layout | `chartSelectedSymbol` (`.p<N>` suffix per pane), `chartSelectedTimeframe`, `mcLayout` |
| Chart appearance | `chartType`, `lineCfg`, `cc`, `cco`, `cs`, `stTab`, `bg`, `hdr`, `tview-price-scale-mode`, `tz` |
| Watchlist | `favs`, `flags`, `ord`, `secs`, `secOf` (+ scoped `secs_*`, `secOf_*`), `cw2`, `sw2`, `sh`, `sf`, `watchlistHidden`, `dopen` |
| Misc UI | `mobileTools`, `rpSpeed` |
| Indicators | `inds`, `indsV`, `isTab`, `lgc`, `rsiPaneHeight`, `indDef:<type>` |
| Alerts | `alerts`, `alertLog`, `alertSchema`, `alertsBackup`, `alertsRejected`, `alertLeader`, `alertRolling`, `alertGroupBySymbol`, `alertPanelPos` |
| Drawings | `dr:v1:<SYMBOL>` |

Keys marked "(sync)" in `KEYS` (`chartSelectedTimeframe`, `chartType`, `tz`, `inds`, `alertLeader` and the drawing keys) are watched through the `storage` event for cross-chart and cross-tab sync.

## Security

- A CSP `<meta>` in `index.html` allows scripts from `'self'`, two inline scripts by sha256 and the three CDN fallbacks; `connect-src` is limited to `fapi.binance.com` and `fstream.binance.com`; `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`. `style-src` still needs `'unsafe-inline'` (see [TECHNICAL_DEBT.md](TECHNICAL_DEBT.md)).
- Editing an inline `<script>` in `index.html` changes its hash: update the CSP.
- Symbols from the exchange are validated on ingest and escaped before use in markup. All stored and imported data (alerts, drawings) is treated as untrusted and validated.
- No secrets exist in the frontend; there is no backend.

## Multi-chart (up to 4 charts)

Chart 1 is the page's own chart. Charts 2-4 are **the same app inside iframes** (`index.html?pane=N`, `PANE` in `core/bootstrap.js`), so each keeps its own chart, indicators, drawings, replay and WebSocket without shared global state. The main page (`multichart/multichart.js`, global `MC`) drives them; `ui/pane-mode.js` is the pane side, `ui/pane-bridge.js` the only code that crosses the iframe boundary. It works over http(s) only and on windows wider than 820 px; otherwise the app stays in single-chart mode. Pane mode is inert on the main page, and only the main page (alert leader) evaluates alerts.

| Shared | How |
| --- | --- |
| Timeframe | the main page writes `chartSelectedTimeframe`; panes follow through the `storage` event |
| Indicators | each chart saves `inds` and rebuilds from it on a `storage` event (`IND.reload()`) |
| Chart type | `chartType` key + `storage` event |
| Coin table | panes read the main page's `map` through `MC.getMap()` (no second 24h download, no daily-open requests) |
| Drawings of the same coin | `storage` event on `dr:v1:<symbol>` reloads the other chart's store |

- **Active chart:** clicking a chart activates it (`MC.activate`). The watchlist (`select()` -> `MC.routeSelect`) sets the coin of the active chart; Replay in the top bar acts on it.
- **Left drawing toolbar:** only one exists (the main page's). A second `DrawingUI` built with `Proxy` objects forwards every call to the active chart's `DR.ctl` / `DR.store`. Each chart keeps its own floating bar and settings window inside its own cell; charts notify the toolbar through `MC.barChanged`.
- **Data use:** only the active chart keeps the 100 ms `aggTrade` stream (`window.mcInactive`); the others follow the 250 ms `kline` stream.
- Each pane remembers its coin under `chartSelectedSymbol.p<N>`; the layout is stored under `mcLayout`.
- `index.html` strips the `max-width` media rules inside an iframe so a narrow cell never gets the phone layout.

## Refactoring constraints

- Treat the import order of `src/application.js` and the `window.*` names listed under *Runtime shape* as internal public interfaces.
- Do not reorder CSS partials casually; cascade order is behaviour.
- After behaviour-affecting changes, validate chart interaction, live candle updates, watchlist, indicator calculations, drawing hit-testing and persistence in a browser.

# Technical debt and open items

Earlier review: 2026-12-03. Items marked *verified* were checked against the code in that review; the rest are carried over from the 2026-11-18 audit and are **not re-verified**.

## Source archive review — resolved findings

- The optional storage deadline now includes the script download and database open. A late callback cannot restart the app. Covered by `tests/integration/loader.test.mjs`.
- The integration checks now inspect the resolved esbuild inputs for JavaScript coverage and startup order. CSS completeness is still checked against the manifest.

## Constraints that are deliberate

- **Single module graph, `window` couplings that remain:** the whole app is one ES-module graph (entry `src/application.js`) bundled by esbuild into one IIFE. Evaluation order is the import order, so it stays a runtime contract. A few names are still shared through `window`: `TVDR`, `DR` / `DRX`, `MC` / `MCP`, `isDrawingAlertable` and the alert helpers read in `src/drawings/host.js`. The two inline scripts in `index.html` have CSP hashes that must be recomputed after an edit (`npm run check:integrity`). *Verified.*
- **Generated files:** `dist/` (except the git-ignored `dist/min/`) is committed and must match `src/`; CI rebuilds it and fails on a diff. *Verified (CI config).*
- **Minified bundles, private source maps:** `dist/min/*` is built with esbuild and external maps. `scripts/package-site.mjs` strips the `sourceMappingURL` comments and fails the deploy if a `.map` file or reference would be published, so maps are only available locally. Stack coordinates in diagnostics can be mapped offline ([PERF-BASELINE.md](PERF-BASELINE.md)). *Verified.*
- **CSS cascade:** partial order is behaviour; large restructuring needs visual validation.
- **Split classes:** `controller-*.js` and `panel-*.js` extend their class through `X.prototype.name = function …`.

## Known limitations

- **CSP:** `style-src` needs `'unsafe-inline'` because many inline `style="…"` attributes are built from JS templates. Scripts are locked down (no `unsafe-inline`, no `unsafe-eval`).
- **Inline-script hashes and SRI:** checked by `scripts/check-integrity.mjs` (CI step *Integrity*) and `tests/integration/integrity.test.mjs`. Re-run after editing an inline script or the vendored library ([VENDOR_LIBRARY.md](VENDOR_LIBRARY.md)). *Verified that the checks exist; not run in this review.*
- **CDN fallbacks** are untested against the real CDNs; a copy whose bytes differ is rejected by SRI and the local file stays primary.
- **Alerts** need an open tab, are evaluated on the main page only, and may notify twice if two tabs are open without Web Locks (see [ALERTS.md](ALERTS.md)).
- **No performance baseline for runtime:** bottlenecks and gains are unmeasured ([PERFORMANCE.md](PERFORMANCE.md)). Multi-chart runs up to four full app instances.
- **External services:** Binance availability, rate limits and CORS are outside the app's control (watchdog and back-off handle drops). No visible "stale data" indicator exists when the WebSocket is down.
- **Lightweight Charts 5.3.0:** a later release has not been checked ([VENDOR_LIBRARY.md](VENDOR_LIBRARY.md)).

## Open items (ranked)

| Priority | Item |
| --- | --- |
| High | **Browser smoke test is not valid against the current bundle.** `tests/e2e/smoke.e2e.cjs` evaluates bare globals (`map`, `sym`, `data`, `activeAlerts`, `addAlert`, `IND`, `setBars`, `MC`, …) and `window.IND`; the IIFE in `dist/min/app.js` does not publish them (only `TVDR`, `DR`, `DRX`, `MC`, `MCP` and the alert helper functions on `window`), so the page checks throw or time out. CI runs it, so either it fails or its result is not trustworthy. Fix: a small, explicit test hook (or DOM-driven steps), then re-run the whole suite. The script now stops early with a clear message when `dist/min/app.js` is missing. *Found by reading the code; the test was not run.* |
| High | **Alert database recovery needs a decision.** When `tv.alert.checkpoint` survives but IndexedDB `tv-browser-alerts` is empty, `openLocalAlertDB()` rejects with `database-missing`; the app now starts on the localStorage fallback with a notice instead of stopping, and nothing is changed or recovered. Options: (a) confirmed rebuild from the localStorage journal, (b) message only, (c) silent rebuild. (a) is proposed; alerts that are not in the journal would be lost, so it needs approval. |
| Medium | A failed alert checkpoint is logged and not retried by a timer; the journal is flushed on the next write or storage event. |
| Medium | Migrate the remaining legacy JavaScript manifest assertions and reconcile generated registry descriptions with the checks they actually perform. |
| Medium | Convert important source-text tests into behaviour tests (`node:vm` with stubs). |
| Medium | Show a "delayed / offline" badge when data is stale (the watchdog already tracks it). |
| Low | Validate Binance payload shapes (`lastPrice`, kline arrays) in `ingest()` and `history.js`. |
| Low | Versioned localStorage schema and migration helper beyond alerts. |
| Low | Split the largest files when next touched: `indicators/core/engine.js`, `alerts/alert-dialog.js`. |
| Low | Record profiling baselines before any optimisation. |
| Low | Add a `LICENSE` file and a changelog. |
| Optional | Settings and drawings export/import, extra indicators (Bollinger, MACD, ATR), in-app shortcut help. |

## Done since the 2026-11-18 audit

Security and automation findings (CSP, SRI, CI, symbol validation, logging, reduced motion); ESLint (`config/eslint.config.mjs`, `npm run lint`, CI step); a minified build with private maps; a Playwright job in CI (see the High item above about its validity). *Verified that these files and steps exist.*

### Review of 2026-12-03 (code changes, not yet run through the test suite)

- `alerts/alert-eval.js`: a closed 1-minute candle that straddled the reference price of a legacy percentage alert (no `moveInterval`) made `checkCrossingCandle` read `hit[1]` of `undefined`. The exception also stopped `checkSymbolIndicatorAlerts` for that candle. The OHLC crossing proof now applies only to the *Crossing* condition.
- `core/bootstrap.js`: `store.get('alerts')` ran outside `try`; failures and corrupt JSON are now logged through `log.warn('storage-read')` and `log.warn` itself can no longer throw.
- `core/startup.js`: the date dialog showed the raw JSON text of the `tz` key (with quotes), the unresolved value `auto` and a hard-coded default. It now shows the live zone from `currentTimeZone()` and updates on `tzchange`.
- `replay/replay.js`: `throw 0` replaced by an `Error` that is logged; duplicate `mode === 'pick'` test removed. `chart/fit.js`: unused `fit()` removed, failures of the history top-up are logged.
- `assets/js/pane-bootstrap.js`: the unused global `PN` is gone (the code runs in an IIFE).
- `scripts/package-site.mjs`: map guard added, preload code for the old `indicators` / `drawings` bundles removed.
- Dead code removed: `requirePendingRoom` stub and its callers, an always-true `_pct` check, unused imports in `drawings/runtime/controller.js` (4) and `drawings/ui/panel.js` (5), the duplicate `chartAlts` initialisation in `chart/chart.js`, and extra arguments to `describeError`.

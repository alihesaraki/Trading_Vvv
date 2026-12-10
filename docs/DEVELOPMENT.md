# Development guide

## Where to look for common changes

| I want to change… | Look in |
| --- | --- |
| Alert icons on chart lines, alert manager panel | `src/alerts/alert-*.js`, `src/alerts/styles/alerts.css` |
| Create / edit alert dialog | `src/alerts/alert-dialog.js` |
| Alert rules, triggers, storage, firing | `src/alerts/alert-*.js` |
| Indicator alert conditions | `src/indicators/core/alert-signals.js` and the `alerts` array of each `indicators/modules/*.js` |
| Drawing toolbar, floating bar (with its bell), drawing settings | `src/drawings/ui/*.js` |
| A drawing tool's behaviour | `src/drawings/tools/*.js`, `runtime/registry.js` |
| Watchlist | `src/watchlist/*.js` |
| Live data (REST / WebSocket) | `src/data/*.js` (exchange details in `exchange.js`) |
| Colours, spacing, tokens | `src/core/styles/tokens.css` and the matching partial |

## Commands

Use the Node version in `.nvmrc` and run `npm ci` before building. In a ZIP without Git metadata, select tests with `npm run test:changed -- --files <changed-path>`.

```bash
npm run build           # regenerate dist/ from src/
npm run check:syntax    # node --check on dist/app.js and selected build/test scripts
npm run test:changed    # ONLY the tests affected by uncommitted changes (default after an edit)
npm test                # full unit + integration suite (see TESTING.md for when)
npm run test:e2e        # Playwright smoke test, Binance mocked
```

After editing `src/`: build, check syntax, run the selected tests. Run the e2e smoke test when UI behaviour changed. Tests cannot replace a manual browser check for gestures, live updates, drag & drop, indicator rendering and hit-testing.

## Recipes

- **Add a source file:** create it in the right folder under `src/<feature>/`, import it from its consumer (or `src/application.js` for startup side effects), add it to a module's `sources` in `tests/test-registry.json`, then build and test.
- **Add an indicator:** `src/indicators/modules/<name>.js` following the contract in `core/kit.js`; import the module before engine initialisation in `src/application.js`. An optional `alerts` array adds indicator alert conditions.
- **Add a drawing tool:** define it under `src/drawings/tools/`, import/register it in `src/drawings/runtime/registry.js` (Lines or Tools tab), and add its toolbar icon. For alert support inspect `src/alerts/alert-conditions.js`.
- **Add styles:** put rules in the matching partial. A new partial goes into the manifest `styles` list at its cascade position.
- **Add a stored setting:** add its key to `KEYS` in `core/bootstrap.js`. Changing the shape of an existing stored value needs migration code.
- **Add a test:** see [TESTING.md](TESTING.md), section "Adding tests".

## Rules for changes

1. Edit `src/`, rebuild, commit `src/` and `dist/` together.
2. Keep the production browser output a classic script; write source as ES modules bundled by esbuild.
3. Do not rename or reorder globals or files casually. Grep `src/`, `tests/`, `index.html` and `docs/` first: many tests assert on source text, and DOM ids are used by JS, CSS and tests.
4. New stylesheets need a manifest entry; new JS needs a reachable import. New stored shapes need a migration.
5. CSS order is behaviour: `responsive` and `mobile` stay late.
6. Treat all external data as untrusted. No secrets in the frontend. No empty `catch` blocks: use `log.warn(scope, err)` (`localStorage.setItem('debug','1')` shows the output).
7. If you edit an inline `<script>` in `index.html`, update its sha256 in the CSP meta tag. A new external host needs a `connect-src` entry. CDN fallbacks must match `LIB_INTEGRITY`.
8. Keep accessibility: semantic controls, keyboard operation, visible focus, `prefers-reduced-motion`.
9. Update tests and docs together with behaviour changes, and list known limits in your report.
10. The alert dialog, indicator alert pane, drawing alert tab and chart settings deliberately have no explanatory filler text. Keep labels, errors and empty states; do not add instructional paragraphs.

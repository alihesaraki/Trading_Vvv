# Trading Chart

A browser-based candlestick chart for Binance USDT-M Futures. It displays live and historical candles, a watchlist, seven indicators, drawing tools, price/drawing/indicator alerts, bar replay and up to four chart panes. It is an analysis tool, not an order-entry system. Alerts need an open tab; there is no server-side alert worker.

## Run the source archive

From the extracted directory containing `package.json`, use Node.js 22 or newer (`.nvmrc` selects 22 by default, but switching back from a newer version is not required), then:

```sh
npm ci
npm run build
node scripts/serve.mjs
```

Open the localhost URL printed by the server (normally port 8080). Stop it with Ctrl+C. The release archive includes `dist/min/`. Double-click `Start.bat` on Windows or `Start.command` on macOS (Linux: `./Start.command`). Node.js 22+ is required. The launcher installs development dependencies with npm ci when missing and rebuilds dist/min on every launch. `config/supabase-public.env` contains the original project's public URL/key pair for first launch. Override both variables via the environment or an untracked `.env` to use another project. Never commit secret keys. The first installation needs npm and access to the package registry or a populated npm cache. For a private, sign-in-protected site deploy on a Node server behind HTTPS (see [authentication setup](docs/SUPABASE_AUTH_SETUP.md)). For a public static site without sign-in use GitHub Pages (`npm run build:pages`; see [GitHub Pages deployment](docs/GITHUB_PAGES.md)).

## What runs where

- **Build time:** esbuild follows ES-module imports from `src/application.js`, including indicators and drawings. `scripts/manifest.mjs` specifies the entry point and CSS cascade order, not a list of JavaScript fragments. `npm run build` writes readable `dist/app.js` and `dist/style.css` plus their minified counterparts and external maps under `dist/min/`. `build:min` produces only the latter set.
- **In the browser:** `index.html` links the minified stylesheet. `assets/js/loader.js` attempts to initialise local alert storage, loads Lightweight Charts 5.3.0 (vendored first, SRI-checked CDN fallbacks), then loads `dist/min/app.js`. There are no separate indicator or drawing scripts to serve.
- **Market data:** Binance REST supplies history and tickers, WebSocket supplies live updates, and CoinGecko supplies market-cap data. Viewing live prices requires network access even when serving the app locally.
- **Persistence:** settings and drawing data use browser storage. Alert persistence includes an IndexedDB layer with a localStorage fallback; it is not a hosted account or cloud backup.

## Development and verification

Edit feature code under `src/`, not generated bundles. Run `npm run lint`, `npm run build`, `npm run check:syntax` and `npm test` for static checks and Node tests. `npm run check:integrity` verifies CSP/SRI values; `npm run test:registry` checks the generated test index. Browser checks are separate and require Playwright and Chromium. See the [testing guide](docs/TESTING.md) for targeted commands and [known limits](docs/TECHNICAL_DEBT.md) before interpreting results.

## Documentation

Start with the [documentation map](docs/DOCS_HUB.md). For implementation work see [architecture](docs/ARCHITECTURE.md) and the [development guide](docs/DEVELOPMENT.md); for user interactions see [shortcuts](docs/KEYBOARD_SHORTCUTS.md), [alerts](docs/ALERTS.md), [drawings](docs/DRAWINGS.md) and [indicators](docs/INDICATORS.md).

Charts use TradingView Lightweight Charts™ (Apache-2.0). Independent project; not affiliated with Binance or TradingView. Indicators and drawings are not trading advice.

## Private user access (Supabase)

The site can be configured as a private, invite-only chart. Follow [docs/SUPABASE_AUTH_SETUP.md](docs/SUPABASE_AUTH_SETUP.md) to set the Supabase Project URL/public key, disable public sign-ups, and create users from the Supabase Dashboard. No service-role key belongs in this static repository.

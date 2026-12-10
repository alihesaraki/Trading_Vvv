# GitHub Pages deployment

The app can be published as a static site on GitHub Pages. This is a **separate, public build**: GitHub Pages serves plain files to anyone, so it cannot run the Supabase sign-in gate that the Node server (`scripts/serve.mjs`) enforces. Use the Node deployment ([authentication setup](SUPABASE_AUTH_SETUP.md)) when the chart must stay private.

## Publish (one-time setup)

1. Create a new repository on GitHub and push this project to its `main` branch. `.gitignore` already excludes `node_modules/`, `.env` and the generated `_pages/` folder.
2. In the repository open **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**. This cannot be done from the workflow itself.
3. Push to `main` (or run **Actions → Deploy to GitHub Pages → Run workflow**). The workflow `.github/workflows/deploy-pages.yml` installs dependencies, runs `npm run build:pages`, checks the result and deploys `_pages/`.
4. The site is available at `https://<user>.github.io/<repository>/` once the workflow is green (the URL is also shown on the workflow run). A custom domain works the same way.

## Preview locally

```sh
npm ci
npm run build:pages
python3 -m http.server 8080 --directory _pages
```

Open `http://localhost:8080/`. Market data is requested by the browser directly from Binance and CoinGecko, so a network connection is required; Binance may refuse requests from some regions.

## What the static build changes

`scripts/build-pages.mjs` writes `_pages/` and never modifies the source files.

| Aspect | Node server | GitHub Pages build |
| --- | --- | --- |
| Access | Supabase password sign-in, server session | None: anyone with the URL can open it |
| `index.html` | Source file with sign-in gate | Derived copy without the gate; CSP is identical |
| Start-up | `assets/js/supabase-auth.js` | `assets/js/static-session.js` |
| Published files | Served after session validation | `index.html`, `dist/min/`, `assets/images/`, the vendored chart library and four small scripts only |
| Log out button | Shown in settings | Hidden (there is no session) |
| Browser storage | Namespaced per signed-in account | Namespaced per site path (`/<repository>/`), so several sites or copies on `<user>.github.io` do not overwrite each other's settings, drawings and alerts |

The build fails, instead of publishing something half-converted, if `index.html` no longer contains the markup it expects (`replaceExactlyOnce` in `scripts/build-pages.mjs`), or if the published page or loader references a file that is missing from the output.

Two browser-storage keys are intentionally shared and not namespaced: the cross-tab Binance request budget (`binance.market.budget.v1`) and the public logo cache (`watchlist.logo-index.v1`). Neither holds user data.

## Security notes

- Everything in the Pages artifact is public, including the minified application code and source maps. The static build contains no secret and no Supabase key; `config/`, `scripts/`, `.env` and the auth service are never copied (`tests/integration/pages-build.test.mjs` enforces this).
- A repository can be private while its Pages site is still public, unless your GitHub plan offers access-controlled Pages.
- If the repository is public, `config/supabase-public.env` is public too. It holds the original project's *publishable* Supabase URL and key, which are designed to be public, but you may prefer to remove that file from a public repository and supply your own values through `.env` for the Node deployment. Never commit a service-role key.
- Alerts only fire while a browser tab is open; the static site has no server-side worker.

## CI gate and known limits

The workflow deploys only if `npm run check:integrity` and `tests/integration/pages-build.test.mjs` pass. The full suite (`npm test`) is not a gate yet: it has three failures that predate this workflow (an unregistered unit test in `tests/test-registry.json`, a manifest ownership check, and a `window.matchMedia` use in `drawings/ui/panel.js` that the boundary test rejects). Add `npm test` to the workflow once they are fixed.

GitHub Actions versions in the workflow (`checkout@v4`, `setup-node@v4`, `configure-pages@v5`, `upload-pages-artifact@v3`, `deploy-pages@v4`) were not re-checked against the newest releases; update them if GitHub reports deprecations.

## Troubleshooting

- **404 or the README is shown**: Pages source is not set to *GitHub Actions* (step 2), or the workflow has not completed yet.
- **Workflow cannot deploy**: the first deployment must be allowed for the `github-pages` environment; check **Settings → Environments** if a protection rule blocks `main`.
- **Blank chart and "Chart unavailable"**: the browser cannot reach Binance or the chart library; check the network, VPN or regional restrictions.
- **Build says `index.html changed`**: the page markup was edited; update the patterns in `transformIndexHtml` and the test.

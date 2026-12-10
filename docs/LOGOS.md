# Watchlist logos

The app ships a same-origin logo index and content-hashed WebP sheets in `assets/images/`. Displaying them requires neither Python nor access to GitHub. An open watchlist rechecks the index every five minutes; unknown symbols keep a letter badge until a matching logo is published.

`Start.bat` and `Start.command` run `scripts/start.mjs`, which checks the upstream `alihesaraki/binance-icons` repository at startup and every six hours. When the upstream changes, the launcher uses Node.js and installs the image tools with npm under `scripts/logo-tools/` if needed. It needs network access to GitHub and, on first installation, the npm registry. Python and Cairo are not required by the launcher. Set `LOGO_AUTO_SYNC=0` to disable launcher checks. The last built upstream commit is in `scripts/logo-source.rev`.

For a static host, use `.github/workflows/sync-logos.yml` or run `python3 scripts/sync-logos.py` and deploy the resulting `assets/images/` together. Serve the JSON index with revalidation rather than immutable caching. The hashed sheets may be cached long-term. Use `--force` to rebuild after changing atlas settings without changing the upstream revision.

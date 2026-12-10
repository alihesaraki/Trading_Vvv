# Self-hosted library

`assets/vendor/lightweight-charts.standalone.production.js` is TradingView Lightweight Charts **5.3.0** (Apache-2.0; keep its license header). `assets/js/loader.js` (called by `index.html`) loads this local file first, then jsDelivr, cdnjs and unpkg. A CDN copy whose bytes differ from the local file is rejected by Subresource Integrity.

## Updating it

1. Replace the file (for example `npm pack lightweight-charts@<version>` and take `dist/lightweight-charts.standalone.production.js` from the tarball).
2. Update the version in the three CDN fallback URLs in `assets/js/loader.js`.
3. Regenerate the integrity hash and put it in `LIB_INTEGRITY` in `assets/js/loader.js`:

   ```bash
   openssl dgst -sha384 -binary assets/vendor/lightweight-charts.standalone.production.js | openssl base64 -A
   ```

   The value is `sha384-` followed by that output.
4. The loader is an external script (`assets/js/loader.js`, allowed by CSP `script-src 'self'`), so editing it does not change any CSP hash. `npm test` (`tests/integration/vendor-library.test.mjs`) checks the version in the CDN URLs, the SRI hash and that `src/` uses only the API of this major version.
5. Run `npm test` and `npm run test:e2e:smoke`, then look at the chart in a browser. A major update (4 -> 5) renamed API: `chart.addSeries(LightweightCharts.XSeries, options)` replaced `chart.addXSeries(options)`, and candle markers are the `LightweightCharts.createSeriesMarkers(series, markers)` plugin instead of `series.setMarkers`.

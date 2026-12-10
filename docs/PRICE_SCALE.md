# Price scale and chart view

## Linear and logarithmic modes

**Settings → Canvas → Price scale** is the only manual scale selector. REG (default) applies the library's native `PriceScaleMode.Normal`; LOG applies `PriceScaleMode.Logarithmic`.

- The library owns price-to-screen conversion. Drawing code keeps using `series.priceToCoordinate()` / `coordinateToPrice()`, so saved `{time, price}` anchors are never rewritten when the mode changes. Volume profile and other overlays that use those APIs follow automatically.
- The choice is stored under `tview-price-scale-mode`, independent of drawing storage and symbol/timeframe caches. Resetting Canvas settings restores REG. Switching does not deliberately reset the visible time range or force autoscaling.
- **Invalid prices:** log mode needs every loaded candle's OHLC to be finite and greater than zero. Otherwise the UI refuses the selection and shows a warning; if bad data appears after Log was restored or while history loads, the chart falls back to Linear and updates the saved preference.

## Reset Chart

The double-chevron button appears only while the newest candle is outside the visible time range. `Alt+R` and the context-menu *Reset chart* remain available even when the button is hidden. All three share `resetChartView()` (`chart/fit.js`).

- With at least 250 bars loaded it enables native price-scale autoscaling and sets the logical range to the last 250 bars with a 16-bar right margin (`RESET_VISIBLE_BARS`, `RESET_RIGHT_OFFSET`). It does not reload the chart, refetch history, recreate series or change the price-scale mode.
- With fewer than 250 bars it applies the available viewport immediately, then requests only the missing count from the Binance kline endpoint. It checks the active request token and symbol/timeframe, coalesces repeated clicks for the same chart and ignores stale responses. Older bars are prepended only when needed, and indicators are refreshed only on that slower path.
- Every newly selected coin or timeframe also opens on the latest 250 candles.

## Verification status

The chart tests cover mode selection, persistence, invalid-data fallback and viewport reset with incomplete history. Browser rendering and drawing alignment are separate from these mocked API checks.

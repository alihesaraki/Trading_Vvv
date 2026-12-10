# Indicators

Seven indicators: SMA, EMA, SMMA, RSI, DMI/ADX, HalfTrend and Volume. Each is one file in `src/indicators/modules/` that registers itself through the contract in `core/kit.js` (`INDREG`, `INDKIT`). `core/engine.js` (loaded last, owns `var IND`) manages the legend, series lifecycle, settings and warm-up; `engine-settings-panel.js`, `engine-oscillator-drag.js` and `engine-menu.js` hold the view and interaction parts. Shared calculation cores live in `shared/` (`ma-base`, `rsi-core`).

Indicator lists are saved in `inds` and rebuilt on `storage` events so multi-chart panes stay in sync (`IND.reload()`). Per-type defaults use `indDef:<type>`.

## Defaults aligned with TradingView

- **MA family:** SMA 9, EMA 9, SMMA 7. Source list includes `hlcc4`. The Smoothing group offers *SMA + Bollinger Bands* with a BB StdDev input, BB lines and a background fill. The offset shifts only the MA line (not smoothing or bands). SMMA exposes only Length and Source.
- **MA input safety:** `makeMAModule` drops bars whose `time` or OHLC fields are not finite numbers (`INDKIT.cleanBars`) before calculating, so `NaN` / `undefined` can never enter the recursive EMA / SMMA values. Anchors, offset and smoothing use the same cleaned series. `tail()` returns `null` when the newest bar is invalid, the SMA window contains an invalid value, or `calc()` dropped bars, and the engine then runs the full `calc()`.
- **Anchors (EMA / SMMA):** `INDKIT.anchorAt` accepts only `{ time, value }` with finite numbers and discards anything else so the series reseeds; `setAnchor` stores only a finite value. Both tolerate a missing `ind` (alert evaluation without an indicator instance).
- **RSI:** length 14, source close; smoothing is visible by default (`showMA` true); users with saved RSI settings keep theirs.

## Alerts

Each module declares its alert conditions in an `alerts` array; evaluation is in `core/alert-signals.js` (pure and unit-tested). Alert options (`params`) are stored, validated, de-duplicated and importable. Full behaviour: [ALERTS.md](ALERTS.md). New alert conditions go into the module's `alerts` array.

## RSI implementation

- The calculation lives in `shared/rsi-core.js`; `modules/rsi.js` adapts it to the registry and the rendering API. The live candle is updated in O(1) via `RSI_CORE.tail`.
- Sources: open, high, low, close, HL2, HLC3, OHLC4, HLCC4. The core sorts and de-duplicates timestamps, then requires at least two bars (checked after de-duplication, so duplicates cannot cause an empty result by accident), rejects invalid OHLC bars and never emits non-finite values.
- The first RSI is emitted after `length` valid consecutive changes. Initial average gain and loss are arithmetic means; later values use Wilder's RMA. If the average loss is zero (including a flat window) RSI is 100, like TradingView's `ta.rsi`; if the average gain is zero and the loss is positive, RSI is 0.
- Look: purple `#7E57C2` 1 px line; dashed grey 70 / 50 / 30 levels (70 and 30 labelled on the price scale; the 50 line and level visibility are configurable); a translucent band between 70 and 30; the area between the line and the middle level filled with a green (toward 100) and red (toward 0) gradient, drawn by a series primitive under the lines; a purple value badge at the right edge. The scale is fitted to the data while always keeping the levels visible.
- **Smoothing** (`maType`, default SMA 14): None, SMA, SMA + Bollinger Bands, EMA, SMMA (RMA), WMA, VWMA. EMA is seeded with the first RSI value, RMA with the SMA of the first `maLen` values, Bollinger bands use the biased standard deviation times `bbMult`. Maths in `RSI_CORE.smooth`.
- **Divergence** (`div`, off by default): regular bullish / bearish divergence, pivots 5 left / 5 right, previous pivot 5-60 bars back (`RSI_CORE.divergence`). Segments and `Bull` / `Bear` labels are drawn at the pivot bar like Pine's `offset = -5`. Smoothing is recomputed from cached RSI points; divergence falls back to a full pass on the live candle.
- Oscillator panes are simulated with dedicated price scales and scale margins inside one chart, not native independent panes. The pane separator is draggable and persisted (`rsiPaneHeight`).

## Verification status

Unit tests cover Wilder seeds, rising / falling / flat data, source selection, invalid values, timestamp ordering, warm-up length and repeatability (`rsi-core`), the MA calculations (`sma`, `ema`, `smma`) and the alert signals. The MA input validation, the anchor validation and the RSI de-duplication length check were changed without running tests; add cases for NaN / undefined OHLC, a corrupt anchor and duplicate-only timestamps. No TradingView-generated reference series or pixel-level browser comparison exists, so exact parity is **not** claimed.

## Open differences from TradingView (last reviewed, not re-verified)

1. RSI: Bollinger Bands background fill is not drawn (lines exist).
2. HalfTrend: no "Show Buy/Sell Labels" input; Channel Deviation is a float (TradingView: integer), which is a harmless superset.
   HalfTrend signals use the closed candle of the chart's timeframe: the Buy / Sell arrow of the candle that is still forming is not drawn and appears when it closes (the trend line itself still follows the live candle, so it can briefly show a flip that has no arrow yet). Replay judges "closed" by the real clock, so a replayed historic candle always counts as closed. Alerts are close-only as described in [ALERTS.md](ALERTS.md).
3. DMI: no per-line visibility or precision options in the Style tab. The DI/ADX logic matches the Pine script.
4. Generic Style options per plot are not offered: Precision, Labels on price scale, Values in status line.
5. Headless e2e runs with mocked klines can show `Value is null` errors thrown by Lightweight Charts when indicators are added; they also occur on the untouched baseline.

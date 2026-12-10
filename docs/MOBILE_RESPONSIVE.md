# Mobile layout (TradingView-app style)

Applies to `@media (max-width: 820px), (pointer: coarse) and (max-height: 500px)`: portrait phones, small tablets and landscape phones. Desktop is untouched. Source: `src/ui/styles/mobile.css`, `src/ui/mobile-nav.js` (loaded after `core/startup` on purpose).

- **Two pages**, Chart and Watchlist, switched by the bottom tab bar `#mnav`. Picking a coin jumps to the chart. In landscape the bar becomes a left rail.
- **Draw tab** opens the drawing tools as a bottom strip (`body.m-tools`); the chart shrinks above it.
- **Top bar:** timeframe picker, indicators (icon), replay.
- **Bottom sheets** with a dimmed backdrop: indicators menu, indicator settings, drawing settings, drawing group fly-outs.
- Safe-area insets, a fixed shell without `100dvh`, 16 px inputs (no iOS zoom), 44 px touch targets.
- The watchlist row height stays 36 px because the virtual scroller uses the JS constant `ROW`. Watchlist columns are three equal, centred columns.
- **Replay bar** is minimal on phones: icon-only buttons everywhere (the labels live in `title` / `aria-label`), "End replay" is a ✕ icon, 44 px controls, compact speed picker; the grip stays so the bar can be dragged.
- **Watchlist panel (laptop):** default width is `clamp(300px, 21vw, 70vw)` (`watchlist.css`); a dragged width (`sw2`) overrides it and the drag minimum stays 240 px. Symbol / Last / Chg% start as three equal columns (`--c1..--c3`, reset by double-clicking a divider); the equal-thirds grid also applies on phones.
- Old iPhones (iOS 12+): `inset`, `padding-inline` and `dvh` have explicit fallbacks.
- Breakpoints: 820 (layout), 600-820 (labels), 380 (compact), landscape rail, 450 px-high compaction.
- Multi-chart is disabled below 820 px; iframe panes strip the `max-width` media rules so a narrow cell never gets the phone layout.
- `mobile` and `responsive` must stay late in the CSS order.
- Laptop header (above 820 px): all timeframes sit in one row at the left of `#bar`, followed by the icon tools; the phone picker `#btnTf` stays hidden. The rules are the last block of `mobile.css`.

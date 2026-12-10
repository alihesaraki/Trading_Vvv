# Alerts

Client-only alerts modelled on TradingView. There is no server: alerts are evaluated only while the app is open in a browser tab, and only on the **main page** (multi-chart panes draw alert lines but never notify).

## Files

| Layer | File | Role |
| --- | --- | --- |
| Engine | `src/alerts/alert-conditions.js` | pure rules: kinds, conditions, message placeholders, candle-window validation |
| | `src/alerts/alert-storage.js` | validation (whitelist rebuild of every alert), schema migration, persistence |
| | `src/alerts/alert-leader.js` | picks the one tab that evaluates and notifies |
| | `src/alerts/alert-*.js` | engine: add / remove / pause / fire, indicator candle history, import / export |
| UI | `src/alerts/alert-common.js`, `alert-sound.js`, `alert-notify.js` | shared helpers, sounds, popup / toast / browser notifications |
| | `src/alerts/alert-dialog.js` | create / edit dialog |
| | `src/alerts/alert-*.js` | bell button, manager panel, chart lines, bells and hover controls |
| Indicators | `src/indicators/core/alert-signals.js` | pure indicator-condition evaluation; each module declares its conditions in `alerts` |

The WebSocket layer never names the alert engine: it publishes price and kline events on `appEvents`, and the engine subscribes (see [ARCHITECTURE.md](ARCHITECTURE.md)).

## Kinds and conditions

| Kind | Conditions |
| --- | --- |
| Price | Crossing (the direction is taken from where the price is when the alert is created), Moving up % / Moving down %. Alerts saved before conditions existed (no `condition`, fixed direction) still load and are shown as ≥ / ≤ |
| Drawing | Horizontal line, horizontal ray, trend line: Crossing / up / down. Vertical line: Time reached. Rectangle and parallel channel: Entering / Exiting / Inside / Outside |
| Indicator | Per module, declared in its `alerts` array (`id`, `label`, `params[]`, `available(settings)`, `hidden`, `test(ctx, params)`). Families: MA crosses and turns, price vs MA, MA vs smoothing, Bollinger bands; RSI levels, middle line, smoothing, divergence; DMI crosses and ADX levels; HalfTrend Buy / Sell, price vs line and channels; Volume above / below its average and spikes |

Semantics:

- Crossing, entering and exiting are **events**; inside and outside (drawing alerts) are **states**. *Only once* fires on the first tick the state holds; *Every time* fires on each fresh transition into it.
- **Moving up / down %** uses a sliding interval selected from the chart timeframes. The current live price is compared with the lowest (up) or highest (down) earlier observed price still inside the interval. The alert does not expire when the first interval ends. Every time reports a fresh qualifying move, not every tick of one move. The window survives a reload and a change of leader tab: the leader tab saves it (key `alertRolling`, at most 48 points per alert, every 5 s, on every alert change, when it loses leadership and when the page is hidden or closed) and the next leader loads it. A saved window is used only for the alert and rule it was made for (condition, interval, amount, last restart or resume); editing, resuming or restarting an alert starts a new one. If no tab was open for a while, the first price afterwards is compared with the reference that is still inside the interval; moves that happened in between are not replayed. A crash loses at most the last 5 s. The saved copy is best effort: it is dropped first when storage is full and never blocks an alert.
- Previously saved percentage alerts retain their original reference-price behavior. Save an existing percentage alert in the editor to switch it to a rolling interval.
- **Removed price conditions.** Crossing up, Crossing down, Greater than, Less than, the two-price channel conditions (Entering / Exiting / Inside / Outside) and Moving up / down (amount) no longer exist for price alerts. Alerts saved with them are not loaded and are not deleted; see [Storage](#storage). The same ids remain valid for *drawing* alerts.
- A **drawing alert** reads the drawing from `dr:v1:<SYMBOL>` on every tick (cached for 1 s), so moving or extending the drawing moves the alert. A trend line or channel only exists between its anchors unless extended. Deleting a drawing stops its alerts immediately (`tv-drawings-saved` and `storage` events); missing or unreadable drawing storage means "unknown", never "deleted". Relations are symbol-qualified.
- An **indicator alert** is independent of the chart. It stores its own symbol, timeframe and indicator settings, keeps its own candle history per (symbol, timeframe) (loaded once from REST, 300 to 1500 candles, then fed by that pair's kline stream), and shares one calculation among alerts with identical settings. Changing or removing the chart's indicator, symbol or timeframe does not affect it. After a reconnect the stored candles are discarded and reloaded; failed loads are retried no sooner than every 15 s. Visual-only indicator settings (offset, hidden plots) never change an alert. **HalfTrend alerts are close-only**: the module declares `closeOnly`, so Buy, Sell and direction-change alerts are evaluated only on the closing kline of the alert's own timeframe, never on the forming candle. The dialog shows *Only on candle close* ticked and locked, and the engine applies the rule to HalfTrend alerts saved or imported without the flag. Catch-up after a reconnect already looks only at closed candles. Old condition ids stay as `hidden` conditions so saved alerts keep working.

## Triggers and lifecycle

- Triggers: **Only once** and **Every time**. Saved `bar` / `minute` alerts load as *Every time*; `expiresAt` is dropped; new alerts with another trigger are refused.
- Lifecycle (exclusive): active ⇄ paused; active or paused → stopped (`fired` = time, `endReason` = `triggered`, `expired` or `drawing_removed`). Stopped alerts never evaluate; only Restart re-arms them (fresh reference and window; `triggerCount` is never reset).
- One notifier: the Web Locks leader tab evaluates and notifies (localStorage lease fallback). Every trigger is claimed against the stored state (`triggerCount`) before it is announced, and accepted triggers are merged into the *stored* list.
- The log (`alertLog`, newest first) is independent of stopped alerts. Log lines carry an `eventKey` so a trigger is logged once.

## Messages and notifications

Message placeholders: `{{ticker}} {{exchange}} {{condition}} {{close}} {{price}} {{interval}} {{time}} {{timenow}} {{name}}`. Unknown placeholders stay as written, with one exception: `{{price2}}` (the second level of the removed channel conditions) is no longer offered, but messages saved with it render it as empty text instead of showing the raw token. Messages are limited to 240 characters, titles to 80.

Channels (chosen per alert): **popup** and **toast** (left of the chart; disappear after 10 seconds), **sound** (chime, double beep, bell, alarm, pulse; Web Audio, no files) and **browser notification** (permission is requested only when the option is ticked). Email, SMS and webhooks need a server and are not provided.

## Management

- Alerts and Log tabs; create, edit (same dialog), duplicate, pause / resume, delete, Stop all / Restart all, Remove all, restart a stopped alert from the log, search, status filter with counts, group by symbol, sort, multi-select with bulk delete, undo for deletions, double-click a price condition to edit its target inline, export / import JSON (invalid entries are skipped; imported alerts get new ids and start fresh; import size limit 1,000,000 characters).
- *Clear logs* is a direct toolbar action on the Log tab; it is disabled when the log is empty and asks for confirmation. The Create alert button is hidden on the Log tab.
- No fixed count limit for active alerts. History limits remain: 1000 stopped alerts, 300 log entries and 100 quarantined records. The manager renders pages of up to 50 rows.
- Open the dialog with the bell button or `Alt+A`. Right-click on the chart → *Add alert at ‹price›* creates a quick price alert (condition *crossing*, trigger *Only once*, the chart's timeframe). The symbol is fixed when the menu opens: if the chart switches coin before the item is clicked, nothing is created and a toast says so.
- **Chart "+" button** (`src/chart/plus-button.js`): with the mouse over the main chart, a round "+" follows the cursor height at the right edge of the plot. Clicking it offers *Add horizontal line at ‹price›* (drawn through `DR.ctl.placeSinglePointAtPrice`) and *Add alert at ‹price›* (`quickPriceAlertAt`). It is hidden on touch devices, in multi-chart panes, over indicator panes, and while a drawing tool or drag is active.
- The dialog takes keyboard focus when it opens, so `Escape` closes it.
- **Manager panel position:** wider than 820 px it opens centred over the chart area (`#main`), not over the watchlist. A position the person dragged is saved in `alertPanelPos` and wins; the default centred position is not saved, so it is recomputed on every open. Narrow screens keep the CSS bottom sheet. Code: `src/alerts/alert-panel-drag.js`.
- Validation and toast messages are kept short (one sentence, no instructions that the control already implies).
- To apply an indicator condition to every coin, add the indicator to the chart, open Create alert → Indicator, and choose **Apply alert to → Watchlist**. Select a condition (for example, *HalfTrend Buy*), interval and trigger, then create. This takes a snapshot of the full watchlist, ignoring search, flags and collapsed sections. Each symbol is evaluated independently; existing matching pending alerts are skipped. Rerun to cover coins added later.
- For a rolling percentage rule, choose **Price → Moving up % / Moving down % → Watchlist**. For example, use **Moving down %, 10, 15m, Every time** to report fresh 10% drops. Both indicator and percentage watchlist rules appear as one row per rule under Alerts (labelled *Entire watchlist*), with group pause/resume and delete. The Inbox keeps separate events with the actual symbol, hit price and time. Older records without a watchlist ID remain individual alerts.
- Indicator settings and drawing settings both have an **Alerts** tab. The indicator tab lists alerts matching the current instance and its settings, with per-condition "Create alert" buttons; the drawing tab lists the alerts attached to the current drawing.

## Alert icons on the chart (`src/alerts/alert-*.js`, `src/alerts/styles/`)

- **Bell badge** (`.al-chart-bell`): every price-alert line and every drawing with an active alert gets a small bell at the **left end** of the line (price lines and horizontal lines: chart edge; other drawings: just left of their left-most point). A frame loop (`paintAlertBadges`) keeps badges on the line and runs only while something is shown.
- The **price-alert bell** is display-only (`pointer-events: none`). The **drawing bell** is a button (`.is-actionable`): clicking it removes the alerts of that drawing.
- `window.toggleDrawingAlert(drawing)`: if an alert exists it is deleted; otherwise the default one is created (first condition the drawing supports, trigger *Only once*). `window.hasDrawingAlert(drawing)` reports the state. The drawing's floating-bar bell calls the toggle and shows `is-active` / `aria-pressed`. The full dialog stays available from the right-click menu (*Add alert on this drawing…*) and the drawing settings → Alerts tab.
- **Hovering a price-alert line** shows one delete icon, centred on the line. Clicking it deletes the alert. Price-alert lines can be **dragged** vertically (cursor `ns-resize`); the move is saved on release through `updateAlertPrice`, and a rejected price leaves the alert unchanged. Price lines show no numeric label on the price axis.
- Globals shared across bundles: `openAlertForDrawing`, `canAlertOnDrawing`, `toggleDrawingAlert`, `hasDrawingAlert`, `getDrawingAlertSummaries`, `openAlertById`, `openAlertManager`, `quickPriceAlertAt`. The `alerts-ui-updated` event signals UI refreshes.

## Storage

Alert definitions belong to the site origin in the current browser profile, not to an online account. On browsers with IndexedDB and Web Locks, `assets/js/alert-database.js` migrates the legacy `alerts` list into `tv-browser-alerts` before starting the app. Close old-version tabs before upgrading. Each edit journals changed records locally before acknowledgement. A locked checkpoint applies the journal in an IndexedDB transaction before removing it. BroadcastChannel and storage events refresh other tabs. If the checkpoint marker (`tv.alert.checkpoint`) is still in localStorage but the IndexedDB database is empty (the browser cleared it on its own), the opener rejects with the code `database-missing`; it changes nothing, because the journal only holds recent differences and rebuilding from it would drop alerts without the person knowing. An automatic or confirmed recovery is an open decision, see [TECHNICAL_DEBT.md](TECHNICAL_DEBT.md).

**Start-up does not depend on IndexedDB.** `assets/js/loader.js` waits at most 6 s for the opener; if it fails, is unsupported or hangs, the app starts anyway on the legacy localStorage path and shows a notice. Alerts created in that session are kept in the legacy `alerts` list; at the next normal start the opener adds the records whose ids the database does not have and removes the list (a deleted alert cannot return this way, because migration emptied that list). Alerts that exist only in the database are not visible during a fallback session, and deleting one in that session does not delete it from the database. After `database-missing` the database stays empty, so that session's alerts remain in localStorage until the recovery decision is made. Logs, preferences and the short-lived journal use localStorage. Browsers without these APIs can still use legacy storage unless the profile already migrated. Quota, private browsing, clearing site data and device resources still apply. Export a backup before clearing site data; another device or profile does not receive your alerts.

Schema 2 (`alertSchema`). Keys: `alerts`, `alertLog`, `alertSchema`, `alertsBackup`, `alertsRejected`, `alertLeader`, `alertGroupBySymbol`, `alertPanelPos`. Migration from schema 1 copies the old list to `alertsBackup`, writes, verifies and rolls back on a mismatch. Invalid stored alerts go to `alertsRejected` and the person is told. This includes alerts saved with a removed price condition (error `unsupported condition`): the original record is kept unchanged (`{ at, error, item }`, newest first, at most 100 entries), the alert is not loaded or evaluated, and nothing in the app restores it yet. Recreate it with a supported condition, or recover the record from that storage key. A failed write trims history stepwise, otherwise refuses the change, rolls memory back and shows an error. `alerts` and `alertLog` sync across tabs through the `storage` event.

## Known limitations

- A tab must stay open; browsers may freeze a tab hidden for a long time. Only the leader tab notifies, and a hidden leader tab still notifies. If a browser does not support Web Locks, the localStorage lease fallback applies.
- Exact missed ticks cannot be reconstructed. Price alerts also use closed one-minute candles; see [catch-up semantics](PRICE-ALERT-CATCHUP.md). Indicator alerts catch up the last five closed candles.
- `3d` candle boundaries are computed from the Unix epoch; Binance's 3d alignment was not verified.
- Undoing a drawing deletion does not revive an alert already stopped (use Restart).
- Other drawing tools (Fibonacci, shapes, patterns) cannot carry alerts.
- Notifications need the browser permission.
- Quarantined alerts (`alertsRejected`) have no in-app viewer or restore action, and only the newest 100 records are kept; older ones are dropped.

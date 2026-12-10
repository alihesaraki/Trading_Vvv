# Keyboard shortcuts

Shortcuts implemented in the current source. "TradingView-compatible" means the key combination is documented in TradingView's Advanced Charts shortcut reference (<https://www.tradingview.com/charting-library-docs/latest/configuration/Shortcuts/>, last compared 2026-10-18); it does not imply every TradingView feature behind it exists here. Tool hotkeys are declared in each tool's `hotkey` field in `src/drawings/tools/`.

`Alt` is `Option` on macOS; `Ctrl` is `Cmd` for the drawing controller's primary-modifier shortcuts. Global shortcuts are ignored when the event target is an input, textarea, select or content-editable element.

## Drawing tools

| Shortcut | Action | Notes |
| --- | --- | --- |
| `Alt+T` | Trend Line | |
| `Alt+H` | Horizontal Line | placed immediately at the pointer when it is over the plot, otherwise activates click-to-place |
| `Alt+J` | Horizontal Ray | same placement behaviour; Tview-specific key |
| `Alt+V` | Vertical Line | same placement behaviour |
| `Alt+F` | Fibonacci Retracement | |
| `Alt+Shift+R` | Rectangle | moved from `Alt+R` to avoid the Reset Chart conflict |
| `Alt+X` | Text Annotation | Tview-specific |
| `Alt+M` | Measure | also: hold `Shift` and click/drag on the chart for a temporary measurement |
| `Ctrl+Alt+Shift+L` | Long Position | |
| `Ctrl+Alt+Shift+S` | Short Position | replaces the conflicting `Alt+S` |
| `Ctrl+Alt+Shift+P` | Fixed Range Volume Profile | replaces the conflicting `Alt+P` |

## Drawing editing

| Shortcut | Action | Context |
| --- | --- | --- |
| `Ctrl+Z` | Undo | drawing controller active |
| `Ctrl+Shift+Z`, `Ctrl+Y` | Redo | drawing controller active |
| `Ctrl+C` / `Ctrl+V` | Copy / paste drawings | browser copy is prevented only when drawings are selected |
| `Ctrl+D` | Duplicate selection | Tview-specific |
| `Ctrl+A` | Select all drawings | only without an active tool |
| `Delete` | Delete selection | not while a draft is active |
| `Backspace` | Delete selection, or remove the last draft point | context-sensitive |
| `Enter` | Finish the current drawing | active draft |
| `Escape` | Clear quick measure, cancel or finish a draft, exit the tool, or clear the selection | in that priority order |
| Arrow keys | Nudge selected, unlocked drawings: left/right one bar, up/down a few pixels of price | no modifiers, no tool or draft active |

## Chart, replay, alerts and watchlist

| Shortcut | Action | Notes |
| --- | --- | --- |
| `Alt+R` | Reset chart view | see [PRICE_SCALE.md](PRICE_SCALE.md) |
| `Alt+A` | Open the Create Alert dialog | matches the physical A key too, so it works on macOS where Option+A types "å" |
| `Shift+→` | Bar Replay: forward one bar | while Replay is open |
| `Shift+↓` | Bar Replay: play / pause | while Replay is open |
| `Shift+←` | Bar Replay: step back | Tview-specific |
| `Space` | Select the next watchlist symbol | outside text entry |
| `↓` / `↑` | Select the next / previous watchlist symbol | outside text entry and form controls; currently global rather than tied to watchlist focus |

## Not implemented

These TradingView shortcuts have no matching feature here: `Ctrl+K` (quick search), `/` (indicator search), `Ctrl+S` (save layout; browser Save Page is intentionally not intercepted), `Alt+G` (go to date), `Alt+I` (invert scale), `Alt+C` (cross line), `Ctrl+Alt+H` (hide drawings), chart arrow-key navigation, `Ctrl+arrow` zoom/pan and snapshots.

## Notes

The app only prevents a default action for shortcuts it actually handles. Keyboard and pointer behaviour needs manual browser verification; build and unit tests do not prove it.

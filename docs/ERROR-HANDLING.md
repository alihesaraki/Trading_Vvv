# Browser error handling

`src/core/error-definitions.js` owns stable codes and public English messages (the app UI language). `error-handler.js` normalizes at operation boundaries. Messages are deliberately short (for example "Exchange unreachable.", "Rate limited. Wait a moment.", "Action failed."); the Response column below is guidance for developers, not UI text. `error-monitor.js` retains the last 128 immutable records in memory per page/frame. No cookies, persistent log, outbound collector, or new request headers. A trace relates failed attempts in one GET; it is not an exchange-side trace. Import `errorHistory()` from the monitor when implementing a support view. Subscribe to `window` event `chart:critical-error` for a sanitized critical incident, not a price alert. The default monitor also reports critical incidents to the console.

| Code | Cause | Response |
|---|---|---|
| VALID_INPUT | HTTP client rejection | Check request parameters; don't retry unchanged. |
| BIZ_DENIED | Exchange rejects a symbol (-1121) | Refresh available symbols. |
| AUTH_ACCESS | HTTP 401/403 | Check access permissions; no automatic retry. |
| NET_OFFLINE | Fetch failed | Check connection; retry GET within budget. |
| NET_TIMEOUT | Local deadline elapsed | Check latency and retry GET. |
| NET_LIMIT | Exchange 418/429 or local cooldown | Wait for the host cooldown. |
| NET_SERVER | Upstream 5xx | Retry GET with jitter; check upstream status. |
| SYS_RESPONSE | Invalid JSON | Inspect upstream format; do not retry automatically. |
| SYS_HANDLED | Unclassified handled failure | Check scope, time and bundle coordinates. |
| SYS_UNCAUGHT | Uncaught exception/rejection | Review critical event and map frames to the matching release. |

RCA: use the reference displayed in HTTP error messages to group attempts by traceId. Inspect attempt, operation, endpoint class, status and timestamp; distinguish cooldown, timeout and invalid response before inspecting source. Stack entries contain only known bundle coordinates (may be empty); use the matching build's source map locally. No raw exception message, stack text, user identifier, URL, request/response payload, headers or free-form context is retained. AbortError is intentionally silent. Retried attempts are INFO; final severity follows the catalog. Only transient GET failures are retried, up to the caller's budget capped at five retries. No retry for user actions. No claim of remote or cross-session monitoring.

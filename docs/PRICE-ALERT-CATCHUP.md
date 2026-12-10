# Phase 2 alert delivery

The leader subscribes to 1m candles for pending price alerts independently of the chart. Live ticks remain enabled. On stream open or leader acquisition, recovery scans up to seven days of completed candles, oldest first, in pages of 499. It ignores partial minutes before creation, restart, edit or resume. OHLC cannot recover the ordering of the two extremes. Historical repeating alerts therefore emit at most one provable transition per candle and skip a minute already covered by a persisted trigger. A moving threshold is rebased after a hit. Older gaps and exact tick-by-tick reconstruction are outside this policy.

Indicator alerts may require candle close. Partial settings inherit module defaults; warm-up and computation/history errors can appear in the alert list. The tab holding the browser lock releases it on pagehide; the fallback lease must be renewed before expiry.

Inbox includes unread fired events separately from the rolling history. Mark all read acknowledges the inbox; requested sound, browser notification and popup remain subject to browser permissions. The tab title shows an aggregate unread count. Delivery cannot be guaranteed if browser storage is unavailable or cleared.

Import accepts the supported version or a legacy array within size limits. Invalid indicator options and duplicate records are skipped. A missing price is shown as waiting; absence in two substantial ticker snapshots marks an unavailable symbol without deleting its alert.

import { PANE, log } from '../core/bootstrap.js';

/* ---------- Pane bridge: the ONLY code that reaches across the iframe boundary ----------
   Multi-chart runs charts 2-4 as this same app inside iframes of the main page (see docs/ARCHITECTURE.md). The main page and a
   pane talk through two entry points only, so the rest of the app never touches `parent` or `contentWindow` directly:
     PaneBridge.host()          pane side  -> the main page's multi-chart controller (`MC`), or null when not in a pane / not ready
     PaneBridge.windowOf(frame) main side  -> the window of an iframe element, or null while it is missing / not reachable
   Both swallow cross-origin / not-yet-loaded errors, because the other window may legitimately not be ready. */
export const PaneBridge = Object.freeze({
    host() {
        if (!PANE) return null;
        try { return parent.MC || null; }
        catch (err) { log.warn('pane-bridge', err); return null; }
    },
    windowOf(frame) {
        if (!frame) return null;
        try { return frame.contentWindow || null; }
        catch (err) { log.warn('pane-bridge', err); return null; }
    },
});
window.PaneBridge = PaneBridge; /* the drawings bundle reads it through window */

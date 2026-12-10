import { showMenu } from '../ui/context-menu.js';
import { isDrawingAlertable } from '../alerts/alert-conditions.js';
import { features } from '../core/features.js';
// host: the ONLY place where the drawings bundle reads the main app through `window`.
// The drawings bundle is built separately and loads after the app, so every app service is late-bound and optional:
// each accessor looks the service up at call time and degrades to a harmless default when it is not (yet) there.
// Everything else in src/drawings/ imports from here instead of touching `window.*` (guarded by tests/integration/host-coupling.test.mjs).
const g = () => (typeof window !== "undefined" ? window : globalThis);
const fn = (name) => { const f = g()[name]; return typeof f === "function" ? f : null; };

/* Alert engine (src/alerts/*): decides which drawings can carry an alert and owns the dialogs. */
export const hostAlerts = {
  isDrawingAlertable: isDrawingAlertable,
  canAlertOnDrawing: (d) => { const f = fn("canAlertOnDrawing"); return !!f && f(d); },
  hasDrawingAlert: (d) => { const f = fn("hasDrawingAlert"); return !!f && f(d); },
  canOpenForDrawing: () => !!fn("openAlertForDrawing"),
  toggleDrawingAlert: (d) => { const f = fn("toggleDrawingAlert"); if (f) f(d); },
  openForDrawing: (d) => { const f = fn("openAlertForDrawing"); if (f) f(d); },
  openById: (id) => { const f = fn("openAlertById"); if (f) f(id); },
  openManager: () => { const f = fn("openAlertManager"); if (f) f(); },
  summariesForDrawing: (id) => { const f = fn("getDrawingAlertSummaries"); return f ? f(id) : []; },
};

/* Indicator engine (src/indicators/*), published as features.indicators; may be absent. */
export const hostIndicators = {
  api: () => features.indicators,
  removeAll: () => { features.indicators?.removeAll?.(); },
  setVisible: (v) => { features.indicators?.setVisible?.(v); },
};

/* The app's context-menu renderer; null when unavailable (the caller falls back to its own). */
export const hostMenu = () => showMenu;

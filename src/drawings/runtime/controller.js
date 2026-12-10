import { withInput } from './controller-input.js';
import { withGestures } from './controller-gestures.js';
import { withEdit } from './controller-edit.js';
import { withRender } from './controller-render.js';
  // controller: the interaction engine. Pointer / keyboard handling, hit-testing, drag + resize handles, selection,
import { TOOL_MAP } from './registry.js';
import { pointToAnchor } from './coords.js';
import { makeDrawing } from './store.js';
import { fmtPrice } from '../core/math.js';
  // drawing a new shape point by point, rendering all drawings into SVG layers, undo/redo hooks. Biggest file of the drawing layer.
  export class Controller extends withRender(withEdit(withGestures(withInput(class {})))) {
    constructor(host, m, store, hooks = {}) {
      super();
      this.host = host;
      this.m = m;
      this.store = store;
      this.hooks = hooks;
      this.tool = null;
      this.mode = "cursor";
      this.stay = false;
      this.selection = /* @__PURE__ */ new Set();
      this.draft = null;
      this.sig = "";
      this.lastRev = -1;
      this.dirty = true;
      this.gesture = null;
      this.swallow = false;
      this.raf = 0;
      this.lastPointer = null;
      this.hold = null; /* Ctrl-held temporary Brush: { tool, mode } to restore on release */
      this.holdPending = false;
      this.draftDirty = false;
      this.lastDrawingTap = null;
      this.qm = null;
      this.qmDirty = false;
      /* Input handlers live in a later manifest fragment to keep this constructor focused on shared controller state. */
      this.bindInputHandlers(); /* defined in controller-input.js */
      const NS = "http://www.w3.org/2000/svg";
      this.svg = document.createElementNS(NS, "svg");
      this.svg.setAttribute("class", "dr-svg");
      this.svg.setAttribute("font-family", "Trebuchet MS,Roboto,sans-serif");
      this.layer = document.createElementNS(NS, "g");
      this.draftLayer = document.createElementNS(NS, "g");
      this.handlesLayer = document.createElementNS(NS, "g");
      this.qmLayer = document.createElementNS(NS, "g");
      this.svg.append(this.layer, this.draftLayer, this.qmLayer, this.handlesLayer);
      host.appendChild(this.svg);
      this.offStore = store.on(() => {
        this.dirty = true;
      });
      const h = host;
      h.addEventListener("pointerdown", this.onDown, true);
      h.addEventListener("pointermove", this.onHover, true);
      h.addEventListener("pointerleave", this.onLeave, true);
      for (const t of ["mousedown", "touchstart"]) h.addEventListener(t, this.onCompat, true);
      h.addEventListener("dblclick", this.onDbl, true);
      h.addEventListener("contextmenu", this.onCtx, true);
      document.addEventListener("keydown", this.onKey);
      document.addEventListener("keydown", this.onArrow, true);
      document.addEventListener("keydown", this.onShift);
      document.addEventListener("keyup", this.onShift);
      document.addEventListener("keydown", this.onCtrlDown);
      document.addEventListener("keyup", this.onCtrlUp);
      window.addEventListener("blur", this.onBlur);
      const loop = () => {
        this.raf = requestAnimationFrame(loop);
        this.frame();
      };
      this.raf = requestAnimationFrame(loop);
    }
    destroy() {
      this.offStore();
      this.groups?.clear();
      cancelAnimationFrame(this.raf);
      document.removeEventListener("keydown", this.onKey);
      document.removeEventListener("keydown", this.onArrow, true);
      document.removeEventListener("keydown", this.onShift);
      document.removeEventListener("keyup", this.onShift);
      document.removeEventListener("keydown", this.onCtrlDown);
      document.removeEventListener("keyup", this.onCtrlUp);
      window.removeEventListener("blur", this.onBlur);
      this.host.removeEventListener("pointerdown", this.onDown, true);
      this.host.removeEventListener("pointermove", this.onHover, true);
      this.host.removeEventListener("pointerleave", this.onLeave, true);
      for (const type of ["mousedown", "touchstart"]) this.host.removeEventListener(type, this.onCompat, true);
      this.host.removeEventListener("dblclick", this.onDbl, true);
      this.host.removeEventListener("contextmenu", this.onCtx, true);
      window.removeEventListener("pointermove", this.onMove);
      window.removeEventListener("pointerup", this.onUp);
      window.removeEventListener("pointercancel", this.onUp);
      this.svg.remove();
    }
    /* ---------- state setters ---------- */
    /** Place a one-point drawing at the current pointer without entering click-to-place mode. */
    placeSinglePointAtPointer(type) {
      const p = this.lastPointer;
      if (!p || !this.inPlot(p)) return false;
      return this.commitSinglePoint(type, pointToAnchor(this.m, p.x, p.y));
    }
    /** Place a one-point drawing at an exact price (the time anchor is the middle of the visible plot). Used by the chart's "+" button. */
    placeSinglePointAtPrice(type, price) {
      if (!Number.isFinite(price) || price <= 0) return false;
      const time = this.m.xToTime(this.m.plot().w / 2);
      return this.commitSinglePoint(type, time == null ? null : { time, price });
    }
    /* Shared commit for one-point tools: one undo step, the new drawing becomes the selection. */
    commitSinglePoint(type, anchor) {
      const def = TOOL_MAP[type];
      if (!def || def.points !== 1 || !anchor) return false;
      this.clearQM();
      if (this.draft) this.cancelDraft();
      const drawing = makeDrawing(type, [anchor], this.store.toolDefaults(type));
      def.init?.(drawing, this.m);
      this.store.add(drawing);
      this.tool = null;
      this.mode = "cursor";
      this.selection.clear();
      this.selection.add(drawing.id);
      this.dirty = true;
      this.updateCursor();
      this.hooks.changed?.();
      return true;
    }
    beginHoldBrush() {
      if (this.hold || this.draft || this.gesture || this.qm || !TOOL_MAP.brush) return;
      this.hold = { tool: this.tool, mode: this.mode };
      this.tool = "brush";
      this.mode = "cursor";
      this.dirty = true;
      this.updateCursor();
      this.hooks.changed?.();
    }
    endHoldBrush() {
      if (!this.hold) return;
      if (this.gesture?.k === "draw") {
        this.holdPending = true;
        return;
      }
      const h = this.hold;
      this.hold = null;
      this.holdPending = false;
      if (this.draft) this.cancelDraft();
      this.tool = h.tool;
      this.mode = h.mode;
      this.dirty = true;
      this.updateCursor();
      this.hooks.changed?.();
    }
    setTool(t) {
      this.hold = null;
      this.clearQM();
      if (this.draft) this.cancelDraft();
      this.tool = t;
      if (t) {
        this.mode = "cursor";
        this.selection.clear();
      }
      this.dirty = true;
      this.updateCursor();
      this.hooks.changed?.();
    }
    setMode(m) {
      this.hold = null;
      this.clearQM();
      this.cancelDraft();
      this.tool = null;
      this.mode = m;
      this.selection.clear();
      this.dirty = true;
      this.updateCursor();
      this.hooks.changed?.();
    }
    select(ids, additive = false) {
      if (!additive) this.selection.clear();
      ids.forEach((i) => this.selection.add(i));
      this.dirty = true;
      this.hooks.changed?.();
    }
    selected() {
      return [...this.selection].map((i) => this.store.get(i)).filter(Boolean);
    }
    /* ---------- context / geometry ---------- */
    ctx() {
      const m = this.m, dec = m.decimals();
      return {
        m,
        plot: m.plot(),
        bars: m.bars(),
        dec,
        barSec: m.barSec(),
        selected: false,
        draft: false,
        px: (a) => {
          const x = m.timeToX(a.time), y = m.priceToY(a.price);
          return x == null || y == null ? null : { x, y };
        },
        price: (p) => fmtPrice(p, dec)
      };
    }
    /* A malformed or temporarily unrenderable tool must not break the whole overlay frame. */
    primsOf(d2, c = this.ctx()) {
      try {
        return TOOL_MAP[d2.type].build({ ...c, selected: this.selection.has(d2.id) }, d2);
      } catch {
        return [];
      }
    }
    handlePts(d2, c = this.ctx()) {
      const t = TOOL_MAP[d2.type];
      if (t.handles) return t.handles(c, d2);
      return d2.points.map((a) => c.px(a));
    }
    /* `from` = pixel of the previous point, `fromA` = its exact anchor. Shift snaps the segment to the nearest 45 degrees;
       horizontal / vertical results copy the price / time of `fromA` so the line is exactly level / plumb. */
    /* ---------- quick measure (Shift+drag / Measure tool) ----------
       Lives outside the drawing store: no undo entries, no full re-render while dragging. */
  };

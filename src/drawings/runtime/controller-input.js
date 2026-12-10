
import { TOOL_MAP } from './registry.js';
export const withInput = Base => class extends Base {
  /* Pointer and keyboard handlers of Controller, created per instance (they close over `this`); called once from the constructor. */
  bindInputHandlers() {
    this.onCompat = (e) => {
      if (this.swallow) {
        e.stopPropagation();
      }
    };
    /* Capture only gestures owned by the overlay; unrelated chart controls and non-primary buttons keep their normal behaviour. */
    this.onDown = (e) => {
      this.swallow = false;
      if (e.button !== 0 || this.ignoreTarget(e)) return;
      const p = this.local(e);
      this.lastPointer = p;
      if (!this.inPlot(p)) return;
      // Mobile browsers do not consistently dispatch dblclick; recognize a quick second tap on the same drawing.
      if (e.pointerType === "touch" && this.mode === "cursor" && !this.tool && !this.draft) {
        const now = Date.now(), d2 = this.hitTest(p), last = this.lastDrawingTap;
        if (d2 && last && last.id === d2.id && now - last.time <= 380 && Math.hypot(p.x - last.x, p.y - last.y) <= 26) {
          this.lastDrawingTap = null;
          this.select([d2.id]);
          if (TOOL_MAP[d2.type].editsText) this.hooks.editText?.(d2);
          else this.hooks.openSettings?.(d2);
          this.swallow = true;
          e.stopPropagation();
          e.preventDefault();
          return;
        }
        this.lastDrawingTap = d2 ? { id: d2.id, time: now, x: p.x, y: p.y } : null;
      }
      if (this.qm?.waiting) {
        this.qmSecond(p, e);
        this.swallow = true;
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      if (this.qm) this.clearQM();
      if (this.mode === "cursor" && (this.tool === "measure" || !this.tool && e.shiftKey)) {
        if (this.startQM(p, e)) {
          this.swallow = true;
          e.stopPropagation();
          e.preventDefault();
          window.addEventListener("pointermove", this.onMove);
          window.addEventListener("pointerup", this.onUp);
          window.addEventListener("pointercancel", this.onUp);
        }
        return;
      }
      let handled = false;
      if (this.mode === "eraser") {
        handled = this.startErase(p);
      } else if (this.tool) {
        this.drawDown(p, e);
        handled = true;
      } else handled = this.selectDown(p, e);
      if (handled) {
        this.swallow = true;
        e.stopPropagation();
        e.preventDefault();
        window.addEventListener("pointermove", this.onMove);
        window.addEventListener("pointerup", this.onUp);
        window.addEventListener("pointercancel", this.onUp);
      }
    };
    this.onHover = (e) => {
      if (this.ignoreTarget(e)) return;
      const p = this.local(e);
      this.lastPointer = p;
      if (this.qm?.waiting) {
        this.qmTo(p, e);
        return;
      }
      if (this.gesture) return;
      if (this.draft) {
        this.updatePreview(p, e);
        return;
      }
      if (this.tool || this.mode === "eraser") return;
      if (!this.inPlot(p)) {
        this.setHoverCursor("");
        return;
      }
      const hd = this.handleAt(p);
      if (hd) {
        this.setHoverCursor("dr-handle");
        return;
      }
      this.setHoverCursor(this.labelAt(p) || this.hitTest(p) ? "dr-move" : "");
    };
    // Do not reuse a stale chart coordinate when the pointer has left the drawing surface.
    this.onLeave = () => { this.lastPointer = null; };
    this.hoverClass = "";
    /* Pointer movement is attached to window after a handled down event, so dragging continues beyond the overlay boundary. */
    this.onMove = (e) => {
      const p = this.local(e);
      this.lastPointer = p;
      const g = this.gesture;
      if (g?.k === "move") {
        const dx = p.x - g.start.x, dy = p.y - g.start.y;
        if (!g.moved && Math.hypot(dx, dy) < 3) return;
        g.moved = true;
        const t0 = this.m.xToTime(g.start.x), t1 = this.m.xToTime(p.x), p0 = this.m.yToPrice(g.start.y), p1 = this.m.yToPrice(p.y);
        if (t0 == null || t1 == null || p0 == null || p1 == null) return;
        const dt = t1 - t0;
        let dp = p1 - p0;
        /* Never push a price to zero / negative (breaks the logarithmic scale and the risk maths). */
        let minP = Infinity;
        for (const [, pts2] of g.orig) for (const q of pts2) minP = Math.min(minP, q.price);
        if (minP > 0 && minP + dp <= 0) dp = -minP * 0.999;
        for (const [id, pts2] of g.orig) {
          const d2 = this.store.get(id);
          if (d2) d2.points = pts2.map((a) => ({ time: a.time + dt, price: a.price + dp }));
        }
        this.store.touch();
      } else if (g?.k === "handle") {
        const d2 = this.store.get(g.id);
        if (!d2) return;
        const t = TOOL_MAP[d2.type];
        const prev = d2.points[g.idx > 0 ? g.idx - 1 : 0];
        const from = this.ctx().px(prev) ?? void 0;
        const pp = g.off ? { x: p.x + g.off.x, y: p.y + g.off.y } : p;
        let a = this.anchorAt(pp, e, d2.points.length > 1 && !t.dragHandle ? from : void 0, d2.points.length > 1 && !t.dragHandle ? prev : void 0);
        if (!a) return;
        if (t.dragHandle) {
          t.dragHandle(d2, g.idx, a, this.m);
          g.moved = true;
          this.store.touch();
          return;
        }
        if (t.constrain) a = t.constrain(d2, g.idx, a);
        d2.points[g.idx] = a;
        g.moved = true;
        this.store.touch();
      } else if (g?.k === "label") {
        const d2 = this.store.get(g.id);
        const axis = d2 && this.primsOf(d2).find((pr) => pr.drag)?.drag;
        if (!axis) return;
        const t = this.labelFraction(axis, p) + g.off;
        d2.props.labelT = +Math.min(0.95, Math.max(0.05, t)).toFixed(4); /* keep the pill inside the line */
        g.moved = true;
        this.store.touch();
      } else if (g?.k === "erase") {
        const d2 = this.hitTest(p);
        if (d2) {
          this.store.remove([d2.id]);
        }
      } else if (g?.k === "draw") this.drawMove(p, e);
      else if (g?.k === "qm") this.qmTo(p, e);
    };
    /* One shared release path closes global listeners and commits the matching store transaction for every gesture type. */
    this.onUp = (e) => {
      window.removeEventListener("pointermove", this.onMove);
      window.removeEventListener("pointerup", this.onUp);
      window.removeEventListener("pointercancel", this.onUp);
      const g = this.gesture;
      this.gesture = null;
      if (g?.k === "move" || g?.k === "handle" || g?.k === "label") {
        this.store.end();
      } else if (g?.k === "draw") this.drawUp(this.local(e), e);
      else if (g?.k === "qm") this.qmUp(this.local(e), e);
      else if (g?.k === "erase") {
        this.store.end();
      }
      if (this.holdPending) {
        this.holdPending = false;
        this.endHoldBrush();
      }
    };
    this.onDbl = (e) => {
      if (this.ignoreTarget(e)) return;
      const p = this.local(e);
      if (this.draft && TOOL_MAP[this.draft.d.type].points === "multi") {
        const pts2 = this.draft.d.points;
        if (pts2.length > 1) pts2.pop();
        e.stopPropagation();
        e.preventDefault();
        this.finishDraft();
        return;
      }
      if (this.tool || this.mode === "eraser" || !this.inPlot(p)) return;
      const d2 = this.hitTest(p);
      if (d2) {
        e.stopPropagation();
        e.preventDefault();
        this.select([d2.id]);
        if (TOOL_MAP[d2.type].editsText) this.hooks.editText?.(d2);
        else this.hooks.openSettings?.(d2);
      }
    };
    this.onCtx = (e) => {
      if (this.ignoreTarget(e)) return;
      const p = this.local(e);
      if (!this.inPlot(p) || this.tool) return;
      const d2 = this.hitTest(p);
      if (!d2) return;
      e.stopPropagation();
      e.preventDefault();
      if (!this.selection.has(d2.id)) this.select([d2.id]);
      this.hooks.menu?.(e.clientX, e.clientY, this.menuItems(d2));
    };
    /* Arrow keys nudge the selected drawings: left/right = one bar, up/down = a few pixels of price. */
    /* multi-chart: while another chart is active this (main page) controller must not react to the keyboard */
    this.keysOff = () => false;
    this.onArrow = (e) => {
      if (this.keysOff()) return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || this.tool || this.draft || this.gesture) return;
      const t = e.target;
      if (t && (t.isContentEditable || t.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"]'))) return;
      const pos = this.selected().filter((d2) => !d2.locked && !d2.hidden);
      if (!pos.length) return;
      e.preventDefault();
      e.stopPropagation();
      const sec = this.m.barSec(), dt = e.key === "ArrowLeft" ? -sec : e.key === "ArrowRight" ? sec : 0;
      this.store.begin();
      for (const d2 of pos) {
        let dp = 0;
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          const y0 = this.m.priceToY(d2.points[0].price);
          const p1 = y0 == null ? null : this.m.yToPrice(y0 + (e.key === "ArrowUp" ? -4 : 4));
          if (p1 == null) continue;
          dp = p1 - d2.points[0].price;
          let minP = Infinity;
          for (const q of d2.points) minP = Math.min(minP, q.price);
          if (minP > 0 && minP + dp <= 0) continue;
        }
        d2.points = d2.points.map((a) => ({ ...a, time: a.time + dt, price: a.price + dp }));
      }
      this.store.touch();
      clearTimeout(this.arrowT);
      this.arrowT = setTimeout(() => this.store.end(), 500);
    };
    /* Pressing / releasing Shift while a line is being drawn re-evaluates the straight-line snap without a mouse move. */
    this.onShift = (e) => {
      if (this.keysOff()) return;
      if (e.key === "Shift" && this.draft && !this.draft.free && this.lastPointer) this.updatePreview(this.lastPointer, { shiftKey: e.type === "keydown" });
    };
    /* Ignore editor controls so drawing shortcuts never steal keystrokes from inputs or text editing. */
    this.onKey = (e) => {
      if (this.keysOff()) return;
      const t = e.target;
      if (t && (t.isContentEditable || t.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"]'))) return;
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      if (mod && k === "z") {
        e.preventDefault();
        e.shiftKey ? this.store.doRedo() : this.store.doUndo();
        this.pruneSelection();
        return;
      }
      if (mod && k === "y") {
        e.preventDefault();
        this.store.doRedo();
        this.pruneSelection();
        return;
      }
      if (mod && k === "c" && this.selection.size) {
        e.preventDefault();
        this.copy();
        return;
      }
      if (mod && k === "v") {
        e.preventDefault();
        this.paste();
        return;
      }
      if (mod && k === "d" && this.selection.size) {
        e.preventDefault();
        this.duplicateSelection();
        return;
      }
      if (mod && k === "a" && (!this.tool || this.hold)) {
        e.preventDefault();
        this.select(this.store.items.filter((d2) => !d2.hidden).map((d2) => d2.id));
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && !this.draft) {
        if (this.selection.size) {
          e.preventDefault();
          this.deleteSelection();
        }
        return;
      }
      if (e.key === "Backspace" && this.draft && this.draft.d.points.length > 1) {
        this.draft.d.points.pop();
        this.dirty = true;
        return;
      }
      if (e.key === "Enter" && this.draft) {
        this.finishDraft();
        return;
      }
      if (e.key === "Escape") {
        if (this.qm) {
          this.clearQM();
          if (this.tool === "measure") this.setTool(null);
          return;
        }
        if (this.draft) {
          const def = TOOL_MAP[this.draft.d.type];
          if (def.points === "multi" && this.draft.d.points.length >= 2) this.finishDraft();
          else this.cancelDraft();
        } else if (this.tool || this.mode === "eraser") this.setTool(null), this.setMode("cursor");
        else if (this.selection.size) {
          this.selection.clear();
          this.dirty = true;
          this.hooks.changed?.();
        }
        return;
      }
      // Match the complete modifier combination. This prevents Alt+R (chart reset)
      // from accidentally activating Rectangle, which intentionally uses Alt+Shift+R.
      if (e.repeat) return;
      const keyName = e.code?.startsWith("Key") ? e.code.slice(3).toUpperCase() : e.key.toUpperCase();
      const isMac = /Mac|iPhone|iPad/.test(navigator.platform || "");
      const pressed = {
        // Treat Ctrl-based custom shortcuts as the platform's primary modifier.
        CTRL: e.ctrlKey || (isMac && e.metaKey),
        ALT: e.altKey,
        SHIFT: e.shiftKey,
        META: e.metaKey && !isMac
      };
      const normalize = (part) => part.toUpperCase() === "CMD" || part.toUpperCase() === "META" ? "META" : part.toUpperCase();
      const t2 = Object.values(TOOL_MAP).find((toolDef) => {
        if (!toolDef.hotkey) return false;
        const parts = toolDef.hotkey.split("+").map(normalize);
        const expectedKey = parts.pop();
        if (expectedKey !== keyName) return false;
        return ["CTRL", "ALT", "SHIFT", "META"].every((modifier) =>
          !!pressed[modifier] === parts.includes(modifier));
      });
      if (t2) {
        e.preventDefault();
        e.stopPropagation();
        // Single-anchor line tools should place immediately at the pointer, like a chart hotkey
        // action, instead of requiring a second click to finish the drawing.
        if (["hline", "hray", "vline"].includes(t2.type) && this.placeSinglePointAtPointer(t2.type)) return;
        this.setTool(t2.type);
      }
    };
    /* Hold Ctrl = temporary Brush (left button draws); releasing Ctrl restores the previous tool / mode. */
    this.onCtrlDown = (e) => {
      if (this.keysOff()) return;
      if (e.key !== "Control" || e.repeat) return;
      const t = e.target;
      if (t && (t.isContentEditable || t.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"]'))) return;
      this.beginHoldBrush();
    };
    this.onCtrlUp = (e) => {
      if (e.key === "Control") this.endHoldBrush();
    };
    this.onBlur = () => this.endHoldBrush();
  }
};

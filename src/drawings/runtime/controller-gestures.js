import { HIT_TOL, HANDLE_R, HANDLE_TOUCH_R } from './controller-shared.js';
import { hitPrim, textBox } from './primitives.js';
import { dist, simplify } from '../core/math.js';
import { pointToAnchor } from './coords.js';
import { TOOL_MAP } from './registry.js';
import { makeDrawing } from './store.js';
export const withGestures = Base => class extends Base {
  /* Pointer geometry and gestures: hit-testing, selecting, drawing, erasing (methods of Controller; see controller.js). */
  /* Test in reverse z-order so the visually topmost eligible drawing wins the pointer. */
  hitTest(p, onlyId, touchTol) {
    const c = this.ctx(), tol = touchTol ?? HIT_TOL;
    const list = this.store.sorted().filter((d2) => !d2.hidden && (!onlyId || d2.id === onlyId)).reverse();
    for (const d2 of list) {
      for (const pr of this.primsOf(d2, c)) if (hitPrim(pr, p, Math.max(tol, (pr.w ?? 1) / 2 + 3))) return d2;
    }
    return null;
  }

  /* On-line labels (primitives carrying `drag: {a, b}`) can be slid along their line. Topmost unlocked drawing wins. */
  labelAt(p) {
    const c = this.ctx();
    const list = this.store.sorted().filter((d2) => !d2.hidden && !d2.locked).reverse();
    for (const d2 of list) {
      for (const pr of this.primsOf(d2, c)) {
        if (pr.k !== "text" || !pr.drag) continue;
        const b = textBox(pr);
        if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) return { d: d2, axis: pr.drag };
      }
    }
    return null;
  }

  /* Position of a pointer along a label axis, as a 0..1 fraction of the axis. */
  labelFraction(axis, p) {
    const dx = axis.b.x - axis.a.x, dy = axis.b.y - axis.a.y;
    return ((p.x - axis.a.x) * dx + (p.y - axis.a.y) * dy) / (dx * dx + dy * dy || 1);
  }

  handleAt(p, radius = HANDLE_R + 2) {
    const c = this.ctx();
    let best = null, bd = Infinity;
    for (const d2 of this.selected()) {
      if (d2.locked || d2.hidden) continue;
      const hs = this.handlePts(d2, c);
      for (let i = 0; i < hs.length; i++) {
        const q = hs[i], k = q ? dist(q, p) : Infinity;
        if (k <= radius && k < bd) {
          bd = k;
          best = { d: d2, idx: i };
        }
      }
    }
    return best;
  }

  local(e) {
    const r = this.svg.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  inPlot(p) {
    const r = this.m.plot();
    return p.x >= 0 && p.y >= 0 && p.x <= r.w && p.y <= r.h;
  }

  /* Convert pointer pixels to absolute chart anchors, then apply optional Shift snapping against the previous point. */
  /* Coordinate snapping uses both the previous pixel and its absolute anchor so horizontal/vertical constraints survive chart scales. */
  anchorAt(p, e, from, fromA) {
    let q = p, snap = 0;
    if (e.shiftKey && from) {
      const dx = p.x - from.x, dy = p.y - from.y, r = Math.hypot(dx, dy), k = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)), a = k * (Math.PI / 4);
      q = { x: from.x + r * Math.cos(a), y: from.y + r * Math.sin(a) };
      snap = k % 4 === 0 ? 1 : Math.abs(k) % 4 === 2 ? 2 : 0;
    }
    const an = pointToAnchor(this.m, q.x, q.y);
    if (an && fromA) {
      if (snap === 1) an.price = fromA.price;
      else if (snap === 2) an.time = fromA.time;
    }
    return an;
  }

  /* ---------- event handlers ---------- */
  ignoreTarget(e) {
    return !!e.target?.closest?.("[data-dr-ui]");
  }

  setHoverCursor(c) {
    if (c === this.hoverClass) return;
    this.host.classList.remove("dr-move", "dr-handle");
    if (c) this.host.classList.add(c);
    this.hoverClass = c;
  }

  updateCursor() {
    this.host.classList.toggle("dr-draw", !!this.tool);
    this.host.classList.toggle("dr-erase", this.mode === "eraser");
    if (this.tool || this.mode === "eraser") this.setHoverCursor("");
  }

  /* --- selection / dragging --- */
  /* Selection and handle drags are separate gesture modes; locked drawings can be selected but cannot be moved. */
  selectDown(p, e) {
    const touch = e.pointerType === "touch", pen = e.pointerType === "pen";
    const hd = this.handleAt(p, touch ? HANDLE_TOUCH_R : pen ? 16 : void 0);
    if (hd) {
      this.store.begin();
      const q = this.handlePts(hd.d)[hd.idx];
      /* keep the grab offset: the handle follows the finger without jumping under it */
      this.gesture = { k: "handle", id: hd.d.id, idx: hd.idx, moved: false, off: q ? { x: q.x - p.x, y: q.y - p.y } : null };
      return true;
    }
    const lb = this.labelAt(p);
    if (lb) {
      if (!this.selection.has(lb.d.id)) {
        this.selection.clear();
        this.selection.add(lb.d.id);
      }
      this.dirty = true;
      this.hooks.changed?.();
      this.store.begin();
      /* keep the grab offset so the label does not jump to the pointer */
      this.gesture = { k: "label", id: lb.d.id, moved: false, off: (lb.d.props.labelT ?? 0.5) - this.labelFraction(lb.axis, p) };
      return true;
    }
    const d2 = this.hitTest(p, void 0, touch ? 14 : pen ? 9 : void 0);
    if (!d2) {
      if (this.selection.size) {
        this.selection.clear();
        this.dirty = true;
        this.hooks.changed?.();
      }
      return false;
    }
    if (e.shiftKey) {
      this.selection.has(d2.id) ? this.selection.delete(d2.id) : this.selection.add(d2.id);
    } else if (!this.selection.has(d2.id)) {
      this.selection.clear();
      this.selection.add(d2.id);
    }
    this.dirty = true;
    this.hooks.changed?.();
    if (d2.locked) return true;
    const orig = /* @__PURE__ */ new Map();
    for (const s of this.selected()) if (!s.locked) orig.set(s.id, s.points.map((a) => ({ ...a })));
    this.store.begin();
    this.gesture = { k: "move", start: p, orig, moved: false };
    return true;
  }

  /* --- eraser --- */
  /* Erasing uses the same hit-test as selection, keeping visible hit areas and deletion behaviour aligned. */
  startErase(p) {
    this.store.begin();
    this.gesture = { k: "erase" };
    const d2 = this.hitTest(p);
    if (d2) this.store.remove([d2.id]);
    return true;
  }

  /* --- drawing --- */
  /* Drafts are kept outside the store until enough points exist, so cancelled gestures never create undo history. */
  drawDown(p, e) {
    const def = TOOL_MAP[this.tool];
    const a = this.anchorAt(p, e, this.draft ? this.ctx().px(this.draft.d.points[this.draft.d.points.length - 1]) ?? void 0 : void 0, this.draft ? this.draft.d.points[this.draft.d.points.length - 1] : void 0);
    this.gesture = { k: "draw" };
    if (!a) return;
    if (!this.draft) {
      const d2 = makeDrawing(def.type, [a], this.store.toolDefaults(def.type));
      this.draft = { d: d2, preview: a, down: p, moved: false, free: def.points === "free", px: def.points === "free" ? [{ x: p.x, y: p.y }] : null };
      if (def.points === 1) {
        this.finishDraft();
        return;
      }
    } else {
      this.draft.d.points.push(a);
      this.draft.down = p;
      this.draft.moved = false;
      if (def.points !== "multi" && def.points !== "free" && this.draft.d.points.length >= def.points) {
        this.finishDraft();
        return;
      }
    }
    this.dirty = true;
  }

  updatePreview(p, e) {
    if (!this.draft) return;
    const pts2 = this.draft.d.points, last = this.ctx().px(pts2[pts2.length - 1]) ?? void 0;
    const a = this.anchorAt(p, e, last, pts2[pts2.length - 1]);
    if (a) {
      this.draft.preview = a;
      this.draftDirty = true;
    }
  }

  drawMove(p, e) {
    const dr = this.draft;
    if (!dr) return;
    if (Math.hypot(p.x - dr.down.x, p.y - dr.down.y) > 4) dr.moved = true;
    if (dr.free) {
      /* pixel-space stroke: cheap distance test, no per-move chart lookups; anchors are stored for the final drawing */
      const px = dr.px || (dr.px = []), last = px[px.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 2) {
        if (px.length >= 6000) return;
        const a = pointToAnchor(this.m, p.x, p.y);
        if (a) {
          px.push({ x: p.x, y: p.y });
          dr.d.points.push(a);
          this.draftDirty = true;
        }
      }
    } else this.updatePreview(p, e);
  }

  drawUp(p, e) {
    const dr = this.draft;
    if (!dr) return;
    const def = TOOL_MAP[dr.d.type];
    if (dr.free) {
      this.finishDraft();
      return;
    }
    if (dr.moved && dr.d.points.length === 1 && typeof def.points === "number" && def.points >= 2) {
      this.updatePreview(p, e);
      dr.d.points.push(dr.preview);
      dr.moved = false;
      if (dr.d.points.length >= def.points) this.finishDraft();
      this.dirty = true;
    }
  }

  cancelDraft() {
    this.draft = null;
    this.gesture = null;
    this.dirty = true;
  }

  /* Commit only complete, non-degenerate geometry; freehand paths are simplified before their pixel samples become anchors. */
  finishDraft() {
    const dr = this.draft;
    if (!dr) return;
    this.draft = null;
    const d2 = dr.d, def = TOOL_MAP[d2.type], need = typeof def.points === "number" ? def.points : def.minPoints ?? 2;
    if (d2.points.length < need) {
      this.dirty = true;
      return;
    }
    if (need >= 2) {
      const c = this.ctx(), ps = d2.points.map((a) => c.px(a));
      if (ps.every((q) => q && ps[0] && dist(q, ps[0]) < 2)) {
        this.dirty = true;
        return;
      }
    }
    if (def.points === "free") {
      const c = this.ctx(), px = d2.points.map((a) => c.px(a)).filter(Boolean);
      if (px.length === d2.points.length) {
        const keep = simplify(px, 0.8);
        d2.points = keep.map((q) => ({ time: this.m.xToTime(q.x), price: this.m.yToPrice(q.y) }));
      }
    }
    def.init?.(d2, this.m);
    this.store.add(d2);
    this.gesture = null;
    if (!this.stay && !this.hold) {
      this.tool = null;
      this.updateCursor();
    }
    this.selection.clear();
    this.selection.add(d2.id);
    this.hooks.changed?.();
    if (def.editsText) this.hooks.editText?.(d2);
  }
};

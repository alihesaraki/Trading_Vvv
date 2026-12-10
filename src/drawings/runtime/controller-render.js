import { COARSE } from './controller-shared.js';
import { patch, shapes } from './svg-patch.js';
import { TOOL_MAP } from './registry.js';
import { strokeOf } from '../core/tool-common.js';

/* Drawing colour opacity is stored as a percentage (0..100). Apply it once at the SVG group level so every primitive
   (including rectangles, polygons, labels and tool-specific paths) receives the same effective opacity. */
export function drawingOpacity(style = {}) {
  const value = Number(style.opacity ?? 100);
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) / 100 : 1;
}
export const withRender = Base => class extends Base {
  /* Frame loop and SVG rendering of drawings, draft and selection box (methods of Controller). */
  /* ---------- rendering ---------- */
  invalidate() {
    this.dirty = true;
  }

  /* Chart signature catches pan/zoom/resize/live-price changes even when no drawing-store event fired. */
  frame() {
    const s = this.m.signature();
    if (this.dirty || s !== this.sig || this.store.rev !== this.lastRev) {
      this.sig = s;
      this.lastRev = this.store.rev;
      this.dirty = false;
      this.draftDirty = false;
      this.render();
      this.qmDirty = !!this.qm || this.qmDirty;
    } else if (this.draftDirty) {
      /* a stroke / preview changed: repaint only the draft layer, not every drawing */
      this.draftDirty = false;
      this.renderDraft(this.ctx());
    }
    if (this.qmDirty) {
      this.qmDirty = false;
      this.renderQM();
    }
  }

  /* Rebuild persistent drawings and handles together so z-order, selection and hit targets describe one frame. */
  render() {
    const pl = this.m.plot();
    this.svg.style.width = pl.w + "px";
    this.svg.style.height = pl.h + "px";
    const c = this.ctx(), groups = this.groups ??= new Map(), keep = new Set();
    let at = this.layer.firstElementChild;
    for (const d2 of this.store.sorted()) {
      if (d2.hidden) continue;
      const prims = this.primsOf(d2, c);
      let g = groups.get(d2.id);
      if (!g) {
        g = document.createElementNS(this.layer.namespaceURI, 'g');
        g.dataset.id = d2.id.replace(/[^\w-]/g, '');
        groups.set(d2.id, g);
      }
      keep.add(d2.id);
      if (g !== at) this.layer.insertBefore(g, at);
      at = g.nextElementSibling;
      g.classList.toggle('dr-locked', !!d2.locked);
      g.setAttribute('opacity', String(drawingOpacity(d2.style)));
      patch(g, shapes(prims));
    }
    for (const [id,g] of groups) if (!keep.has(id)) { g.remove(); groups.delete(id); }
    this.renderDraft(c);
    const hp = [];
    for (const d2 of this.selected()) {
      if (d2.hidden) continue;
      for (const q of this.handlePts(d2, c)) if (q) hp.push(['circle',{cx:q.x.toFixed(1),cy:q.y.toFixed(1),r:COARSE?9:5,class:d2.locked?'dr-h lk':'dr-h'}]);
    }
    patch(this.handlesLayer,hp);
    this.hooks.changed?.();
  }

  /* Preview geometry is rendered on its own SVG layer to avoid rebuilding committed drawings on every pointer sample. */
  renderDraft(c) {
    if (!this.draft) {
      patch(this.draftLayer, []);
      return;
    }
    const dr = this.draft, t = TOOL_MAP[dr.d.type];
    if (dr.free && dr.px) {
      /* live stroke straight from pixels */
      const prim = { k: "poly", pts: dr.px, ...strokeOf(dr.d.style) };
      patch(this.draftLayer,[['g',{opacity:0.9 * drawingOpacity(dr.d.style)},shapes([prim])]]);
      return;
    }
    const need = typeof t.points === "number" ? t.points : dr.d.points.length + 1;
    const pts2 = [...dr.d.points];
    if (!dr.free) while (pts2.length < need) pts2.push(dr.preview);
    if (t.points === "multi") pts2.push(dr.preview);
    const tmp = { ...dr.d, points: pts2, draft: true };
    patch(this.draftLayer,[['g',{opacity:0.9 * drawingOpacity(tmp.style)},shapes(this.primsOf(tmp,c))]]);
  }

  /** bounding box (svg-local px) of the current selection's handles, for the floating toolbar */
  selectionBox() {
    const c = this.ctx(), xs = [], ys = [];
    for (const d2 of this.selected()) {
      if (d2.hidden) continue;
      for (const pr of this.primsOf(d2, c)) {
        if (pr.k === "line") xs.push(pr.a.x, pr.b.x), ys.push(pr.a.y, pr.b.y);
        else if (pr.k === "poly" || pr.k === "path") pr.pts.forEach((q) => (xs.push(q.x), ys.push(q.y)));
        else if (pr.k === "rect") xs.push(pr.r.x, pr.r.x + pr.r.w), ys.push(pr.r.y, pr.r.y + pr.r.h);
        else if (pr.k === "ell") xs.push(pr.c.x - pr.rx, pr.c.x + pr.rx), ys.push(pr.c.y - pr.ry, pr.c.y + pr.ry);
      }
      this.handlePts(d2, c).forEach((q) => q && (xs.push(q.x), ys.push(q.y)));
    }
    if (!xs.length) return null;
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }
};


import { pointToAnchor } from './coords.js';
import { makeDrawing } from './store.js';
import { patch, shapes } from './svg-patch.js';
import { hostAlerts } from '../host.js';
const canAlertOn = d => hostAlerts.isDrawingAlertable(d) && hostAlerts.canOpenForDrawing();
export const withEdit = Base => class extends Base {
  /* Editing actions: context menu items, delete/duplicate/copy/paste and the quick-measure gesture (methods of Controller). */
  /* The alert engine (app bundle) decides which drawings can carry an alert; the drawings bundle only asks. */
  menuItems(d2) {
    return [
      ["Settings\u2026", () => this.hooks.openSettings?.(d2)],
      ...canAlertOn(d2) ? [["Add alert on this drawing\u2026", () => hostAlerts.openForDrawing(d2)]] : [],
      ["Clone", () => this.duplicateSelection()],
      [d2.locked ? "Unlock" : "Lock", () => this.store.mutate(() => {
        const v = !d2.locked;
        this.selected().forEach((x) => {
          x.locked = v;
        });
      })],
      ["Hide", () => {
        this.store.mutate(() => {
          this.selected().forEach((x) => {
            x.hidden = true;
          });
        });
        this.selection.clear();
        this.hooks.changed?.();
      }],
      ["Bring to front", () => this.store.bringToFront(d2.id)],
      ["Send to back", () => this.store.sendToBack(d2.id)],
      ["Delete", () => this.deleteSelection(true)]
    ];
  }

  /* ---------- commands ---------- */
  /* Normal deletion respects locks; explicit context-menu deletion can opt into force without changing lock state. */
  deleteSelection(force = false) {
    const ids = this.selected().filter((d2) => force || !d2.locked).map((d2) => d2.id);
    if (!ids.length) return;
    this.store.remove(ids);
    this.selection.clear();
    this.hooks.changed?.();
  }

  /* Place copies a few bars forward and slightly below the latest close so they are visible and do not cover the originals. */
  duplicateSelection() {
    const ids = [...this.selection];
    if (!ids.length) return;
    const dt = this.m.barSec() * 3, p = this.lastClose(), dp = p * -0.01;
    const out = this.store.duplicate(ids, dt, dp);
    this.selection = new Set(out.map((d2) => d2.id));
    this.hooks.changed?.();
  }

  lastClose() {
    const b = this.m.bars();
    return b.length ? b[b.length - 1].close : 0;
  }

  copy() {
    return this.store.copy([...this.selection]);
  }

  paste() {
    const dt = this.m.barSec() * 3, p = this.lastClose();
    const out = this.store.paste(dt, p * -0.01);
    if (out.length) {
      this.selection = new Set(out.map((d2) => d2.id));
      this.hooks.changed?.();
    }
  }

  pruneSelection() {
    for (const id of [...this.selection]) if (!this.store.get(id)) this.selection.delete(id);
    this.dirty = true;
    this.hooks.changed?.();
  }

  qmAnchor(p, e) {
    return pointToAnchor(this.m, p.x, p.y);
  }

  /* Quick measure uses a temporary drawing-shaped model only to reuse the measure renderer; it never enters DrawingStore. */
  /* Quick measure reuses the measure tool renderer without persisting a drawing or creating undo history. */
  startQM(p, e) {
    const a = this.qmAnchor(p, e);
    if (!a) return false;
    const d2 = makeDrawing("measure", [a, a], this.store.toolDefaults("measure"));
    this.qm = { d: d2, a, down: p, moved: false, viaTool: this.tool === "measure", waiting: false, frozen: false };
    this.gesture = { k: "qm" };
    this.qmDirty = true;
    this.host.classList.add("dr-draw");
    return true;
  }

  qmTo(p, e) {
    const q = this.qm;
    if (!q) return;
    if (Math.hypot(p.x - q.down.x, p.y - q.down.y) > 3) q.moved = true;
    const b = this.qmAnchor(p, e);
    if (b) {
      q.d.points = [q.a, b];
      this.qmDirty = true;
    }
  }

  /* A drag completes immediately; a click from the dedicated Measure tool waits for its second point. */
  qmUp(p, e) {
    const q = this.qm;
    if (!q) return;
    this.qmTo(p, e);
    if (q.moved) {
      if (q.viaTool) this.qmFreeze();
      else this.clearQM();
      return;
    }
    if (q.viaTool) {
      q.waiting = true;
      return;
    }
    this.clearQM();
    const d2 = this.hitTest(p);
    if (d2) {
      this.selection.has(d2.id) ? this.selection.delete(d2.id) : this.selection.add(d2.id);
      this.dirty = true;
      this.hooks.changed?.();
    }
  }

  qmSecond(p, e) {
    this.qmTo(p, e);
    this.qm.moved = true;
    this.qmFreeze();
  }

  qmFreeze() {
    const q = this.qm;
    q.waiting = false;
    q.frozen = true;
    this.qmDirty = true;
    if (!this.stay) {
      this.tool = null;
      this.updateCursor();
      this.hooks.changed?.();
    }
  }

  clearQM() {
    if (!this.qm) return;
    this.qm = null;
    this.qmDirty = true;
    if (this.gesture?.k === "qm") this.gesture = null;
    this.updateCursor();
  }

  renderQM() {
    const q = this.qm;
    patch(this.qmLayer, q ? shapes(this.primsOf(q.d, this.ctx())) : []);
  }
};

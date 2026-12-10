  // store: DrawingStore = the list of drawings of ONE symbol, saved in localStorage ("dr:v1:<symbol>"), with undo/redo, copy/paste, z-order and per-tool remembered styles
import { TOOL_MAP } from './registry.js';
import { DEFAULT_STYLE } from '../core/types.js';
  const VERSION = 1;
  let seq = 0;
  const newId = () => "d" + Date.now().toString(36) + (seq++).toString(36) + Math.random().toString(36).slice(2, 5);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  export function makeDrawing(type, points, defaults) {
    const t = TOOL_MAP[type];
    return {
      id: newId(),
      type,
      points: clone(points),
      style: { ...DEFAULT_STYLE, ...t?.style ?? {}, ...defaults?.style ?? {} },
      props: clone({ ...t?.props ?? {}, ...defaults?.props ?? {} }),
      locked: false,
      hidden: false,
      z: 0
    };
  }
  /* Persisted/imported drawings are untrusted: reject unknown tools, malformed anchors and unsafe style strings before rendering. */
  export function validDrawing(x) {
    return x && typeof x.id === "string" && /^[\w-]{1,64}$/.test(x.id) && TOOL_MAP[x.type] && Array.isArray(x.points) && x.style && typeof x.style === "object" && x.props && typeof x.props === "object" && Object.values(x.style).every((v) => typeof v !== "string" || !/[<>"]/.test(v)) && x.points.every((p) => p && Number.isFinite(p.time) && Number.isFinite(p.price));
  }
  const SAVE_DELAY = 300; const setTimeout = globalThis.setTimeout || (() => 0); const clearTimeout = globalThis.clearTimeout || (() => {}); /* ms between localStorage writes while a drawing is being dragged */
  export const DrawingStore = class {
    constructor(storage, limit = 100, keys = {}) {
      this.storage = storage;
      this.prefix = keys.prefix || `dr:v${VERSION}:`; /* injected from the app's KEYS registry; literals only as a fallback */
      this.defPrefix = keys.defPrefix || "dr:def:";
      this.limit = limit;
      this.items = [];
      this.rev = 0;
      this.undo = [];
      this.redo = [];
      this.pending = null;
      this.listeners = /* @__PURE__ */ new Set();
      this.symbol = "";
      this.clipboard = [];
      this.saveTimer = 0;
      this.dirty = false;
      /* never lose the last move when the tab is hidden or closed */
      if (typeof addEventListener === "function") {
        addEventListener("pagehide", () => this.flush());
        addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") this.flush(); });
      }
    }
    on(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }
    emit() {
      this.rev++;
      this.listeners.forEach((f) => f());
    }
    key(s) {
      return this.prefix + s;
    }
    snap() {
      return JSON.stringify(this.items);
    }
    /* Flush before changing the symbol so a debounced drag can never be written under the next coin's key. */
    load(symbol) {
      this.flush(); /* write a pending drag result under the OLD symbol before switching */
      this.symbol = symbol;
      this.undo = [];
      this.redo = [];
      this.pending = null;
      const raw = this.storage.get(this.key(symbol), []);
      this.items = Array.isArray(raw) ? raw.filter(validDrawing) : [];
      this.emit();
    }
    /** Persist; returns false when storage refused (quota/private mode) so the UI can tell the user instead of losing edits silently. */
    save() {
      this.cancelSave();
      if (!this.symbol) return true;
      const ok = this.storage.set(this.key(this.symbol), this.items) !== false;
      if (!ok && !this.saveWarned) { this.saveWarned = true; this.listeners.forEach((f) => f({ saveFailed: true })); }
      if (ok) {
        this.saveWarned = false;
        globalThis.dispatchEvent?.(new Event("tv:drawings-saved")); /* lets the chart badges (lock icons) refresh at once */
      }
      return ok;
    }
    cancelSave() {
      if (this.saveTimer) clearTimeout(this.saveTimer);
      this.saveTimer = 0;
      this.dirty = false;
    }
    /** Write now if a live change is waiting (called on drag end, symbol switch, tab hide, page close). */
    flush() {
      return this.dirty ? this.save() : true;
    }
    /** Persist a live change soon: during a drag touch() fires on every mouse move, so writes are coalesced. */
    scheduleSave() {
      this.dirty = true;
      if (this.saveTimer) return;
      this.saveTimer = setTimeout(() => { this.saveTimer = 0; this.flush(); }, SAVE_DELAY);
    }
    /** Per-tool remembered style (TradingView-like "default settings"). */
    toolDefaults(type) {
      const raw = this.storage.get(this.defPrefix + type, null);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
      const props = raw.props && typeof raw.props === "object" ? { ...raw.props } : {};
      delete props.text; /* the text of one drawing is content, not a setting */
      delete props.labelT; /* so is where its on-line label was dragged to */
      return { style: raw.style && typeof raw.style === "object" ? raw.style : {}, props };
    }
    /** Remember a drawing's look as the default for every future drawing of the same tool (saved on every change). */
    saveToolDefaults(d2) {
      if (!d2 || !TOOL_MAP[d2.type]) return;
      const props = clone(d2.props || {});
      delete props.text;
      delete props.labelT;
      this.storage.set(this.defPrefix + d2.type, { style: clone(d2.style || {}), props });
    }
    /** Reset one tool: forget its remembered settings and restore this drawing to the tool's original defaults
        (geometry, text and lock state are kept). */
    resetTool(d2) {
      this.storage.set(this.defPrefix + d2.type, null);
      const fresh = makeDrawing(d2.type, d2.points);
      d2.style = fresh.style;
      d2.props = { ...fresh.props, ...(d2.props && "text" in d2.props ? { text: d2.props.text } : {}) };
      this.touch();
    }
    get(id) {
      return this.items.find((d2) => d2.id === id);
    }
    /** Run a mutation as one undo step (no-op if nothing changed). */
    mutate(fn) {
      const before = this.snap();
      fn();
      this.finish(before);
    }
    begin() {
      if (this.pending == null) this.pending = this.snap();
    }
    /** live change during a drag: repaint + persist, but no history entry until end() */
    touch() {
      this.scheduleSave();
      this.emit();
    }
    end() {
      const b = this.pending;
      this.pending = null;
      if (b != null) this.finish(b);
    }
    /* A gesture contributes one history entry regardless of how many live touch() updates occurred while it was moving. */
    finish(before) {
      const after = this.snap();
      if (after !== before) {
        this.undo.push(before);
        if (this.undo.length > this.limit) this.undo.shift();
        this.redo = [];
      }
      this.save();
      this.emit();
    }
    add(d2) {
      this.mutate(() => {
        d2.z = this.items.reduce((m, x) => Math.max(m, x.z), 0) + 1;
        this.items.push(d2);
      });
      return d2;
    }
    remove(ids) {
      this.mutate(() => {
        this.items = this.items.filter((d2) => !ids.includes(d2.id));
      });
    }
    /** remove every drawing, or only those matching `pred` */
    clear(pred) {
      this.mutate(() => {
        this.items = pred ? this.items.filter((d2) => !pred(d2)) : [];
      });
    }
    update(id, fn) {
      this.mutate(() => {
        const d2 = this.get(id);
        if (d2) fn(d2);
      });
    }
    /* Copies receive fresh identities and unlocked state; their geometry is translated in absolute time/price space. */
    duplicate(ids, dt, dp) {
      const out = [];
      this.mutate(() => {
        for (const id of ids) {
          const s = this.get(id);
          if (!s) continue;
          const c = clone(s);
          c.id = newId();
          c.locked = false;
          c.points = c.points.map((p) => ({ time: p.time + dt, price: p.price + dp }));
          c.z = this.items.reduce((m, x) => Math.max(m, x.z), 0) + 1;
          this.items.push(c);
          out.push(c);
        }
      });
      return out;
    }
    copy(ids) {
      this.clipboard = ids.map((i) => this.get(i)).filter(Boolean).map((d2) => clone(d2));
      return this.clipboard.length;
    }
    paste(dt, dp) {
      const out = [];
      this.mutate(() => {
        for (const s of this.clipboard) {
          const c = clone(s);
          c.id = newId();
          c.locked = false;
          c.points = c.points.map((p) => ({ time: p.time + dt, price: p.price + dp }));
          c.z = this.items.reduce((m, x) => Math.max(m, x.z), 0) + 1;
          this.items.push(c);
          out.push(c);
        }
      });
      return out;
    }
    bringToFront(id) {
      this.mutate(() => {
        const d2 = this.get(id);
        if (d2) d2.z = this.items.reduce((m, x) => Math.max(m, x.z), 0) + 1;
      });
    }
    sendToBack(id) {
      this.mutate(() => {
        const d2 = this.get(id);
        if (d2) d2.z = this.items.reduce((m, x) => Math.min(m, x.z), 0) - 1;
      });
    }
    /** set a property on every drawing, or only on those matching `pred` */
    setAll(prop, v, pred) {
      this.mutate(() => {
        this.items.forEach((d2) => {
          if (!pred || pred(d2)) d2[prop] = v;
        });
      });
    }
    canUndo() {
      return this.undo.length > 0;
    }
    canRedo() {
      return this.redo.length > 0;
    }
    /* Undo/redo swap complete snapshots so compound tool geometry and per-point metadata stay internally consistent. */
    doUndo() {
      const s = this.undo.pop();
      if (s == null) return false;
      this.redo.push(this.snap());
      this.items = JSON.parse(s);
      this.save();
      this.emit();
      return true;
    }
    doRedo() {
      const s = this.redo.pop();
      if (s == null) return false;
      this.undo.push(this.snap());
      this.items = JSON.parse(s);
      this.save();
      this.emit();
      return true;
    }
    sorted() {
      return [...this.items].sort((a, b) => a.z - b.z);
    }
  };

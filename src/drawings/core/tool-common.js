  // tool-common: shared helpers for every tool file: F (settings-field presets), strokeOf / fillOf (style -> primitive props)
import { clipLine } from './math.js';
  /* Reusable settings-panel field descriptors. `key` is a dotted path into the drawing object ("style.color"). */
  export const F = {
    color: { key: "style.color", label: "Color", type: "color" },
    width: { key: "style.width", label: "Line width", type: "number", min: 1, max: 8, step: 1 },
    dash: { key: "style.dash", label: "Line style", type: "select", options: ["solid", "dashed", "dotted"] },
    fill: { key: "style.fill", label: "Fill color", type: "color" },
    fillOp: { key: "style.fillOpacity", label: "Fill opacity", type: "number", min: 0, max: 1, step: 0.05 },
    textColor: { key: "style.textColor", label: "Text color", type: "color" },
    fontSize: { key: "style.fontSize", label: "Font size", type: "number", min: 8, max: 48, step: 1 },
    extL: { key: "style.extL", label: "Extend left", type: "bool" },
    extR: { key: "style.extR", label: "Extend right", type: "bool" }
  };
  /* Field sets: stroke-only tools vs tools that also have a fill. */
  export const LINE_F = [F.color, F.width, F.dash];
  export const FILL_F = [F.color, F.width, F.dash, F.fill, F.fillOp];
  /* Converts a drawing's data points (time/price) to screen pixels. Returns null if any point is off the chart
  (e.g. outside the loaded time range), so the tool draws nothing instead of a wrong shape. */
  /* A drawing is omitted when any anchor is outside the mapper range; partial geometry would misrepresent its real anchors. */
  export function pts(c, d2) {
    const out = [];
    for (const a of d2.points) {
      const p = c.px(a);
      if (!p) return null;
      out.push(p);
    }
    return out;
  }
  /* Style -> primitive props: strokeOf for outlines, fillOf for fills, label for a text primitive (never hit-tested). */
  export const strokeOf = (s) => ({ stroke: s.color, w: s.width, dash: s.dash });
  export const fillOf = (s) => ({ fill: s.fill, fo: s.fillOpacity });
  export const label = (c, at, text2, s, extra = {}) => ({ k: "text", at, text: text2, size: s.fontSize - 1, color: s.textColor, hit: "none", ...extra });
  /* Segment/ray/infinite line clipped to the plot area (padded by 5px so the clip edge is never visible). */
  /* Central clipping prevents extended lines from producing off-canvas SVG geometry or oversized hit targets. */
  export function lineThrough(c, a, b, mode2, s) {
    const r = { x: c.plot.x - 5, y: c.plot.y - 5, w: c.plot.w + 10, h: c.plot.h + 10 };
    const seg = clipLine(a, b, r, mode2);
    return seg ? [{ k: "line", a: seg[0], b: seg[1], ...s }] : [];
  }
  /* Horizontal line from x0 (or the plot left edge) to the plot right edge. */
  export const hLine = (c, y, x0, s) => ({ k: "line", a: { x: x0 == null ? c.plot.x : Math.max(c.plot.x, x0), y }, b: { x: c.plot.x + c.plot.w, y }, ...s });
  /* Linear interpolation between two points, t in 0..1. */
  export const lerpPt = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

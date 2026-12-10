  // TOOLS: Brush, rectangle
import { FILL_F, pts, strokeOf, fillOf, LINE_F } from '../core/tool-common.js';
import { normRect } from '../core/math.js';
  /* Rectangle uses normalized pixel bounds so either drag direction produces the same stored two-corner shape. */
  export const rect = {
    type: "rect",
    label: "Rectangle",
    group: "shapes",
    icon: "rect",
    points: 2,
    fields: FILL_F,
    hotkey: "Alt+Shift+R",
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      return [{ k: "rect", r: normRect(p[0], p[1]), ...strokeOf(d2.style), ...fillOf(d2.style) }];
    }
  };
  /* Freehand input is sampled during the gesture and simplified when committed, not on every pointer move. */
  const brush = {
    type: "brush",
    label: "Brush",
    group: "shapes",
    icon: "brush",
    points: "free",
    minPoints: 2,
    fields: LINE_F,
    style: { width: 2 },
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      return [{ k: "poly", pts: p, ...strokeOf(d2.style) }];
    }
  };
  /* Exported list picked up by the tool registry. */
  export const SHAPE_TOOLS = [brush, rect];

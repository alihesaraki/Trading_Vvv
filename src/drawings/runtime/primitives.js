  // primitives: tools return plain "primitives" (line, poly, rect, ell, path, text); this file measures text boxes (textBox) and hit-tests them (hitPrim); SVG output lives in svg-patch.js
import { distToSegment, distToPolyline, pointInPolygon } from '../core/math.js';
  const textWidth = (t, size, bold) => t.length * size * (bold ? 0.62 : 0.57);
  export function textBox(p) {
    const size = p.size ?? 12, lines = p.text.split("\n"), pad = 4;
    const w2 = Math.max(...lines.map((l) => textWidth(l, size, p.bold))) + pad * 2, h = lines.length * (size + 3) + pad * 2 - 3;
    const anchor = p.anchor ?? "start", v = p.vAlign ?? "middle";
    const x = anchor === "start" ? p.at.x - pad : anchor === "end" ? p.at.x - w2 + pad : p.at.x - w2 / 2;
    const y = v === "top" ? p.at.y - pad : v === "bottom" ? p.at.y - h + pad : p.at.y - h / 2;
    return { x, y, w: w2, h, size, lines, pad };
  }
  /* Hit mode is explicit per primitive because decorative fills/labels should not always enlarge a drawing's selectable area. */
  export function hitPrim(p, q, tol) {
    const mode2 = p.hit ?? (p.fill ? "both" : "stroke");
    if (mode2 === "none") return false;
    const stroke = mode2 === "stroke" || mode2 === "both", fill = mode2 === "fill" || mode2 === "both";
    switch (p.k) {
      case "line":
        return stroke && distToSegment(q, p.a, p.b) <= tol;
      case "poly": {
        if (stroke && distToPolyline(q, p.pts, !!p.closed) <= tol) return true;
        return fill && p.pts.length > 2 && pointInPolygon(q, p.pts);
      }
      case "path": {
        if (stroke && distToPolyline(q, p.pts, false) <= tol) return true;
        return fill && p.pts.length > 2 && pointInPolygon(q, p.pts);
      }
      case "rect": {
        const { x, y, w: w2, h } = p.r;
        const inside = q.x >= x && q.x <= x + w2 && q.y >= y && q.y <= y + h;
        if (fill && inside) return true;
        if (!stroke) return false;
        const near = q.x >= x - tol && q.x <= x + w2 + tol && q.y >= y - tol && q.y <= y + h + tol;
        return near && (Math.min(Math.abs(q.x - x), Math.abs(q.x - x - w2)) <= tol || Math.min(Math.abs(q.y - y), Math.abs(q.y - y - h)) <= tol);
      }
      case "ell": {
        const c = Math.cos(-(p.rot || 0) * Math.PI / 180), s = Math.sin(-(p.rot || 0) * Math.PI / 180);
        const dx = q.x - p.c.x, dy = q.y - p.c.y, lx = dx * c - dy * s, ly = dx * s + dy * c;
        const rx = Math.max(Math.abs(p.rx), 0.5), ry = Math.max(Math.abs(p.ry), 0.5);
        const n = Math.hypot(lx / rx, ly / ry);
        if (fill && n <= 1) return true;
        return stroke && Math.abs(n - 1) * Math.min(rx, ry) <= tol;
      }
      case "text": {
        const b = textBox(p);
        return q.x >= b.x && q.x <= b.x + b.w && q.y >= b.y && q.y <= b.y + b.h && (p.hit !== void 0 || !!p.bg);
      }
    }
  }

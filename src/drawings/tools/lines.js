  // TAB "Lines": every line-type tool
import { pts, strokeOf, lineThrough, LINE_F, F, label, hLine, FILL_F, fillOf, lerpPt } from '../core/tool-common.js';
import { measure } from '../core/finance.js';
import { arrowHead } from '../core/math.js';
  /* The two extension flags define one of three geometric domains: segment, one-sided ray or infinite line. */
  const mode = (d2) => d2.style.extL && d2.style.extR ? "line" : d2.style.extL || d2.style.extR ? "ray" : "segment";
  function trendPrims(c, d2) {
    const p = pts(c, d2);
    if (!p) return [];
    const [a, b] = p, m = mode(d2), s = strokeOf(d2.style);
    const out = m === "ray" && d2.style.extL ? lineThrough(c, b, a, "ray", s) : lineThrough(c, a, b, m, s);
    return out;
  }
  /* On-line label: a pill centred on its line at props.labelT (0..1 along the axis, default the middle).
     `drag` is the axis the controller slides the label along (see controller-gestures.js, gesture "label"). */
  const LABEL_MIDDLE = 0.5;
  const lineLabel = (c, d2, a, b, text2) => label(c, lerpPt(a, b, d2.props.labelT ?? LABEL_MIDDLE), text2, d2.style, { anchor: "middle", vAlign: "middle", bg: d2.style.color, drag: { a, b } });
  const trendFields = [...LINE_F, F.extL, F.extR, { key: "props.labels", label: "Show label", type: "bool" }];
  /* Trend labels are derived from the two absolute anchors rather than cached screen coordinates. */
  const trend = {
    type: "trend",
    label: "Trend line",
    group: "lines",
    icon: "trend",
    points: 2,
    hotkey: "Alt+T",
    fields: trendFields,
    props: { labels: false },
    build(c, d2) {
      const out = trendPrims(c, d2), p = pts(c, d2);
      if (p && d2.props.labels) {
        const m = measure(d2.points[0], d2.points[1], c.barSec, c.dec);
        out.push(lineLabel(c, d2, p[0], p[1], m.text));
      }
      return out;
    }
  };
  const arrow = {
    type: "arrow",
    label: "Arrow",
    group: "lines",
    icon: "arrow",
    points: 2,
    fields: LINE_F,
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      const h = arrowHead(p[0], p[1], 8 + d2.style.width * 2);
      return [
        { k: "line", a: p[0], b: p[1], ...strokeOf(d2.style) },
        { k: "poly", pts: h, closed: true, stroke: d2.style.color, w: 1, fill: d2.style.color, fo: 1, hit: "none" }
      ];
    }
  };
  const priceTxt = (c, d2) => c.price(d2.points[0].price);
  const hline = {
    type: "hline",
    label: "Horizontal line",
    group: "lines",
    icon: "hline",
    points: 1,
    hotkey: "Alt+H",
    fields: [
      ...LINE_F,
      F.textColor,
      F.fontSize
    ],
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      const line = hLine(c, p[0].y, null, strokeOf(d2.style));
      const priceLabel = label(c, { x: c.plot.x + c.plot.w - 8, y: p[0].y - 8 }, priceTxt(c, d2), d2.style, { anchor: "end", vAlign: "bottom" });
      return [line, priceLabel];
    }
  };
  const hray = {
    type: "hray",
    label: "Horizontal ray",
    hotkey: "Alt+J",
    group: "lines",
    icon: "hray",
    points: 1,
    fields: [...LINE_F, F.textColor, F.fontSize],
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      const line = hLine(c, p[0].y, p[0].x, strokeOf(d2.style));
      const priceLabel = label(c, { x: c.plot.x + c.plot.w - 8, y: p[0].y - 8 }, priceTxt(c, d2), d2.style, { anchor: "end", vAlign: "bottom" });
      return [line, priceLabel];
    }
  };
  const vline = {
    type: "vline",
    label: "Vertical line",
    group: "lines",
    icon: "vline",
    points: 1,
    hotkey: "Alt+V",
    fields: LINE_F,
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      return [{ k: "line", a: { x: p[0].x, y: c.plot.y }, b: { x: p[0].x, y: c.plot.y + c.plot.h }, ...strokeOf(d2.style) }];
    }
  };
  function vOffset(a, b, p) {
    if (b.x === a.x) return 0;
    return p.y - (a.y + (b.y - a.y) * (p.x - a.x) / (b.x - a.x));
  }
  /* The third anchor offsets a parallel copy of the first segment; offsetting in pixels preserves the drawn channel width on screen. */
  const pchannel = {
    type: "pchannel",
    label: "Parallel channel",
    group: "channels",
    icon: "pchannel",
    points: 3,
    fields: [
      ...FILL_F,
      F.extL,
      F.extR,
      { key: "props.median", label: "Median line", type: "bool" }
    ],
    props: { median: true },
    style: { fillOpacity: 0.1 },
    build(c, d2) {
      const p = pts(c, d2);
      if (!p) return [];
      const [a, b, q] = p, off = vOffset(a, b, q);
      const a2 = { x: a.x, y: a.y + off };
      const far = 1e4, dx = b.x - a.x || 1e-6, k = (b.y - a.y) / dx;
      const L = d2.style.extL ? a.x - far : a.x, R = d2.style.extR ? b.x + far : b.x;
      const at = (base, x) => ({ x, y: base.y + k * (x - base.x) });
      const A = at(a, L), B = at(a, R), A2 = at(a2, L), B2 = at(a2, R);
      const out = [{ k: "poly", pts: [A, B, B2, A2], closed: true, ...fillOf(d2.style), hit: "fill" }];
      const st = strokeOf(d2.style);
      out.push(...lineThrough(c, A, B, "segment", st), ...lineThrough(c, A2, B2, "segment", st));
      if (d2.props.median) out.push(...lineThrough(c, lerpPt(A, A2, 0.5), lerpPt(B, B2, 0.5), "segment", { ...st, dash: "dashed", w: 1 }));
      return out;
    }
  };
  export const LINE_TOOLS = [trend, hline, hray, vline, arrow, pchannel];

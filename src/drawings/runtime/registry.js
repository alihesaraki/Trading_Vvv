  // tool registry: exactly two toolbar tabs.
import { LINE_TOOLS } from '../tools/lines.js';
import { rect, SHAPE_TOOLS } from '../tools/shapes.js';
import { POSITION_TOOLS } from '../tools/position.js';
import { FIB_TOOLS } from '../tools/fib.js';
import { ANNOT_TOOLS } from '../tools/annotations.js';
import { MEASURE_TOOLS } from '../tools/measure.js';
import { VOLUME_PROFILE_TOOLS } from '../tools/volume-profile.js';
  //   "Lines"  = line tools plus Rectangle
  //   "Tools"  = positions first, followed by the remaining tools
  /* Tab composition is explicit here; tool modules define behaviour but do not decide toolbar placement or ordering. */
  const TABS = [
    { group: { id: "lines", label: "Lines", icon: "hline" }, tools: [LINE_TOOLS.find((x) => x.type === "hline"), ...LINE_TOOLS.filter((x) => x.type !== "hline"), rect] },
    { group: { id: "other", label: "Tools", icon: "fibret" }, tools: [...POSITION_TOOLS, ...FIB_TOOLS, ...SHAPE_TOOLS.filter((x) => x.type !== "rect"), ...ANNOT_TOOLS, ...MEASURE_TOOLS, ...VOLUME_PROFILE_TOOLS] }
  ];
  export const TOOLS = TABS.flatMap((t) => t.tools.map((x) => (x.group = t.group.id, x)));
  /* The map is the controller's O(1) lookup by persisted drawing type; type strings are storage identifiers. */
  export const TOOL_MAP = Object.fromEntries(TOOLS.map((t) => [t.type, t]));
  export const GROUPS = TABS.map((t) => t.group);

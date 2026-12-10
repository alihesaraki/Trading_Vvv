/* Fragment lists shared by several test files. Paths are relative to the bundle directory, as in scripts/manifest.mjs. */

/** Everything needed to have the real drawing-tool registry (TOOLS / TOOL_MAP / GROUPS) available. */
export const DRAWING_REGISTRY_FILES = [
  'core/types.js', 'core/math.js', 'core/tool-common.js', 'core/finance.js',
  'tools/lines.js', 'tools/fib.js', 'tools/shapes.js', 'tools/annotations.js', 'tools/position.js', 'tools/measure.js', 'tools/volume-profile.js',
  'runtime/registry.js',
];

/** Shared factory + the RSI maths it smooths with + exactly one concrete module ('sma' | 'ema' | 'smma'). */
export const movingAverageFiles = (moduleName) => [
  'core/kit.js', 'shared/ma-base.js', 'shared/rsi-core.js', `modules/${moduleName}.js`,
];

/** Globals the moving-average code reads at call time (timeframe grid and the symbol table used by value formatting). */
export const movingAverageGlobals = () => ({ tf: '1h', TFMS: { '1h': 3_600_000 }, map: {}, sym: 'TESTUSDT' });

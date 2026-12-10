/* Deterministic OHLCV fixtures. Times are UTC epoch seconds, as everywhere in the app. */

export const ONE_HOUR_SECONDS = 3600;
const DEFAULT_START_TIME = 1_700_000_000;

/** One candle per close; high/low bracket open/close by a fixed spread so every price source is distinct. */
export function candlesFromCloses(closes, { startTime = DEFAULT_START_TIME, stepSeconds = ONE_HOUR_SECONDS, spread = 1, volume = 10 } = {}) {
  return closes.map((close, index) => {
    const open = index === 0 ? close : closes[index - 1];
    return {
      time: startTime + index * stepSeconds,
      open,
      high: Math.max(open, close) + spread,
      low: Math.min(open, close) - spread,
      close,
      v: volume,
    };
  });
}

/** Asserts two number arrays are element-wise equal within a tolerance (indicator maths is floating point). */
export function assertAllClose(assert, actual, expected, tolerance = 1e-9) {
  assert.equal(actual.length, expected.length, `length ${actual.length} !== ${expected.length}`);
  actual.forEach((value, index) => {
    assert.ok(Math.abs(value - expected[index]) <= tolerance, `index ${index}: ${value} !== ${expected[index]} (±${tolerance})`);
  });
}

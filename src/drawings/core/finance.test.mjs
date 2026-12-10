/*
 * Unit tests — drawings/core/finance.js
 *
 * Module under test: long/short position maths (risk, reward, quantity, P&L with fees), the
 * stop-loss/take-profit outcome scan, the measure tool's text, duration formatting and Fibonacci prices.
 * Expected behaviour: results match hand-calculated trading maths; invalid setups (stop on the wrong side
 * of entry) are flagged `valid: false` and never divide by zero.
 * Dependencies: none (the fragment is self-contained). No mocks are used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../../tests/helpers/load-fragments.mjs';

const { context: finance } = loadFragments({ bundle: 'drawings', files: ['core/finance.js'] });
const closeTo = (actual, expected, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} !== ${expected}`);

/** Long: risk 10 per unit, reward 20 per unit; 1% of a 10,000 account = 100 at risk. */
const longSetup = (overrides = {}) =>
  ({ side: 'long', entry: 100, stop: 90, target: 120, account: 10_000, riskPct: 1, leverage: 1, feePct: 0, ...overrides });

test('calcPosition sizes a long so that a stop-out loses exactly the risk amount (no fees)', () => {
  const position = finance.calcPosition(longSetup());
  assert.equal(position.valid, true);
  assert.equal(position.riskAmount, 100);
  assert.equal(position.qty, 10);                 // 100 risk / 10 per unit
  assert.equal(position.rr, 2);
  assert.equal(position.lossAtStop, -100);
  assert.equal(position.profitAtTarget, 200);
  assert.equal(position.notional, 1000);
  assert.equal(position.stopPct, -10);
  assert.equal(position.targetPct, 20);
});

test('calcPosition mirrors the maths for a short', () => {
  const position = finance.calcPosition(longSetup({ side: 'short', stop: 110, target: 80 }));
  assert.equal(position.valid, true);
  assert.equal(position.riskPerUnit, 10);
  assert.equal(position.rewardPerUnit, 20);
  assert.equal(position.qty, 10);
});

test('calcPosition includes fees on entry and exit and sizes down to keep the loss at the risk amount', () => {
  const position = finance.calcPosition(longSetup({ feePct: 0.1 }));
  closeTo(position.lossAtStop, -100, 1e-9);       // fee-aware sizing keeps total stop loss == risk
  assert.ok(position.qty < 10, 'fees reduce the position size');
  closeTo(position.breakevenPct, 0.2);            // entry + exit fee
});

test('calcPosition divides margin by leverage and treats a missing or non-positive leverage as 1x', () => {
  assert.equal(finance.calcPosition(longSetup({ leverage: 10 })).margin, 100);
  assert.equal(finance.calcPosition(longSetup({ leverage: 0 })).margin, 1000);
  assert.equal(finance.calcPosition(longSetup({ leverage: undefined })).margin, 1000);
});

test('calcPosition flags a stop on the wrong side of entry instead of producing a size', () => {
  const position = finance.calcPosition(longSetup({ stop: 105 })); // "stop" above a long entry
  assert.equal(position.valid, false);
  assert.equal(position.qty, 0);
  assert.equal(position.rr, 0);
});

test('positionOutcome reports the first level touched, and stop wins a same-candle tie', () => {
  const bars = [{ low: 95, high: 105 }, { low: 98, high: 125 }];
  assert.equal(finance.positionOutcome('long', 90, 120, bars), 'tp');
  assert.equal(finance.positionOutcome('long', 90, 120, [{ low: 95, high: 105 }]), 'open');
  // One candle spans both levels: the conservative result is the stop.
  assert.equal(finance.positionOutcome('long', 90, 120, [{ low: 85, high: 125 }]), 'sl');
  assert.equal(finance.positionOutcome('short', 110, 80, [{ low: 78, high: 100 }]), 'tp');
});

test('fmtDuration renders days/hours/minutes and always shows at least minutes', () => {
  assert.equal(finance.fmtDuration(0), '0m');
  assert.equal(finance.fmtDuration(90 * 60), '1h 30m');
  assert.equal(finance.fmtDuration(86_400 + 3600), '1d 1h');
  assert.equal(finance.fmtDuration(-3600), '1h', 'direction is shown by the caller, duration is absolute');
});

test('measure produces signed price/percent text, bar count and duration', () => {
  const up = finance.measure({ price: 100, time: 0 }, { price: 110, time: 7200 }, 3600, 2);
  assert.equal(up.priceDiff, 10);
  assert.equal(up.pct, 10);
  assert.equal(up.bars, 2);
  assert.equal(up.text, '+10.00 (+10.00%)  2 bars, 2h');

  const down = finance.measure({ price: 100, time: 0 }, { price: 90, time: 3600 }, 3600, 1);
  assert.ok(down.text.startsWith('\u221210.0 (\u221210.00%)'), 'uses the real minus sign');
});

test('measure does not divide by zero for a zero start price or zero bar length', () => {
  const result = finance.measure({ price: 0, time: 0 }, { price: 5, time: 60 }, 0, 2);
  assert.equal(result.pct, 0);
  assert.equal(result.bars, 0);
});

test('fibPrice interpolates linearly, or geometrically on a log scale', () => {
  assert.equal(finance.fibPrice(100, 200, 0.5), 150);
  assert.equal(finance.fibPrice(100, 200, 0), 200);
  assert.equal(finance.fibPrice(100, 200, 1), 100);
  closeTo(finance.fibPrice(100, 400, 0.5, true), 200); // geometric mean on a log axis
  assert.equal(finance.fibPrice(0, 200, 0.5, true), 100, 'a non-positive anchor falls back to linear');
});

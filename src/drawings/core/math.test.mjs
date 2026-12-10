/*
 * Unit tests — drawings/core/math.js
 *
 * Module under test: geometry and price-text helpers shared by every drawing tool and by hit-testing
 * (distance to segment, line clipping, point-in-polygon, polyline simplification, adaptive price text).
 * Expected behaviour: all functions are pure; they never throw on degenerate input (zero-length segments,
 * non-finite prices) and return a documented neutral value instead (null, "", the endpoint distance).
 * Dependencies: none (this fragment has no globals). No mocks are used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../../tests/helpers/load-fragments.mjs';

const { context: math } = loadFragments({ bundle: 'drawings', files: ['core/math.js'] });
const point = (x, y) => ({ x, y });
const PLOT_AREA = { x: 0, y: 0, w: 10, h: 10 };

test('fmtPrice returns an empty string for non-finite input so labels never show "NaN"', () => {
  assert.equal(math.fmtPrice(NaN), '');
  assert.equal(math.fmtPrice(Infinity), '');
  assert.equal(math.fmtPrice(undefined), '');
});

test('fmtPrice keeps at least the symbol decimals and trims zeros beyond them', () => {
  // [price, symbol decimals, expected text] — each row is one rule of the adaptive-precision table.
  const cases = [
    [1234.5, 2, '1234.50'],        // large price: 2 places are enough
    [100.5, 2, '100.50'],          // 3 wanted, extra zero trimmed back to the symbol's 2
    [2, 2, '2.00'],                // 4 wanted, all extra zeros trimmed, symbol minimum restored
    [1.23456, 2, '1.2346'],        // significant digits beyond the symbol decimals are kept
    [0.5, 2, '0.50'],
    [0.00001234, 2, '0.00001234'], // tiny price: up to 8 places
    [5000, 0, '5000'],             // zero-decimal symbol must not end with "."
  ];
  for (const [price, decimals, expected] of cases) {
    assert.equal(math.fmtPrice(price, decimals), expected, `fmtPrice(${price}, ${decimals})`);
  }
});

test('fmtPrice clamps an absurd decimals argument to 8 places', () => {
  assert.equal(math.fmtPrice(1.5, 20), '1.50000000');
});

test('distToSegment measures to the nearest point of the segment, not of the infinite line', () => {
  const from = point(0, 0), to = point(2, 0);
  assert.equal(math.distToSegment(point(1, 1), from, to), 1);   // perpendicular foot inside the segment
  assert.equal(math.distToSegment(point(3, 0), from, to), 1);   // beyond the end: distance to the endpoint
  assert.equal(math.distToSegment(point(3, 4), from, from), 5); // zero-length segment degrades to point distance
});

test('clipLine clips to the plot area according to the extension mode', () => {
  const left = point(-5, 5), right = point(5, 5);
  // "line" extends both ways, "segment" stops at the second anchor.
  assert.deepEqual(toHostValue(math.clipLine(left, right, PLOT_AREA, 'line')), [point(0, 5), point(10, 5)]);
  assert.deepEqual(toHostValue(math.clipLine(left, right, PLOT_AREA, 'segment')), [point(0, 5), point(5, 5)]);
  // a ray starting inside the area runs to the far edge only
  assert.deepEqual(toHostValue(math.clipLine(point(5, 5), point(7, 5), PLOT_AREA, 'ray')), [point(5, 5), point(10, 5)]);
});

test('clipLine returns null when nothing is visible or the line is degenerate', () => {
  assert.equal(math.clipLine(point(-5, -5), point(-1, -5), PLOT_AREA, 'segment'), null); // entirely outside
  assert.equal(math.clipLine(point(0, -5), point(10, -5), PLOT_AREA, 'line'), null);     // parallel and above
  assert.equal(math.clipLine(point(3, 3), point(3, 3), PLOT_AREA, 'line'), null);        // zero length
});

test('pointInPolygon distinguishes inside from outside for a convex square', () => {
  const square = [point(0, 0), point(4, 0), point(4, 4), point(0, 4)];
  assert.equal(math.pointInPolygon(point(2, 2), square), true);
  assert.equal(math.pointInPolygon(point(5, 2), square), false);
});

test('normRect normalises any two corners into a positive-size rectangle', () => {
  assert.deepEqual(toHostValue(math.normRect(point(5, 1), point(2, 7))), { x: 2, y: 1, w: 3, h: 6 });
});

test('distToPolyline only counts the closing edge when the polyline is closed', () => {
  const path = [point(0, 0), point(10, 0), point(10, 10)];
  const probe = point(0, 5);
  assert.equal(math.distToPolyline(probe, path), 5);
  assert.ok(Math.abs(math.distToPolyline(probe, path, true) - 5 / Math.SQRT2) < 1e-12);
});

test('simplify drops points within epsilon of the chord and keeps real corners', () => {
  const straight = [point(0, 0), point(1, 0), point(2, 0), point(3, 0)];
  assert.deepEqual(toHostValue(math.simplify(straight, 0.1)), [point(0, 0), point(3, 0)]);

  const spike = [point(0, 0), point(1, 5), point(2, 0)];
  assert.equal(math.simplify(spike, 1).length, 3);

  const tooShort = [point(0, 0), point(1, 1)];
  const copy = math.simplify(tooShort, 1);
  assert.deepEqual(toHostValue(copy), tooShort);
  assert.notEqual(copy, tooShort, 'must return a copy, callers mutate the result');
});

test('arrowHead returns the tip plus two symmetric barbs', () => {
  const tip = point(10, 0);
  const [first, left, right] = math.arrowHead(point(0, 0), tip, 2);
  assert.deepEqual(toHostValue(first), tip);
  assert.ok(left.x < tip.x && right.x < tip.x, 'barbs trail behind the tip');
  assert.ok(Math.abs(left.x - right.x) < 1e-12 && Math.abs(left.y + right.y) < 1e-12, 'barbs mirror each other');
});

/*
 * Unit tests — drawings/ui/wall-time.js
 *
 * Module under test: conversion between UTC epoch seconds and the wall clock of the *currently selected*
 * chart time zone (the app-wide global `TZ`), used by the drawing settings panel's date/time inputs.
 * Expected behaviour: `fromWall(toWall(t)) === t` in every zone, including across daylight-saving changes;
 * switching `TZ` at runtime takes effect immediately; bad input yields NaN instead of throwing.
 * Dependencies: the global `TZ` (owned by app/core/time-format.js). It is replaced here by a plain string
 * global because loading the real owner would drag in storage and DOM stubs this module does not need.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../../tests/helpers/load-fragments.mjs';

let selectedZone = 'UTC';
const { context: wallTime } = loadFragments({ bundle: 'drawings', files: ['ui/wall-time.js'], globals: { currentTimeZone: () => selectedZone } });
const useZone = (zone) => { selectedZone = zone; };

const NEW_YEAR_2024_UTC = Date.UTC(2024, 0, 1) / 1000;

test('toWall renders the chart zone wall clock, not the machine zone', () => {
  useZone('UTC');
  assert.equal(wallTime.toWall(NEW_YEAR_2024_UTC), '2024-01-01T00:00:00');
  useZone('Asia/Tehran'); // UTC+03:30, no daylight saving since 2022
  assert.equal(wallTime.toWall(NEW_YEAR_2024_UTC), '2024-01-01T03:30:00');
});

test('fromWall is the inverse of toWall, with or without seconds', () => {
  useZone('Asia/Tehran');
  assert.equal(wallTime.fromWall('2024-01-01T03:30:00'), NEW_YEAR_2024_UTC);
  assert.equal(wallTime.fromWall('2024-01-01T03:30'), NEW_YEAR_2024_UTC);
});

test('daylight saving is resolved for the date in question (America/New_York)', () => {
  useZone('America/New_York');
  assert.equal(wallTime.fromWall('2024-01-15T12:00:00'), Date.UTC(2024, 0, 15, 17) / 1000, 'EST is UTC-5');
  assert.equal(wallTime.fromWall('2024-07-01T12:00:00'), Date.UTC(2024, 6, 1, 16) / 1000, 'EDT is UTC-4');
  // 2024-03-10 07:00 UTC is the instant the clocks jump from 02:00 EST to 03:00 EDT.
  assert.equal(wallTime.toWall(Date.UTC(2024, 2, 10, 7) / 1000), '2024-03-10T03:00:00');
});

test('round-trips across a spread of instants in several zones', () => {
  for (const zone of ['UTC', 'Europe/Berlin', 'America/New_York', 'Australia/Sydney', 'Asia/Kolkata']) {
    useZone(zone);
    for (let offsetDays = 0; offsetDays < 400; offsetDays += 37) {
      const instant = NEW_YEAR_2024_UTC + offsetDays * 86_400 + 12_345;
      assert.equal(wallTime.fromWall(wallTime.toWall(instant)), instant, `${zone} +${offsetDays}d`);
    }
  }
});

test('changing the zone at runtime is honoured immediately (nothing is cached per instant)', () => {
  useZone('UTC');
  const utcText = wallTime.toWall(NEW_YEAR_2024_UTC);
  useZone('Asia/Tokyo');
  assert.notEqual(wallTime.toWall(NEW_YEAR_2024_UTC), utcText);
  assert.equal(wallTime.toWall(NEW_YEAR_2024_UTC), '2024-01-01T09:00:00');
});

test('fromWall returns NaN for malformed text and an unset zone falls back to UTC', () => {
  useZone('UTC');
  for (const bad of ['', null, undefined, '2024-13-01', '2024-01-01 00:00', 'garbage']) {
    assert.ok(Number.isNaN(wallTime.fromWall(bad)), String(bad));
  }
  wallTime.TZ = undefined;
  assert.equal(wallTime.toWall(NEW_YEAR_2024_UTC), '2024-01-01T00:00:00');
});

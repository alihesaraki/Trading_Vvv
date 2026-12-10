import { currentTimeZone } from '../../core/time-format.js';
  // wall-time: conversion between epoch seconds and the chart's wall clock in the CURRENT chart time zone
  // (global TZ from src/core/time-format.js; it can change at runtime, so nothing here is cached per zone name)
  export const tzName = () => currentTimeZone();
  /* Intl formatters are cached per zone; the current zone is read on each call because Settings can change it live. */
  const wallFmts = {};
  const wallFmt = () => {
    const zone = tzName();
    return wallFmts[zone] ??= new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  };
  const wallParts = (t) => { const o = {}; for (const x of wallFmt().formatToParts(new Date(t * 1e3))) o[x.type] = x.value; return o; };
  /* epoch seconds -> "YYYY-MM-DDTHH:MM:SS" wall clock in the chart time zone */
  export const toWall = (t) => { const o = wallParts(t); return `${o.year}-${o.month}-${o.day}T${o.hour}:${o.minute}:${o.second}`; };
  /* wall clock string -> epoch seconds (two passes so DST offsets are resolved for that date) */
  /* Resolve wall time back to an instant by correcting the UTC guess against the zone twice, including DST offset changes. */
  export const fromWall = (str) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(str || "");
    if (!m) return NaN;
    const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) / 1e3;
    let t = asUtc;
    for (let k = 0; k < 2; k++) { const o = wallParts(t); t += asUtc - Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour, +o.minute, +o.second) / 1e3; }
    return t;
  };

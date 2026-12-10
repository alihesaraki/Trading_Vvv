# Performance baseline

After `npm run build`, `npm run perf:assets` reports actual minified JS/CSS bytes and gzip level-9 deltas against `perf-baseline.json`. This excludes vendor code, images and maps. Update intentionally with `node scripts/perf-assets.mjs --record`. Private external maps in `dist/min/*.map` describe the matching `dist/min` files (not post-processed `_site` assets). In DevTools, attach the matching map manually when serving the project root.

## Runtime comparison (manual, not a recorded benchmark)

Use the same browser, refresh rate, zoom, hardware, dataset and drawing count for both builds. With the tab visible, run the snippet in DevTools and pan continuously for ten seconds. Repeat with four panes. Save each result with browser/device and layout; compare median runs. Frame gaps include compositor scheduling and other tab work, not just JS. For attribution record a Performance trace over the same interaction. For retained memory, compare heap snapshots after repeated open/close cycles, garbage collecting before each snapshot; inspect detached frame and drawing-controller retaining paths.

```js
(() => {
  const gaps = []; let start, previous;
  function sample(now) {
    if (document.hidden) return console.warn('Discard hidden-tab sample');
    start ??= now;
    if (previous != null) gaps.push(now - previous);
    previous = now;
    if (now - start < 10000) return requestAnimationFrame(sample);
    gaps.sort((a,b)=>a-b);
    console.log({frames:gaps.length, elapsedMs:now-start, p95GapMs:gaps[Math.ceil(gaps.length*.95)-1], gapsOver50ms:gaps.filter(n=>n>50).length});
  }
  requestAnimationFrame(sample);
})();
```

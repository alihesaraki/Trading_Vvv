/*
 * Unit tests — drawings/runtime/store.js (DrawingStore, makeDrawing, validDrawing)
 *
 * Module under test: the per-symbol list of drawings with persistence ("dr:v1:<SYMBOL>"), undo/redo,
 * copy/paste, z-order and per-tool remembered styles.
 * Expected behaviour: stored data is untrusted (invalid entries are dropped on load); every user-visible
 * mutation is one undo step; a drag (begin/touch/end) is one step; undo history is bounded; nothing is
 * written without a symbol.
 * Dependencies: tool registry (real, loaded in production order). Mock: `storage` is an in-memory object with
 * the same get(key, default)/set(key, value) shape as the app's `store` wrapper, so no browser storage is used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../../tests/helpers/load-fragments.mjs';
import { DRAWING_REGISTRY_FILES } from '../../../tests/helpers/fragment-sets.mjs';

const { context: drawings } = loadFragments({ bundle: 'drawings', files: [...DRAWING_REGISTRY_FILES, 'runtime/store.js'] });

function createMemoryStorage(initial = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    get: (key, fallback) => (entries.has(key) ? JSON.parse(JSON.stringify(entries.get(key))) : fallback),
    set: (key, value) => { entries.set(key, JSON.parse(JSON.stringify(value))); return true; },
    has: (key) => entries.has(key),
  };
}

const trendPoints = () => [{ time: 100, price: 10 }, { time: 200, price: 20 }];
const newTrend = (defaults) => drawings.makeDrawing('trend', trendPoints(), defaults);

function createLoadedStore({ limit, initial } = {}) {
  const storage = createMemoryStorage(initial);
  const store = new drawings.DrawingStore(storage, limit);
  store.load('BTCUSDT');
  return { store, storage };
}

test('makeDrawing layers styles: base defaults < tool style < caller defaults, and copies its inputs', () => {
  const points = trendPoints();
  const drawing = drawings.makeDrawing('trend', points, { style: { color: '#ff0000' } });
  assert.equal(drawing.style.color, '#ff0000');
  assert.equal(drawing.style.width, drawings.DEFAULT_STYLE.width);
  assert.equal(drawing.type, 'trend');
  assert.equal(drawing.locked, false);
  assert.equal(drawing.hidden, false);
  points[0].price = 999;
  assert.equal(drawing.points[0].price, 10, 'later edits to the caller array must not leak into the drawing');
});

test('makeDrawing gives every drawing a distinct id', () => {
  const ids = new Set(Array.from({ length: 50 }, () => newTrend().id));
  assert.equal(ids.size, 50);
});

test('validDrawing accepts well-formed drawings and rejects unknown tools or non-finite anchors', () => {
  const valid = newTrend();
  assert.ok(drawings.validDrawing(valid));
  assert.ok(!drawings.validDrawing({ ...valid, type: 'does-not-exist' }));
  assert.ok(!drawings.validDrawing({ ...valid, id: 7 }));
  assert.ok(!drawings.validDrawing({ ...valid, points: [{ time: NaN, price: 1 }] }));
  assert.ok(!drawings.validDrawing({ ...valid, points: [{ time: 1, price: Infinity }] }));
  assert.ok(!drawings.validDrawing({ ...valid, style: undefined }));
  assert.ok(!drawings.validDrawing(null));
});

test('load drops invalid stored entries and tolerates a non-array value', () => {
  const stored = [newTrend(), { type: 'trend', id: 'x', points: 'nope', style: {}, props: {} }, null];
  const { store } = createLoadedStore({ initial: { 'dr:v1:BTCUSDT': stored } });
  assert.equal(store.items.length, 1);

  const { store: tolerant } = createLoadedStore({ initial: { 'dr:v1:BTCUSDT': { not: 'an array' } } });
  assert.deepEqual(toHostValue([...tolerant.items]), []);
});

test('load resets history so undo can never cross symbols', () => {
  const { store } = createLoadedStore();
  store.add(newTrend());
  assert.equal(store.canUndo(), true);
  store.load('ETHUSDT');
  assert.equal(store.canUndo(), false);
  assert.equal(store.canRedo(), false);
});

test('add persists under the versioned per-symbol key and stacks z-order upward', () => {
  const { store, storage } = createLoadedStore();
  const first = store.add(newTrend());
  const second = store.add(newTrend());
  assert.ok(second.z > first.z);
  assert.ok(storage.has('dr:v1:BTCUSDT'));
  assert.equal(storage.get('dr:v1:BTCUSDT', []).length, 2);
});

test('nothing is written before a symbol is loaded', () => {
  const storage = createMemoryStorage();
  const store = new drawings.DrawingStore(storage);
  store.add(newTrend());
  assert.equal(storage.has('dr:v1:'), false);
});

test('undo and redo restore the exact previous lists; a new change clears redo', () => {
  const { store } = createLoadedStore();
  const drawing = store.add(newTrend());
  assert.equal(store.doUndo(), true);
  assert.equal(store.items.length, 0);
  assert.equal(store.canRedo(), true);
  assert.equal(store.doRedo(), true);
  assert.equal(store.items[0].id, drawing.id);

  store.doUndo();
  store.add(newTrend());
  assert.equal(store.canRedo(), false);
  assert.equal(store.doUndo() && store.doUndo(), false, 'cannot undo past the beginning');
});

test('a mutation that changes nothing adds no undo step', () => {
  const { store } = createLoadedStore();
  const drawing = store.add(newTrend());
  store.doUndo();
  store.doRedo();
  const undoDepth = store.undo.length;
  store.update(drawing.id, () => {});
  store.update('missing-id', () => { throw new Error('must not run for unknown ids'); });
  assert.equal(store.undo.length, undoDepth);
});

test('a drag (begin / touch... / end) is exactly one undo step and persists while dragging', () => {
  const { store, storage } = createLoadedStore();
  const drawing = store.add(newTrend());
  const undoDepth = store.undo.length;

  store.begin();
  for (const price of [11, 12, 13]) {
    store.get(drawing.id).points[0].price = price;
    store.touch();
  }
  assert.equal(storage.get('dr:v1:BTCUSDT', [])[0].points[0].price, 10, 'mouse moves do not hit storage one by one');
  store.flush();
  assert.equal(storage.get('dr:v1:BTCUSDT', [])[0].points[0].price, 13, 'flush persists the last live change');
  store.end();

  assert.equal(store.undo.length, undoDepth + 1);
  store.doUndo();
  assert.equal(store.get(drawing.id).points[0].price, 10);
});

test('undo history is bounded by the limit and drops the oldest step', () => {
  const { store } = createLoadedStore({ limit: 2 });
  for (let i = 0; i < 5; i++) store.add(newTrend());
  assert.equal(store.undo.length, 2);
});

test('remove and clear(predicate) delete only what they are told to', () => {
  const { store } = createLoadedStore();
  const keep = store.add(newTrend());
  const drop = store.add(newTrend());
  const hline = store.add(drawings.makeDrawing('hline', [{ time: 1, price: 1 }]));
  store.remove([drop.id]);
  assert.deepEqual(toHostValue(store.items.map(d => d.id)), [keep.id, hline.id]);
  store.clear(d => d.type === 'hline');
  assert.deepEqual(toHostValue(store.items.map(d => d.id)), [keep.id]);
  store.clear();
  assert.equal(store.items.length, 0);
});

test('duplicate and paste copy with an offset, new ids, unlocked and on top', () => {
  const { store } = createLoadedStore();
  const original = store.add(newTrend());
  store.update(original.id, d => { d.locked = true; });

  const [copy] = store.duplicate([original.id], 50, 5);
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.locked, false);
  assert.deepEqual(toHostValue(copy.points.map(p => [p.time, p.price])), [[150, 15], [250, 25]]);
  assert.ok(copy.z > original.z);

  assert.equal(store.copy([original.id, 'missing']), 1);
  const [pasted] = store.paste(-100, 0);
  assert.deepEqual(toHostValue(pasted.points.map(p => p.time)), [0, 100]);
  assert.equal(original.points[0].time, 100, 'the source drawing is untouched');
});

test('bringToFront / sendToBack move a drawing past every other z value', () => {
  const { store } = createLoadedStore();
  const a = store.add(newTrend()), b = store.add(newTrend());
  store.sendToBack(b.id);
  assert.ok(store.get(b.id).z < store.get(a.id).z);
  store.bringToFront(b.id);
  assert.ok(store.get(b.id).z > store.get(a.id).z);
  assert.deepEqual(toHostValue(store.sorted().map(d => d.id)), [a.id, b.id]);
});

test('subscribers are notified on change and can unsubscribe', () => {
  const { store } = createLoadedStore();
  let calls = 0;
  const unsubscribe = store.on(() => { calls++; });
  store.add(newTrend());
  assert.ok(calls >= 1);
  const seen = calls;
  unsubscribe();
  store.add(newTrend());
  assert.equal(calls, seen);
});

test('remembered tool defaults never carry the text of one drawing, and bad stored values are ignored', () => {
  const { store, storage } = createLoadedStore();
  const drawing = drawings.makeDrawing('text', [{ time: 1, price: 1 }]);
  drawing.props.text = 'secret note';
  drawing.style.color = '#00ff00';
  store.saveToolDefaults(drawing);

  const defaults = store.toolDefaults('text');
  assert.equal(defaults.style.color, '#00ff00');
  assert.equal('text' in defaults.props, false);

  storage.set('dr:def:text', ['not', 'an', 'object']);
  assert.deepEqual(toHostValue({ ...store.toolDefaults('text') }), {});
  assert.deepEqual(toHostValue({ ...store.toolDefaults('unknown-tool') }), {});
});

test('resetTool restores tool defaults but keeps geometry and the drawing text', () => {
  const { store, storage } = createLoadedStore();
  const drawing = store.add(drawings.makeDrawing('text', [{ time: 1, price: 1 }]));
  store.update(drawing.id, d => { d.props.text = 'keep me'; d.style.color = '#123456'; });
  store.resetTool(store.get(drawing.id));
  const after = store.get(drawing.id);
  assert.equal(after.style.color, drawings.DEFAULT_STYLE.color);
  assert.equal(after.props.text, 'keep me');
  assert.deepEqual(toHostValue(after.points), [{ time: 1, price: 1 }]);
  assert.equal(storage.get('dr:def:text', 'unset'), null);
});

test('load drops drawings with unsafe ids or markup-bearing style values', () => {
  const good = newTrend();
  const badId = { ...newTrend(), id: 'x" onload="1' };
  const badStyle = newTrend(); badStyle.style.color = '"><script>';
  const { store } = createLoadedStore({ initial: { 'dr:v1:BTCUSDT': [good, badId, badStyle] } });
  assert.deepEqual(store.items.map((d) => d.id), [good.id]);
});

test('save reports a storage failure once and returns false', () => {
  const storage = { get: (k, f) => f, set: () => false };
  const store = new drawings.DrawingStore(storage); store.load('BTCUSDT');
  const events = []; store.on((e) => e && e.saveFailed && events.push(e));
  assert.equal(store.save(), false); store.save();
  assert.equal(events.length, 1);
});

test('a drag writes to storage once, on end(), however many moves it has', () => {
  const { store, storage } = createLoadedStore();
  const drawing = store.add(newTrend());
  let writes = 0;
  const set = storage.set.bind(storage);
  storage.set = (...a) => { writes++; return set(...a); };
  store.begin();
  for (let i = 0; i < 50; i++) { store.get(drawing.id).points[0].price = i; store.touch(); }
  assert.equal(writes, 0);
  store.end();
  assert.equal(writes, 1);
  assert.equal(storage.get('dr:v1:BTCUSDT', [])[0].points[0].price, 49);
  store.cancelSave();
});

test('switching symbol flushes a pending live change under the old symbol', () => {
  const { store, storage } = createLoadedStore();
  const drawing = store.add(newTrend());
  store.get(drawing.id).points[0].price = 77;
  store.touch();
  store.load('ETHUSDT');
  assert.equal(storage.get('dr:v1:BTCUSDT', [])[0].points[0].price, 77);
  store.cancelSave();
});

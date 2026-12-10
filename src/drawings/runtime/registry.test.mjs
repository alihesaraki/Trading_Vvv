/*
 * Unit tests — drawings/runtime/registry.js (+ the tool definitions it aggregates)
 *
 * Module under test: the tool registry that builds TABS / TOOLS / TOOL_MAP / GROUPS from the tool families
 * in drawings/tools/*.js.
 * Expected behaviour: every tool is registered exactly once, belongs to one of the two toolbar groups, and has
 * the fields the controller and toolbar rely on. These are contract checks: a new tool that forgets a field or
 * reuses a type / hotkey fails here instead of silently misbehaving in the browser.
 * Dependencies: all tool fragments and drawings/core/*, loaded for real in production order (no mocks).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments, toHostValue } from '../../../tests/helpers/load-fragments.mjs';
import { DRAWING_REGISTRY_FILES } from '../../../tests/helpers/fragment-sets.mjs';

const { context: registry } = loadFragments({ bundle: 'drawings', files: DRAWING_REGISTRY_FILES });
const tools = [...registry.TOOLS];

test('every tool is registered exactly once (no duplicate type reaches TOOL_MAP)', () => {
  const types = tools.map(tool => tool.type);
  assert.equal(new Set(types).size, types.length, `duplicate types: ${types.join(', ')}`);
  assert.equal(Object.keys(registry.TOOL_MAP).length, tools.length);
});

test('the toolbar has exactly the two documented groups and every tool belongs to one', () => {
  assert.deepEqual(toHostValue([...registry.GROUPS].map(group => group.id)), ['lines', 'other']);
  const groupIds = new Set([...registry.GROUPS].map(group => group.id));
  for (const tool of tools) assert.ok(groupIds.has(tool.group), `${tool.type} has group "${tool.group}"`);
});

test('every tool provides what the controller and toolbar read', () => {
  for (const tool of tools) {
    assert.equal(typeof tool.type, 'string', 'type');
    assert.ok(tool.label, `${tool.type}: label`);
    assert.ok(tool.icon, `${tool.type}: icon`);
    // `points` is a fixed anchor count, or "free" (brush) / "multi" (open-ended); the latter two may set minPoints.
    const fixedCount = Number.isInteger(tool.points) && tool.points >= 1;
    const openEnded = ['free', 'multi'].includes(tool.points) && (tool.minPoints === undefined || Number.isInteger(tool.minPoints));
    assert.ok(fixedCount || openEnded, `${tool.type}: points = ${JSON.stringify(tool.points)}`);
    assert.equal(typeof tool.build, 'function', `${tool.type}: build()`);
    assert.ok(Array.isArray(tool.fields), `${tool.type}: fields`);
  }
});

test('settings fields use unique keys per tool so the settings panel binds each input once', () => {
  for (const tool of tools) {
    const keys = tool.fields.map(field => field.key);
    assert.equal(new Set(keys).size, keys.length, `${tool.type}: ${keys.join(', ')}`);
  }
});

test('keyboard shortcuts are unique across tools', () => {
  const hotkeys = tools.filter(tool => tool.hotkey).map(tool => tool.hotkey);
  assert.equal(new Set(hotkeys).size, hotkeys.length, `duplicate hotkeys: ${hotkeys.join(', ')}`);
});

test('tools that alerts can bind to are registered drawing types', () => {
  // alert-conditions.js (DRAWING_ALERT_TYPES) and the tool registry are maintained separately; keep them in sync.
  for (const type of ['hline', 'hray', 'trend', 'vline', 'rect', 'pchannel']) assert.ok(registry.TOOL_MAP[type], type);
});

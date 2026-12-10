/*
 * Integration test — module boundary rules
 *
 * Why: these were the architecture's loosest couplings (exchange details spread across UI/chart code, direct reach into
 * iframe windows, the stream layer calling the alert engine by name). Once moved behind one module each, a test keeps them there.
 * Expected behaviour, for code (comments are ignored) under src:
 *   1. Binance REST paths and stream suffixes appear only in core/exchange.js.
 *   2. `parent.` / `contentWindow` appear only in multichart/pane-bridge.js.
 *   3. data/websocket.js never names the alert engine; it talks through APP_EVENTS.
 *   4. The drawings bundle never calls the alert engine by a bare global name; it goes through window.* facades.
 * Dependencies: file system only (read-only).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const sourceRoot = new URL('../../src/', import.meta.url);
const sourceFiles = [];
const walk = (relative) => {
  for (const entry of readdirSync(new URL(relative, sourceRoot), { withFileTypes: true })) {
    if (entry.isDirectory()) walk(`${relative}${entry.name}/`);
    else if (entry.name.endsWith('.js')) sourceFiles.push(relative + entry.name);
  }
};
walk('');

/* Lines of one file with comments removed (block comments keep their line breaks so numbers stay right; a `//` inside a string such as https:// is kept) */
const codeLines = (file) => readFileSync(new URL(file, sourceRoot), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
  .replace(/(^|\s)\/\/.*$/gm, '$1')
  .split('\n')
  .map((text, index) => ({ text, number: index + 1 }));

function offendersOf(pattern, { allowedFiles = [], onlyFiles = sourceFiles } = {}) {
  return onlyFiles.filter((file) => !allowedFiles.includes(file)).flatMap((file) =>
    codeLines(file).filter(({ text }) => pattern.test(text)).map(({ text, number }) => `${file}:${number}: ${text.trim().slice(0, 100)}`));
}

test('Binance REST paths and stream suffixes live only in the exchange adapter', () => {
  const offenders = offendersOf(/\/fapi\/|@aggTrade|@miniTicker|@kline_|!contractInfo/, { allowedFiles: ['core/exchange.js'] });
  assert.deepEqual(offenders, [], `Use EXCHANGE.* instead:\n${offenders.join('\n')}`);
});

test('the iframe boundary (parent / contentWindow) is crossed only by the pane bridge', () => {
  const offenders = offendersOf(/(?<![\w.])parent\.[A-Za-z]|\bcontentWindow\b|\bw\.parent\b|\bwindow\.parent\b/, { allowedFiles: ['multichart/pane-bridge.js'] });
  assert.deepEqual(offenders, [], `Use PaneBridge.host() / PaneBridge.windowOf() instead:\n${offenders.join('\n')}`);
});

test('the websocket layer publishes events and never names the alert engine', () => {
  const offenders = offendersOf(/\b(checkAlerts|checkSymbolIndicatorAlerts|alertSymbols|alertIsLeader|indicatorAlertStreams|activeAlerts|primeIndicatorAlert|resetIndicatorAlertData)\b/, { onlyFiles: ['data/websocket.js'] });
  assert.deepEqual(offenders, [], `Publish through appEvents / APP_EVENTS instead:\n${offenders.join('\n')}`);
});

test('the alert engine reaches the stream layer only through events (no typeof syncWS guards)', () => {
  const offenders = offendersOf(/\bsyncWS\b/, { onlyFiles: ['alerts/alert-state.js', 'alerts/alert-log.js', 'alerts/alert-normalize.js', 'alerts/alert-indicator.js', 'alerts/alert-actions.js', 'alerts/alert-eval.js', 'alerts/alert-storage.js', 'alerts/alert-conditions.js', 'alerts/alert-leader.js'] });
  assert.deepEqual(offenders, [], `Emit APP_EVENTS.STREAMS_CHANGED instead:\n${offenders.join('\n')}`);
});

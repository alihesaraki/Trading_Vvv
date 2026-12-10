/*
 * Unit tests — app/data/market-caps.js (CoinGecko market-cap ranking)
 * Expected: parse keeps the largest cap per ticker, 1000-prefixed Binance coins map to CoinGecko tickers,
 * sorting puts bigger caps first and coins without a cap after them (by volume).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';
import { createAppGlobals, createFakeLocalStorage } from '../../tests/helpers/browser-stubs.mjs';

function load() {
  const { globals } = createAppGlobals({ storage: createFakeLocalStorage() });
  return loadFragments({ bundle: 'app', files: ['core/bootstrap.js', 'data/market-caps.js'], globals: { ...globals, PANE: false, all: [] },
    expose: ['mcapParse', 'mcapBase', 'byCapDesc', 'bySymbolCap'] }).exposed;
}

test('mcapParse keeps the largest cap and ignores junk', () => {
  const { mcapParse } = load();
  const m = mcapParse([[{ symbol: 'btc', market_cap: 5 }, { symbol: 'eth', market_cap: 0 }, null], [{ symbol: 'BTC', market_cap: 9 }], 'x']);
  assert.deepEqual({ ...m }, { BTC: 9 });
});
test('mcapBase strips the 1000 multiplier', () => {
  const { mcapBase } = load();
  assert.equal(mcapBase('1000PEPE'), 'PEPE');
  assert.equal(mcapBase('1INCH'), '1INCH');
});
test('byCapDesc orders by cap, then volume', () => {
  const { byCapDesc } = load();
  const a = [{ s: 'A', mc: 1, qv: 9 }, { s: 'B', mc: 5, qv: 1 }, { s: 'C', qv: 7 }, { s: 'D', qv: 2 }];
  a.sort(byCapDesc);
  assert.deepEqual(a.map(x => x.s), ['B', 'A', 'C', 'D']);
});
test('bySymbolCap: cap order in both directions, coins without a cap always last', () => {
  const { bySymbolCap } = load();
  const mk = () => [{ s: 'A', mc: 1, qv: 9 }, { s: 'B', mc: 5, qv: 1 }, { s: 'C', qv: 7 }, { s: 'D', qv: 2 }];
  assert.deepEqual(mk().sort((x, y) => bySymbolCap(x, y, -1)).map(x => x.s), ['B', 'A', 'C', 'D']);
  assert.deepEqual(mk().sort((x, y) => bySymbolCap(x, y, 1)).map(x => x.s), ['A', 'B', 'C', 'D']);
});

/*
 * Unit tests — app/core/exchange.js
 *
 * Module under test: the Binance adapter (`EXCHANGE`) — the one place that builds REST URLs, stream names and unwraps
 * combined-stream frames.
 * Expected behaviour: klines URLs keep the exact historical shape (parameter order symbol, interval, [startTime], limit,
 * [endTime]) with the symbol and interval percent-encoded; stream names are lower-case symbols plus the Binance suffix;
 * `parseFrame` returns the `data` object or null for malformed / empty frames and never throws.
 * Dependencies: none beyond the host constant `API`. Mocks: `API` is a fixed test host.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';

const HOST = 'https://example.test';
const { exposed } = loadFragments({ bundle: 'app', files: ['core/exchange.js'], globals: { API: HOST }, expose: ['EXCHANGE'] });
const EXCHANGE = exposed.EXCHANGE;

test('klinesUrl: latest candles only (symbol, interval, limit)', () => {
  assert.equal(EXCHANGE.klinesUrl({ symbol: 'BTCUSDT', interval: '1h', limit: 500 }), `${HOST}/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=500`);
});

test('klinesUrl: paging backwards puts endTime last, paging forwards puts startTime before limit', () => {
  assert.equal(EXCHANGE.klinesUrl({ symbol: 'ETHUSDT', interval: '1d', limit: 1500, endTime: 1700000000000 }),
    `${HOST}/fapi/v1/klines?symbol=ETHUSDT&interval=1d&limit=1500&endTime=1700000000000`);
  assert.equal(EXCHANGE.klinesUrl({ symbol: 'ETHUSDT', interval: '1m', limit: 1000, startTime: 1700000000000 }),
    `${HOST}/fapi/v1/klines?symbol=ETHUSDT&interval=1m&startTime=1700000000000&limit=1000`);
});

test('klinesUrl: a startTime or endTime of 0 is kept, only null / undefined are omitted', () => {
  assert.match(EXCHANGE.klinesUrl({ symbol: 'A', interval: '1h', limit: 1, startTime: 0 }), /&startTime=0&limit=1$/);
  assert.doesNotMatch(EXCHANGE.klinesUrl({ symbol: 'A', interval: '1h', limit: 1, startTime: null, endTime: undefined }), /Time=/);
});

test('klinesUrl: symbols with characters that are unsafe in a URL are percent-encoded', () => {
  assert.match(EXCHANGE.klinesUrl({ symbol: '币安人生USDT', interval: '1h', limit: 1 }), /symbol=%E5%B8%81%E5%AE%89%E4%BA%BA%E7%94%9FUSDT&/);
  assert.match(EXCHANGE.klinesUrl({ symbol: 'A&B=C', interval: '1h', limit: 1 }), /symbol=A%26B%3DC&/);
});

test('ticker24hUrl points at the 24h ticker list', () => {
  assert.equal(EXCHANGE.ticker24hUrl(), `${HOST}/fapi/v1/ticker/24hr`);
});

test('stream names are lower-case and carry the Binance suffix', () => {
  assert.equal(EXCHANGE.stream.aggTrade('BTCUSDT'), 'btcusdt@aggTrade');
  assert.equal(EXCHANGE.stream.miniTicker('ETHUSDT'), 'ethusdt@miniTicker');
  assert.equal(EXCHANGE.stream.kline('SOLUSDT', '15m'), 'solusdt@kline_15m');
  assert.equal(EXCHANGE.stream.contractInfo, '!contractInfo');
});

test('parseFrame unwraps the combined-stream envelope', () => {
  const data = EXCHANGE.parseFrame('{"stream":"btcusdt@aggTrade","data":{"e":"aggTrade","s":"BTCUSDT","p":"100.5"}}');
  assert.deepEqual(JSON.parse(JSON.stringify(data)), { e: 'aggTrade', s: 'BTCUSDT', p: '100.5' });
});

test('parseFrame returns null for malformed, empty or data-less frames and never throws', () => {
  for (const frame of ['{not json', '', 'null', '{"stream":"x"}', '{"data":null}', undefined]) {
    assert.equal(EXCHANGE.parseFrame(frame), null, `frame: ${String(frame)}`);
  }
});

test('the adapter is frozen so no feature can patch an endpoint at runtime', () => {
  assert.equal(Object.isFrozen(EXCHANGE), true);
  assert.equal(Object.isFrozen(EXCHANGE.stream), true);
});

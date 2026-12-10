/* Unit tests — alerts/alert-indicator.js: which klines may fire an indicator alert. Only the outside world is replaced (exchange history,
   the indicator engine, the alert store); the close-candle rule, the registry lookup and the once-per-candle guard run as in production. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFragments } from '../../tests/helpers/load-fragments.mjs';

const MINUTE_MS = 60_000;
const kline = (minute, closed) => ({ t: minute * MINUTE_MS, T: (minute + 1) * MINUTE_MS - 1, o: 100, h: 101, l: 99, c: 100.5, v: 1, x: closed });

/* `modules` is the indicator registry the alert engine consults: { halftrend: { closeOnly: true }, rsi: {} } */
function harness(alertRows, modules, signalsThatAreTrue) {
  const fired = [];
  const registry = { get: id => modules[id] && { need: () => 5, defaults: {}, ...modules[id] } };
  const indicatorEngine = { alertSignalsFor: () => signalsThatAreTrue.map(signal => ({ signal })) };
  const history = Array.from({ length: 5 }, (_, i) => [i * MINUTE_MS, '100', '101', '99', '100.5', '1']);
  const { exposed } = loadFragments({
    bundle: 'app',
    files: ['alerts/alert-normalize.js', 'alerts/alert-indicator.js'],
    globals: {
      INDREG: registry, window: { IND: indicatorEngine }, IND: indicatorEngine,
      log: { warn: (...a) => { throw new Error('unexpected warning: ' + a.map(String).join(' ')); } },
      PANE: false, alertEngineRuns: () => true, alertNow: () => 10 * MINUTE_MS,
      indicatorAlertsFor: () => alertRows, indicatorAlertKey: (s, i) => `${s}|${i}`, indicatorAlertStreams: () => [],
      getJ: async () => history, EXCHANGE: { klinesUrl: () => 'klines' },
      candle: k => ({ time: k[0] / 1000, open: +k[1], high: +k[2], low: +k[3], close: +k[4] }),
      bar: k => ({ time: k.t / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c }),
      isPlainObject: v => !!v && typeof v === 'object' && !Array.isArray(v),
      fireAlert: (a, _price, _now, patch) => { fired.push(a.id); Object.assign(a, patch); return a.id; } /* the real one records lastBar on the alert */, commitAlertEntries: () => {}, emitAlertsChanged: () => {},
      INDICATOR_ALERT_MIN_CANDLES: 5, INDICATOR_ALERT_MAX_CANDLES: 1500, INDICATOR_ALERT_RETRY_MS: 15000, INDICATOR_ALERT_TRIM_AT: 2000, INDICATOR_CATCH_UP_CANDLES: 0,
      alertBarIndex: (_, ms) => Math.floor(ms / MINUTE_MS), MS_PER_SECOND: 1000,
    },
    expose: ['checkSymbolIndicatorAlerts', 'primeIndicatorAlert', 'indicatorRequiresClose'],
  });
  return { ...exposed, fired };
}
const indicatorRow = (id, indicator, extra = {}) => ({ id, s: 'BTCUSDT', kind: 'indicator', indicator, signal: 'Buy', interval: '1m', settings: {}, created: 0, ...extra });

test('a closeOnly indicator (HalfTrend) never fires on the forming candle, even when the alert row lacks the flag', async () => {
  const row = indicatorRow('ht', 'halftrend');
  const e = harness([row], { halftrend: { closeOnly: true } }, ['Buy']);
  await e.primeIndicatorAlert('BTCUSDT', '1m');
  e.checkSymbolIndicatorAlerts('BTCUSDT', '1m', kline(5, false));
  assert.deepEqual(e.fired, [], 'a forming candle is not a signal');
  e.checkSymbolIndicatorAlerts('BTCUSDT', '1m', kline(5, true));
  assert.deepEqual(e.fired, ['ht'], 'the closing kline fires it');
  e.checkSymbolIndicatorAlerts('BTCUSDT', '1m', kline(5, true));
  assert.deepEqual(e.fired, ['ht'], 'and only once for that candle');
});

test('other indicators keep their own choice: live evaluation unless the alert sets closeOnly', async () => {
  const e = harness([indicatorRow('live', 'rsi'), indicatorRow('close', 'rsi', { closeOnly: true })], { rsi: {} }, ['Buy']);
  await e.primeIndicatorAlert('BTCUSDT', '1m');
  e.checkSymbolIndicatorAlerts('BTCUSDT', '1m', kline(5, false));
  assert.deepEqual(e.fired, ['live']);
});

test('indicatorRequiresClose reads the module declaration', () => {
  const e = harness([], { halftrend: { closeOnly: true }, rsi: {} }, []);
  assert.equal(e.indicatorRequiresClose('halftrend'), true);
  assert.equal(e.indicatorRequiresClose('rsi'), false);
  assert.equal(e.indicatorRequiresClose('unknown'), false);
});

import { log } from '../../core/bootstrap.js';
/* Indicator alert evaluation (pure: no DOM, no chart). Every indicator module declares its own conditions in `alerts`; this file turns a
   candle history + an alert configuration into "which conditions are true on the newest candle".
   A condition: { id, label, short? (compact text for the phone settings window), params?: [{ k, l, min, max, step, def }], available?: settings => bool, hidden?: true, test(ctx, params) -> bool }
   ctx: p (settings), bar / prev (newest two candles), candles, result (the module's series), temp, now(k) / before(k) / back(k, n) (series k, n candles ago),
   crossSeries(a, b, dir), crossLevel(k, level, dir), crossPrice(k, dir). */
export const INDALERT = (function () {
    function create(M, copyP) {
    /* -> { ok, params } : the alert parameters of `def` with defaults filled in and every value checked against its min / max */
    function resolveAlertParams(def, given) {
        const out = {}, src = given && typeof given === 'object' ? given : {};
        for (const x of def.params || []) {
            const v = src[x.k] === undefined ? x.def : Number(src[x.k]);
            if (!Number.isFinite(v) || v < x.min || v > x.max) return { ok: false, error: `${x.l} must be between ${x.min} and ${x.max}.` };
            out[x.k] = v;
        }
        return { ok: true, params: out };
    }
    const alertDefOf = (indicator, signal) => ((M(indicator) || {}).alerts || []).find(a => a.id === signal) || null;
    /* Validates an indicator alert configuration (used when an alert is created or imported) -> error text or null */
    function alertConfigError(indicator, signal, params, settings) {
        const def = alertDefOf(indicator, signal);
        if (!def) return M(indicator) ? 'Unsupported indicator condition.' : 'Unknown indicator.';
        if (def.available && !def.available({ ...M(indicator).defaults, ...settings })) return 'Needs a different indicator setting (e.g. smoothing on).';
        const r = resolveAlertParams(def, params);
        return r.ok ? null : r.error;
    }
    /* Evaluates the configured alert conditions on the NEWEST candle of `candles`. A config is { indicator, signal?, settings, params? };
       without `signal` every condition of the indicator is evaluated. -> [{ indicator, signal, time, settings }] for every condition that is true. */
    function alertSignalsFor(candles, configs) {
        if (!Array.isArray(candles) || candles.length < 2) return [];
        const bar = candles[candles.length - 1], prevBar = candles[candles.length - 2], out = [];
        const num = v => (Number.isFinite(v) ? v : NaN);
        const valueAt = (arr, time) => { const x = (arr || []).find(q => q.time === time); return x && Number.isFinite(x.value) ? x.value : NaN; };
        const crossed = (a0, a1, b0, b1, dir) => [a0, a1, b0, b1].every(Number.isFinite) && (dir === 'up' ? a0 <= b0 && a1 > b1 : a0 >= b0 && a1 < b1);
        for (const cfg of configs || []) {
            const t = cfg.indicator, module = M(t);
            if (!module || typeof module.calc !== 'function') continue;
            let p = copyP({ ...module.defaults, ...cfg.settings });
            if (typeof module.need === 'function' && candles.length < module.need(p)) { cfg.onStatus?.('Warming up'); continue; }
            cfg.onStatus?.('');
            if (typeof module.alertPrep === 'function') p = module.alertPrep(p); /* settings that are visual only must not change an alert (an offset, hidden plots) */
            const defs = (module.alerts || []).filter(d => typeof d.test === 'function' && (!cfg.signal || d.id === cfg.signal));
            if (!defs.length) continue;
            /* Cache by effective calculation settings, not alert parameters: several conditions can share one indicator calculation. */
            const cacheKey = t + JSON.stringify(p);
            let temp = { p, mk: [], anchor: null, settled: false }, result;
            try {
                const cached = cfg.calcCache?.get(cacheKey);
                if (cached) ({ temp, result } = cached);
                else { result = (module.alertCalc || module.calc)(candles, p, temp); cfg.calcCache?.set(cacheKey, {temp,result}); }
            } catch (err) { cfg.onStatus?.('Calculation error'); log.warn('indicator-alert-calc', err); continue; }
            /* Align each series by candle time rather than array index; warm-up and sparse plots can omit earlier points. */
            const back = (k, n) => valueAt(result[k], candles[candles.length - 1 - n] && candles[candles.length - 1 - n].time);
            const ctx = {
                p, bar, prev: prevBar, candles, result, temp, back, num,
                now: k => back(k, 0), before: k => back(k, 1),
                crossed, crossSeries: (a, b, dir) => crossed(back(a, 1), back(a, 0), back(b, 1), back(b, 0), dir),
                crossLevel: (k, level, dir) => crossed(back(k, 1), back(k, 0), level, level, dir),
                crossPrice: (k, dir) => crossed(Number(prevBar.close), Number(bar.close), back(k, 1), back(k, 0), dir)
            };
            for (const def of defs) {
                const params = resolveAlertParams(def, cfg.params);
                if (!params.ok || (def.available && !def.available(p))) continue;
                let hit = false;
                try { hit = !!def.test(ctx, params.params); } catch (err) { cfg.onStatus?.('Signal error'); log.warn('indicator-alert-test', err); }
                if (hit) out.push({ indicator: t, signal: def.id, time: bar.time, settings: copyP(cfg.settings || p) });
            }
        }
        return out;
    }
        return { alertConfigError, alertSignalsFor, resolveAlertParams };
    }
    return { create };
})();

import { INDREG, INDKIT } from '../core/kit.js';
import { $ } from '../../core/bootstrap.js';
/* DMI: +DI, -DI, ADX (Wilder) in its own band under the chart */
/* DMI exposes +DI, -DI and ADX as separate plots; keep the directional pair distinct from trend strength. */
INDREG.register('dmi', (function () {
    const { WID, colorAlpha, line, readableText } = INDKIT;
    /* DMI: +DI, -DI, ADX (Wilder) */
    function dmi(d, L, A) {
        const P = [], M = [], X = [];
        let tr = 0, pS = 0, mS = 0, dxS = 0, adx = 0, dn = 0;
        /* Wilder smoothing starts from an arithmetic seed, then recursively updates true range and both directional movements. */
        for (let i = 1; i < d.length; i++) {
            const b = d[i], q = d[i - 1], up = b.high - q.high, dw = q.low - b.low;
            const t = Math.max(b.high - b.low, Math.abs(b.high - q.close), Math.abs(b.low - q.close));
            /* Only the larger positive directional move is retained for a candle; simultaneous +DM and -DM would double-count direction. */
            const pd = up > dw && up > 0 ? up : 0, md = dw > up && dw > 0 ? dw : 0;
            if (i <= L) {
                tr += t;
                pS += pd;
                mS += md;
                if (i < L)
                    continue;
                tr /= L;
                pS /= L;
                mS /= L;
            }
            else {
                tr = (tr * (L - 1) + t) / L;
                pS = (pS * (L - 1) + pd) / L;
                mS = (mS * (L - 1) + md) / L;
            }
            const pl = tr ? 100 * pS / tr : 0, mi = tr ? 100 * mS / tr : 0, sum = pl + mi, dx = 100 * Math.abs(pl - mi) / (sum || 1);
            P.push({ time: b.time, value: pl });
            M.push({ time: b.time, value: mi });
            dn++;
            /* ADX has a second warm-up: average the first A DX values, then apply Wilder's recurrence. */
            if (dn <= A) {
                dxS += dx;
                if (dn < A)
                    continue;
                adx = dxS / A;
            }
            else
                adx = (adx * (A - 1) + dx) / A;
            X.push({ time: b.time, value: adx });
        }
        return [P, M, X];
    }
    return {
        name: 'DMI', osc: true,
        /* DMI series: 0 = +DI, 1 = -DI, 2 = ADX */
        alerts: [
            { id: 'diBull', label: '+DI crosses above −DI (bullish trend signal)', short: '+DI crosses above −DI', test: c => c.crossSeries(0, 1, 'up') },
            { id: 'diBear', label: '+DI crosses below −DI (bearish trend signal)', short: '+DI crosses below −DI', test: c => c.crossSeries(0, 1, 'down') },
            { id: 'adxCrossAbove', label: 'ADX crosses above a level (trend gains strength)', short: 'ADX crosses above level', params: [{ k: 'level', l: 'ADX level', min: 1, max: 100, step: 1, def: 25 }], test: (c, a) => c.crossLevel(2, a.level, 'up') },
            { id: 'adxCrossBelow', label: 'ADX crosses below a level (trend loses strength)', short: 'ADX crosses below level', params: [{ k: 'level', l: 'ADX level', min: 1, max: 100, step: 1, def: 20 }], test: (c, a) => c.crossLevel(2, a.level, 'down') },
            { id: 'strongUptrend', label: 'Strong uptrend starts (+DI above −DI and ADX above a level)', params: [{ k: 'level', l: 'ADX level', min: 1, max: 100, step: 1, def: 25 }],
                test: (c, a) => c.now(0) > c.now(1) && c.now(2) > a.level && !(c.before(0) > c.before(1) && c.before(2) > a.level) },
            { id: 'strongDowntrend', label: 'Strong downtrend starts (−DI above +DI and ADX above a level)', params: [{ k: 'level', l: 'ADX level', min: 1, max: 100, step: 1, def: 25 }],
                test: (c, a) => c.now(1) > c.now(0) && c.now(2) > a.level && !(c.before(1) > c.before(0) && c.before(2) > a.level) },
            { id: 'adxAbove20', label: 'ADX crosses above 20', hidden: true, test: c => c.crossLevel(2, 20, 'up') }
        ],
        fields: [{ k: 'adx', l: 'ADX smoothing', t: 'n', min: 1, max: 200, step: 1 }, { k: 'len', l: 'DI length', t: 'n', min: 1, max: 200, step: 1 }, WID, { k: 'showP', l: '+DI', t: 'b' }, { k: 'showM', l: '−DI', t: 'b' }, { k: 'showA', l: 'ADX', t: 'b' }, { k: 'cp', l: '+DI color', t: 'c' }, { k: 'cm', l: '−DI color', t: 'c' }, { k: 'ca', l: 'ADX color', t: 'c' }],
        defaults: { len: 14, adx: 14, w: 1, showP: true, showM: true, showA: true, cp: '#089981', cm: '#F23645', ca: '#2962FF' },
        create: ind => {
            const o = { priceScaleId: ind.sid };
            /* one value badge per line on the right edge (same as RSI) */
            ind.lbs = [0, 1, 2].map(() => { const e = document.createElement('div'); e.className = 'olb'; $('olb').appendChild(e); return e; });
            return [line(o), line(o), line(o)];
        },
        calc: (d, p) => dmi(d, p.len, p.adx),
        style: ind => ['cp', 'cm', 'ca'].forEach((k, i) => ind.s[i].applyOptions({ color: colorAlpha(ind.p, k), lineWidth: ind.p.w, visible: !!ind.v && [ind.p.showP, ind.p.showM, ind.p.showA][i] !== false })),
        label: ind => `DMI ${ind.p.adx} ${ind.p.len}`,
        color: p => p.cp,
        fmt: (ind, g) => [0, 1, 2].map(k => { const v = g(k); return `<span style="color:${[ind.p.cp, ind.p.cm, ind.p.ca][k]}">${v == null ? '' : v.toFixed(2)}</span>`; }).join(' '),
        need: p => (p.len + p.adx) * 4,
        frame(ind, ctx) {
            const items = [];
            ind.lbs.forEach((e, k) => {
                const visible = [ind.p.showP, ind.p.showM, ind.p.showA][k] !== false;
                const v = ind.v && visible && ind.last ? ind.last[k] : null, y = v == null ? null : ind.s[k].priceToCoordinate(v);
                if (y == null || y < 0 || y > ctx.H) { e.style.display = 'none'; return; }
                items.push({ e, k, y, v });
            });
            /* keep badges from overlapping: spread them at least 18px apart with collision resolution */
            items.sort((a, b) => a.y - b.y);
            const gap = 18;
            for (let pass = 0; pass < 3; pass++) {
                for (let i = 1; i < items.length; i++) {
                    if (items[i].y < items[i - 1].y + gap) items[i].y = items[i - 1].y + gap;
                }
                for (let i = 0; i < items.length; i++) {
                    items[i].y = Math.max(0, Math.min(ctx.H, items[i].y));
                }
                for (let i = items.length - 1; i > 0; i--) {
                    if (items[i].y - items[i - 1].y < gap) items[i - 1].y = items[i].y - gap;
                }
            }
            for (const { e, k, y, v } of items) {
                e.style.display = 'block';
                e.style.width = ctx.W;
                const badgeColor = [ind.p.cp, ind.p.cm, ind.p.ca][k];
                e.style.background = badgeColor;
                e.style.color = readableText(badgeColor);
                e.textContent = v.toFixed(2);
                e.style.transform = `translateY(${Math.round(y - 8)}px)`;
            }
        },
        destroy: ind => (ind.lbs || []).forEach(e => e.remove())
    };
})());

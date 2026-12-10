import { $ } from '../../core/bootstrap.js';
import { chart } from '../../chart/chart.js';
export function bindIndicatorHitTesting(getIndicators, openSet) {
    let lastIndicatorTap = null, lastChartIndicatorTap = null;
    // Double-click a legend row to edit it; support the same gesture as two taps on touch screens.
    $('lg').addEventListener('dblclick', e => {
        const row = e.target.closest('.lr');
        if (!row || e.target.closest('button')) return;
        const ind = getIndicators().find(i => i.id === +row.dataset.id);
        if (ind) { e.preventDefault(); openSet(ind, row); }
    });
    $('lg').addEventListener('pointerup', e => {
        if (e.pointerType !== 'touch') return;
        const row = e.target.closest('.lr');
        if (!row || e.target.closest('button')) { lastIndicatorTap = null; return; }
        const now = Date.now(), id = +row.dataset.id, last = lastIndicatorTap;
        if (last && last.id === id && now - last.time <= 380 && Math.hypot(e.clientX - last.x, e.clientY - last.y) <= 26) {
            lastIndicatorTap = null;
            const ind = getIndicators().find(i => i.id === id);
            if (ind) openSet(ind, row);
        } else lastIndicatorTap = { id, time: now, x: e.clientX, y: e.clientY };
    });
    // Desktop browsers may deliver native dblclick without a second usable chart.subscribeClick
    // event. Hit-test the actual plotted line from the DOM dblclick coordinates as a fallback.
    const chartEl = $('chart');
    if (chartEl) chartEl.addEventListener('dblclick', e => {
        const rect = chartEl.getBoundingClientRect();
        const x = e.clientX - rect.left, y = e.clientY - rect.top;
        const time = chart.timeScale().coordinateToTime(x);
        if (time == null) return;
        let hit = null, bestDistance = Infinity;
        for (const ind of getIndicators()) {
            if (!ind.v) continue;
            for (const line of ind.s) {
                if (typeof line.data !== 'function' || typeof line.priceToCoordinate !== 'function') continue;
                const points = line.data();
                // Exact time is preferred; nearby visible points handle fractional pixel coordinates.
                let datum = points.find(pt => pt.time === time);
                if (!datum && typeof time === 'object') {
                    const key = time.year * 10000 + time.month * 100 + time.day;
                    datum = points.find(pt => {
                        const t = pt.time;
                        return typeof t === 'object' && t.year * 10000 + t.month * 100 + t.day === key;
                    });
                }
                if (!datum && points.length) {
                    let nearest = null, nearestX = Infinity;
                    for (const pt of points) {
                        const px = chart.timeScale().timeToCoordinate(pt.time);
                        if (px == null) continue;
                        const dx = Math.abs(px - x);
                        if (dx < nearestX) { nearestX = dx; nearest = pt; }
                    }
                    if (nearest && nearestX <= 12) datum = nearest;
                }
                if (!datum || typeof datum.value !== 'number') continue;
                const lineY = line.priceToCoordinate(datum.value);
                if (lineY == null || !Number.isFinite(lineY)) continue;
                const distance = Math.abs(y - lineY);
                if (distance < bestDistance) { bestDistance = distance; hit = ind; }
            }
        }
        if (hit && bestDistance <= 18) {
            e.preventDefault();
            e.stopPropagation();
            openSet(hit, document.querySelector(`.lr[data-id="${hit.id}"]`) || $('lg'));
        }
    }, true);

    // Detect a double-click / double-tap on the actual plotted indicator stroke.
    // seriesData alone is NOT a hit test: Lightweight Charts returns values for many series
    // at the same time coordinate, even when the pointer is nowhere near their line.
    if (typeof chart.subscribeClick === 'function') chart.subscribeClick(param => {
        if (!param || !param.point || !param.seriesData) return;
        const { x, y } = param.point;
        let hit = null, bestDistance = Infinity;
        const tolerance = param.sourceEvent && param.sourceEvent.pointerType === 'touch' ? 24 : 16;
        for (const ind of getIndicators()) {
            if (!ind.v) continue;
            for (const series of ind.s) {
                const datum = param.seriesData.get(series);
                if (!datum || typeof datum.value !== 'number' || typeof series.priceToCoordinate !== 'function') continue;
                const lineY = series.priceToCoordinate(datum.value);
                if (lineY == null || !Number.isFinite(lineY)) continue;
                const distance = Math.abs(y - lineY);
                if (distance < bestDistance) { bestDistance = distance; hit = ind; }
            }
        }
        // Do not treat a candle / blank chart click as an indicator click.
        if (!hit || bestDistance > tolerance) { lastChartIndicatorTap = null; return; }
        const now = Date.now(), last = lastChartIndicatorTap;
        // Keep chart gestures separate from legend taps so a tap in one area cannot complete a double-tap in another.
        if (last && last.id === hit.id && now - last.time <= 600 && Math.hypot(x - last.x, y - last.y) <= 32) {
            lastChartIndicatorTap = null;
            openSet(hit, document.querySelector(`.lr[data-id="${hit.id}"]`) || $('lg'));
        } else lastChartIndicatorTap = { id: hit.id, time: now, x, y };
    });
}

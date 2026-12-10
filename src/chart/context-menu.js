import { $ } from '../core/bootstrap.js';
import { series } from './chart.js';
import { resetChartView } from './fit.js';
import { state } from '../core/state.js';
import { quickPriceAlertAt } from '../alerts/alert-chart-lines.js';
import { copyText, showMenu } from '../ui/context-menu.js';
import { openCandleSet } from './candle-colors.js';
/* Chart right-click: reset chart / copy the price under the cursor */
/* Items are (label, action) pairs handed to the shared showMenu(). The price comes from the cursor's y position;
   when it is unavailable (cursor outside the price range) only the symbol-independent items are offered. */
$('cw').addEventListener('contextmenu', e => {
    if (e.target.closest('#lg,#iset'))
        return; /* keep native menu on indicator legend / settings */
    e.preventDefault();
    const p = series.coordinateToPrice(e.clientY - $('chart').getBoundingClientRect().top);
    const items = [];
    items.push(['Reset chart', () => resetChartView()]);
    if (p != null) {
        const t = p.toFixed(state.map[state.sym] ? state.map[state.sym].dec : 2);
        if (p > 0) {
            const menuSymbol = state.sym; /* fixed now: the symbol can change before the item is clicked */
            items.push([`Add alert at ${t}`, () => quickPriceAlertAt(p, menuSymbol)]);
        }
        items.push([`Copy price ${t}`, () => copyText(t)]);
    }
    items.push(['Setting', () => setTimeout(openCandleSet, 0)]);
    showMenu(e.clientX, e.clientY, items);
});

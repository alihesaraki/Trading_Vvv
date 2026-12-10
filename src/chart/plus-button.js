import { PANE, $, log } from '../core/bootstrap.js';
import { state } from '../core/state.js';
import { chart, series } from './chart.js';
import { appState } from '../core/app-state.js';
import { quickPriceAlertAt } from '../alerts/alert-chart-lines.js';
import { showMenu } from '../ui/context-menu.js';
/* Chart "+" button (TradingView style): while the mouse is over the chart, a small round "+" follows the cursor's height at the right edge of the plot.
   Clicking it opens a two-item menu for the price at that height: "Line" and "Alarm". It works with mouse, pen and touch (on touch a tap on the plot places it). Main chart only (multi-chart panes
   cannot create drawing alerts). The menu itself is the shared showMenu(); the line is created by the drawings bundle (window.DR) and the alert by quickPriceAlertAt. */
const PLUS_EDGE_GAP_PX = 1; /* the button touches the price axis, like TradingView */
const PLUS_TAP_MAX_MOVE_PX = 8; /* a touch that moves further than this is a chart pan, not a tap */
const PLUS_IGNORED_TARGETS = 'button, input, select, textarea, [role="dialog"], [role="toolbar"], [role="menu"], #lg, #iset, #rpBar, .al-chart-line-hover-tools';

if (!PANE) {
    const chartHost = $('chart');
    const plusButton = document.createElement('button');
    plusButton.id = 'chartPlus';
    plusButton.type = 'button';
    plusButton.hidden = true;
    plusButton.setAttribute('aria-haspopup', 'menu');
    plusButton.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false"><path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    chartHost.append(plusButton);

    /* The price and symbol the button currently stands for; the symbol is frozen like the right-click menu does, because Space switches coin. */
    let target = null;

    const drawingsController = () => (window.DR && window.DR.ctl) || null;
    const priceText = price => price.toFixed(state.map[state.sym] ? state.map[state.sym].dec : 2);
    /* The chart clears its crosshair when the pointer leaves the canvas, which happens as soon as the mouse is over this button (and a touch has no
       crosshair at all). So the crosshair is drawn by hand at the button's price while the button is hovered or tapped. */
    let lastCrosshairTime = null;
    let crosshairForced = false;
    function forceCrosshair(price, time) {
        if (time == null || typeof chart.setCrosshairPosition !== 'function') return;
        chart.setCrosshairPosition(price, time, series);
        crosshairForced = true;
    }
    function releaseCrosshair() {
        if (!crosshairForced) return;
        crosshairForced = false;
        if (typeof chart.clearCrosshairPosition === 'function') chart.clearCrosshairPosition();
    }
    /* While the Line/Alarm menu is open the crosshair stays at the price the "+" stood for (the mouse is over the menu, not the chart). */
    let menuOpen = false, menuAnchor = null, menuFrame = 0;
    function queueMenuCrosshair() {
        if (!menuOpen || menuFrame) return;
        menuFrame = requestAnimationFrame(() => {
            menuFrame = 0;
            if (menuOpen && menuAnchor && !$('ctx').hidden && $('ctx').classList.contains('ctx-compact'))
                forceCrosshair(menuAnchor.price, menuAnchor.time);
        });
    }
    chart.subscribeCrosshairMove(param => {
        if (param && param.time != null) lastCrosshairTime = param.time;
        else queueMenuCrosshair(); // the canvas clears its own crosshair on mouseleave
    });
    $('ctx').addEventListener('mouseenter', queueMenuCrosshair);
    $('ctx').addEventListener('pointermove', queueMenuCrosshair);
    const hidePlusButton = () => { plusButton.hidden = true; target = null; if (!menuOpen) releaseCrosshair(); };
    appState.subscribe('sym', () => {
        if (menuOpen) $('ctx').hidden = true;
        menuOpen = false;
        lastCrosshairTime = null;
        touchStart = null;
        hidePlusButton();
    });
    new MutationObserver(() => {
        if (!$('ctx').hidden && $('ctx').classList.contains('ctx-compact')) return;
        menuAnchor = null;
        menuOpen = false;
        releaseCrosshair();
    }).observe($('ctx'), { attributes: true, attributeFilter: ['hidden', 'class'] });

    /* True while a drawing tool, draft or drag owns the pointer: the button would fight with it. */
    const drawingsBusy = () => {
        const ctl = drawingsController();
        return !!ctl && !!(ctl.tool || ctl.draft || ctl.gesture || ctl.mode === 'eraser');
    };

    /* Plot height of the main pane; indicator panes below it have their own scale, so no price exists there. */
    const mainPaneHeight = () => {
        const pane = typeof chart.panes === 'function' ? chart.panes()[0] : null;
        return pane && typeof pane.getHeight === 'function' ? pane.getHeight() : Infinity;
    };

    const phone = matchMedia('(max-width: 743px), (pointer: coarse) and (max-height: 500px)');
    phone.addEventListener('change', () => { if (phone.matches) hidePlusButton(); });

    function showPlusButtonAt(event) {
        if (phone.matches) return;
        const rect = chartHost.getBoundingClientRect();
        const x = event.clientX - rect.left, y = event.clientY - rect.top;
        const plotRight = rect.width - chart.priceScale('right').width();
        if (x < 0 || x > plotRight || y < 0 || y > mainPaneHeight()) { hidePlusButton(); return; }
        const price = series.coordinateToPrice(y);
        if (price == null || !Number.isFinite(price) || price <= 0) { hidePlusButton(); return; }
        target = { price, symbol: state.sym, time: chart.timeScale().coordinateToTime(x) ?? lastCrosshairTime ?? state.data[state.data.length - 1]?.time };
        if (event.pointerType !== 'mouse') forceCrosshair(price, target.time);
        plusButton.style.right = Math.round(rect.width - plotRight + PLUS_EDGE_GAP_PX) + 'px';
        plusButton.hidden = false; /* shown first so its real size (20px mouse, 28px touch) can be measured for centering */
        plusButton.style.top = Math.round(y - plusButton.offsetHeight / 2) + 'px';
        plusButton.title = `Line or alarm at ${priceText(price)}`;
        plusButton.setAttribute('aria-label', plusButton.title);
        plusButton.hidden = false;
    }

    $('cw').addEventListener('pointermove', event => {
        if (menuOpen) return;
        if (event.pointerType !== 'mouse') {
            if (touchStart && event.pointerId === touchStart.id && Math.hypot(event.clientX - touchStart.x, event.clientY - touchStart.y) > PLUS_TAP_MAX_MOVE_PX) touchStart = null;
            return;
        }
        if (event.buttons !== 0 || drawingsBusy()) { hidePlusButton(); return; }
        if (event.target === plusButton || plusButton.contains(event.target)) return; /* stay put while the button is hovered */
        if (event.target.closest(PLUS_IGNORED_TARGETS)) { hidePlusButton(); return; }
        showPlusButtonAt(event);
    });
    /* Touch and pen: a tap on the plot places the button at the tapped height; dragging (pan) or starting a new touch hides it. */
    let touchStart = null;
    $('cw').addEventListener('pointerdown', event => {
        if (event.pointerType === 'mouse') return;
        if (plusButton.contains(event.target)) return;
        touchStart = event.isPrimary ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
        hidePlusButton();
    });
    $('cw').addEventListener('pointerup', event => {
        if (event.pointerType === 'mouse' || !touchStart || event.pointerId !== touchStart.id) return;
        const moved = Math.hypot(event.clientX - touchStart.x, event.clientY - touchStart.y);
        touchStart = null;
        if (moved > PLUS_TAP_MAX_MOVE_PX || drawingsBusy()) return;
        if (event.target.closest(PLUS_IGNORED_TARGETS)) return;
        showPlusButtonAt(event);
    });
    $('cw').addEventListener('pointercancel', () => { touchStart = null; });
    $('cw').addEventListener('pointerleave', event => {
        if (event.pointerType !== 'mouse') return; /* a lifted finger also "leaves"; the button must survive until it is tapped */
        if (event.relatedTarget && plusButton.contains(event.relatedTarget)) return;
        hidePlusButton();
    });
    addEventListener('wheel', hidePlusButton, { passive: true });
    addEventListener('blur', hidePlusButton);

    /* Pointer events fire before the compatibility mouse events, and the chart clears its crosshair on the mouse event "mouseleave" of the canvas.
       Forcing the crosshair on pointerenter was therefore undone straight away; mouseenter (after that mouseleave) plus mousemove keep it drawn. */
    const keepCrosshairOnButton = () => { if (target && !crosshairForced) forceCrosshair(target.price, lastCrosshairTime); };
    plusButton.addEventListener('mouseenter', () => { keepCrosshairOnButton(); requestAnimationFrame(keepCrosshairOnButton); });
    plusButton.addEventListener('mousemove', keepCrosshairOnButton);
    plusButton.addEventListener('mouseleave', () => { if (!menuOpen) releaseCrosshair(); });

    /* The button must not start a chart pan or a drawing gesture underneath it. */
    for (const type of ['pointerdown', 'mousedown', 'dblclick', 'contextmenu'])
        plusButton.addEventListener(type, event => event.stopPropagation());

    function addHorizontalLine(price) {
        const ctl = drawingsController();
        if (!ctl || !ctl.placeSinglePointAtPrice('hline', price)) log.warn('plus-button', new Error('horizontal line was not created'));
    }

    plusButton.addEventListener('click', event => {
        event.stopPropagation();
        if (!target || target.symbol !== state.sym) return;
        const { price: rawPrice, symbol } = target;
        const text = priceText(rawPrice);
        const price = Number(text); /* the price the user sees is the price that is stored */
        const items = [];
        if (drawingsController()) items.push([`Line at ${text}`, () => { if (symbol === state.sym) addHorizontalLine(price); }]);
        items.push([`Alarm at ${text}`, () => { if (symbol === state.sym) quickPriceAlertAt(price, symbol); }]);
        if (!items.length) return;
        const box = plusButton.getBoundingClientRect();
        menuAnchor = { price: rawPrice, time: target.time };
        showMenu(box.left, box.bottom + 4, items, { compact: true });
        // Keep the menu on the plot side of the button, clear of the live price scale.
        $('ctx').style.left = Math.max(0, box.right - $('ctx').offsetWidth) + 'px';
        menuOpen = true;
        forceCrosshair(menuAnchor.price, menuAnchor.time);
        queueMenuCrosshair();
    });
}

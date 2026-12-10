import { placeColorPanelBesideWindow } from '../../ui/color-panel-placement.js';
import { features } from '../../core/features.js';
import { INDREG, INDKIT } from './kit.js';
import { store, KEYS, $ } from '../../core/bootstrap.js';
import { state } from '../../core/state.js';
import { series, chart } from '../../chart/chart.js';
import { esc } from '../../core/dom.js';
import { bindIndicatorHitTesting } from './indicator-hit-testing.js';
import { INDPANEL } from './engine-settings-panel.js';
import { INDOSC } from './engine-oscillator-drag.js';
import { INDMENU } from './engine-menu.js';
import { loadOlder } from '../../data/older-history.js';
import { INDALERT } from './alert-signals.js';
import { appEvents, APP_EVENTS } from '../../core/events.js';
/* Indicator engine: owns the list of active indicators, their chart series, legend, settings panel and menu.
   All indicator-specific logic lives in modules/*.js (see kit.js for the module contract). */
export const IND = (function () {
    const M = t => INDREG.get(t);
    /* The only place this engine reads the alert engine (src/alerts/*, loaded separately) through window; each call is late-bound and optional. */
    /* Alerts consume a narrow facade so the indicator engine does not depend on alert UI or storage internals. */
    const alertsHost = {
        summaries: (indicator, settings) => typeof window.getIndicatorAlertSummaries === 'function' ? window.getIndicatorAlertSummaries(indicator, settings) : [],
        openById: id => { if (typeof window.openAlertById === 'function') window.openAlertById(id); },
        openForIndicator: (id, condition) => { if (typeof window.openAlertForIndicator === 'function') window.openAlertForIndicator(id, condition); },
    };
    let inds = [], uid = 0, mkSig = '', tt = 0, setId = 0, wt = 0;
    const save = () => store.set(KEYS.inds, inds.map(i => ({ t: i.t, p: i.p, v: i.v })));
    /* ---------- Remembered settings ----------
       The last settings the user chose for an indicator type are stored under 'indDef:<type>' and used by every new instance
       (also after a restart) until the user presses "Reset to Default" in that indicator's settings panel. */
    const defKey = t => KEYS.indicatorDefaultPrefix + t;
    const copyP = p => JSON.parse(JSON.stringify(p));
    /* Only keys the module knows, and only values of the same type as the factory default, are accepted from storage. */
    function remembered(t) {
        const def = M(t).defaults, saved = store.get(defKey(t), null), out = copyP(def);
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return out;
        for (const k of Object.keys(def))
            if (k in saved && typeof saved[k] === typeof def[k] && (typeof saved[k] !== 'number' || Number.isFinite(saved[k]))) out[k] = saved[k];
        return out;
    }
    const remember = ind => store.set(defKey(ind.t), copyP(ind.p));
    const forget = t => store.set(defKey(t), null);
    const MAXNEED = 5000;
    const needOf = i => Math.min(MAXNEED, M(i.t).need(i.p));
    /* full recalculation; "settled" = enough history is loaded for the recursive averages to be anchored */
    /* Full recalculation is also the recovery path when history length or settings invalidate a live-tail update. */
    function applyFull(i) { i.settled = state.data.length >= needOf(i); apply(i, true); }
    /* ---------- Calculation ---------- */
    function compute(ind) { return M(ind.t).calc(state.data, ind.p, ind); }
    /* Lightweight Charts 5 removed the setMarkers method from series: markers are now a plugin attached to the series, created once and updated through it. */
    const candleMarkers = LightweightCharts.createSeriesMarkers(series, []);
    /* Merge buy/sell markers of all visible HalfTrends onto the candle series */
    function markers(force) {
        const m = [].concat(...inds.filter(i => i.v && i.mk).map(i => i.mk)).sort((a, b) => a.time - b.time), l = m[m.length - 1];
        const sig = m.length + ':' + (l ? l.time + l.shape : '');
        if (!force && sig === mkSig)
            return;
        mkSig = sig;
        candleMarkers.setMarkers(m);
    }
    /* Push results to chart series.
       full: setData with every point.
       live: only the forming candle changed -> O(1) update through the module's tail() (or a full calc as fallback, last point only). */
    /* Prefer a module's live tail when it can update the forming candle safely; otherwise calculate and update only the last point. */
    function apply(ind, full) {
        const m = M(ind.t);
        if (!full) {
            const tl = m.tail && state.data.length ? m.tail(state.data, ind.p, ind) : null;
            if (tl) {
                const oldLast = ind.last ? ind.last.slice() : [];
                tl.forEach((pt, i) => { if (pt) ind.s[i].update(pt); });
                ind.prev = oldLast;
                ind.last = tl.map((pt, i) => pt ? pt.value : (ind.last ? ind.last[i] : null));
                axis(ind);
                return;
            }
        }
        const res = compute(ind);
        ind.s.forEach((s, i) => {
            const a = res[i] || [];
            if (full)
                s.setData(a);
            else if (a.length)
                s.update(a[a.length - 1]);
        });
        ind.prev = res.map(a => a.length > 1 ? a[a.length - 2].value : null);
        ind.last = res.map(a => a.length ? a[a.length - 1].value : null);
        axis(ind);
        if (m.markers)
            markers(full);
    }
    /* Price-axis label of the live value. The built-in last-value label follows the rightmost *visible* candle,
       so scrolling left would change it; a price line pinned to the live value does not. */
    function axis(ind) {
        const m = M(ind.t), s = ind.s[0], v = ind.last ? ind.last[0] : null;
        if (!m.axis) {
            if (ind.pln) { s.removePriceLine(ind.pln); ind.pln = null; }
            return;
        }
        if (!ind.v || v == null) {
            if (ind.pln) { s.removePriceLine(ind.pln); ind.pln = null; }
            return;
        }
        const o = { price: v, color: m.color(ind.p), lineVisible: false, axisLabelVisible: true, title: '' };
        if (ind.pln)
            ind.pln.applyOptions(o);
        else
            ind.pln = s.createPriceLine(o);
    }
    /* ---------- Create / style ---------- */
    function create(ind) {
        const m = M(ind.t);
        ind.id = ++uid;
        if (m.osc)
            ind.sid = 'o' + ind.id;
        ind.s = m.create(ind);
        style(ind);
    }
    /* Vertical layout: price on top, volume overlaid at its bottom, oscillator bands (RSI/DMI) at the very bottom */
    /* Margins of the main (candle) scale. Reset / fit ask for their own breathing room through setMainMargins();
       it is always applied above the volume and oscillator panes, so candles never run into RSI / DMI. */
    let mainTop = .08, mainBottom = .12;
    function setMainMargins(top, bottom) { mainTop = top; mainBottom = bottom; margins(); }
    /* Allocate oscillator panes from the bottom upward, then reserve the remaining space for volume and the main price scale. */
    function margins() {
        const os = inds.filter(i => M(i.t).osc && i.v), n = os.length, v = inds.find(i => M(i.t).vol && i.v);
        /* Phones are short: oscillator panes start smaller and may take less of the chart in total, so the candles stay readable. */
        const phone = window.matchMedia('(max-width: 743px)').matches;
        const savedPane = Math.max(12, Math.min(45, Number(store.get(KEYS.rsiPaneHeight, phone ? 15 : 22)))) / 100;
        const h = n ? Math.min(savedPane, (phone ? .3 : .45) / n) : 0, tot = h * n, vh = v ? Math.min(v.p.ht / 100, .8 - tot) : 0;
        os.forEach((o, k) => { const t = 1 - tot + k * h; o.pane = [t, t + h]; chart.priceScale(o.sid).applyOptions({ scaleMargins: { top: t + .02, bottom: 1 - t - h + .02 } }); });
        if (v)
            chart.priceScale('vol').applyOptions({ scaleMargins: { top: Math.max(.05, 1 - tot - vh), bottom: tot } });
        chart.priceScale('right').applyOptions({ scaleMargins: { top: mainTop, bottom: tot + (v ? vh + .04 : mainBottom) } });
        const th = (chart.timeScale().height && chart.timeScale().height()) || 28;
        $('osep').innerHTML = os.map((o, k) => `<i class="osc-resize" data-osc-id="${o.id}" role="separator" aria-orientation="horizontal" aria-label="Resize ${M(o.t).name} pane" title="Drag to resize ${M(o.t).name}" style="top:calc((100% - ${th}px)*${1 - tot + k * h})"></i>`).join('');
    }
    function style(ind) {
        const m = M(ind.t);
        m.style(ind);
        axis(ind);
        if (m.osc || m.vol)
            margins();
    }
    /* ---------- Crosshair price label ----------
       The native label always shows the main price scale, even over an oscillator pane. Draw our own on the right axis:
       the oscillator's value (e.g. RSI 57.32) inside its pane, the price everywhere else - like TradingView. */
    chart.applyOptions({ crosshair: { horzLine: { labelVisible: false } } });
    const axMask = document.createElement('div');
    axMask.className = 'axmask';
    axMask.hidden = true;
    $('cw').appendChild(axMask);
    const chl = document.createElement('div');
    chl.className = 'chl';
    chl.hidden = true;
    $('cw').appendChild(chl);
    chart.subscribeCrosshairMove(param => {
        const pt = param && param.point, H = $('cw').clientHeight - ((chart.timeScale().height && chart.timeScale().height()) || 28);
        if (!pt || pt.y < 0 || pt.y > H) { chl.hidden = true; return; }
        const f = pt.y / H, os = inds.find(i => i.v && M(i.t).osc && i.pane && f >= i.pane[0] && f <= i.pane[1]);
        const v = os ? os.s[0].coordinateToPrice(pt.y) : series.coordinateToPrice(pt.y);
        if (v == null || !Number.isFinite(v)) { chl.hidden = true; return; }
        chl.textContent = os ? v.toFixed(2) : INDKIT.fv(v);
        chl.style.width = chart.priceScale('right').width() + 'px';
        chl.style.top = Math.round(pt.y - 9) + 'px';
        chl.hidden = false;
    });
    /* ---------- Legend (top-left list with live values) ---------- */
    let lgCollapsed = !!store.get(KEYS.lgc, false);
    const lgHead = () => inds.length ? `<div class="lh"><button data-a="c" type="button" aria-label="${lgCollapsed ? 'Show' : 'Collapse'} indicator list" title="${lgCollapsed ? 'Show' : 'Collapse'} indicator list"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="${lgCollapsed ? 'M3.5 5.5 8 10l4.5-4.5' : 'M3.5 10.5 8 6l4.5 4.5'}"/></svg></button></div>` : '';
    function legend() {
        $('lg').innerHTML = lgHead() + (lgCollapsed ? '' : inds.map(i => `<div class="lr${i.v ? '' : ' off'}" data-id="${i.id}"><b style="color:${esc(M(i.t).color(i.p) || '#d1d4dc')}">${esc(M(i.t).label(i))}</b><span class="lv" data-v="${i.id}"></span><span class="lb"><button data-a="v" title="Show / hide">👁</button><button data-a="s" title="Settings" aria-label="Settings"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></button><button data-a="x" title="Remove">✕</button></span></div>`).join(''));
        vals();
        window.dispatchEvent(new Event('indchange')); /* lets the drawing toolbar refresh its eye button */
    }
    /* The legend always shows the values of the live (latest) candle: it deliberately ignores the crosshair,
       so scrolling / hovering never changes the numbers. */
    function vals() {
        for (const i of inds) {
            const el = document.querySelector(`[data-v="${i.id}"]`);
            if (!el)
                continue;
            const g = k => i.last && i.last[k];
            el.innerHTML = g(0) == null ? '' : M(i.t).fmt(i, g);
        }
    }
    bindIndicatorHitTesting(() => inds, openSet);
    $('lg').onclick = e => {
        const b = e.target.closest('button'), r = e.target.closest('.lr');
        if (b && !r && b.dataset.a === 'c') {
            lgCollapsed = !lgCollapsed;
            store.set(KEYS.lgc, lgCollapsed);
            legend();
            return;
        }
        if (b && !r && b.dataset.a === 'h') {
            const show = !inds.some(i => i.v);
            inds.forEach(i => { i.v = show; style(i); });
            markers(true);
            legend();
            save();
            return;
        }
        if (!b || !r)
            return;
        const ind = inds.find(i => i.id === +r.dataset.id);
        if (!ind)
            return;
        if (b.dataset.a === 's')
            openSet(ind, r);
        else if (b.dataset.a === 'v') {
            ind.v = !ind.v;
            style(ind);
            markers(true);
            legend();
            save();
        }
        else if (b.dataset.a === 'x') {
            ind.s.forEach(s => chart.removeSeries(s));
            M(ind.t).destroy && M(ind.t).destroy(ind);
            inds = inds.filter(i => i !== ind);
            if (setId === ind.id)
                $('iset').hidden = true;
            margins();
            markers(true);
            legend();
            save();
        }
    };
    /* ---------- Settings panel ---------- */
    const { field } = INDPANEL;
    INDPANEL.bindDrag();
    /* TradingView layout: one window with an Inputs tab (calculation) and a Style tab (colours, lines, plots) */
    let setTab = store.get(KEYS.isTab, 'inputs') === 'style' ? 'style' : 'inputs';
    function openSet(ind, row) {
        if ($('iset')._alertRefresh) window.removeEventListener('alerts-ui-updated', $('iset')._alertRefresh);
        setId = ind.id;
        const D = M(ind.t), { tabOf } = INDKIT, inputs = D.fields.filter(f => tabOf(f) === 'inputs'), style = D.fields.filter(f => tabOf(f) === 'style');
        const alertChoices = (D.alerts || []);
        const tabs = [['inputs', 'Inputs', inputs], ['style', 'Style', style]].filter(t => t[2].length);
        if (alertChoices.length) tabs.push(['alerts', 'Alerts', []]);
        if (!tabs.some(t => t[0] === setTab)) setTab = tabs[0][0];
        $('iset').innerHTML = `<div class="ih"><b>${esc(D.name)}</b><button type="button" data-a="close" title="Close settings" aria-label="Close ${esc(D.name)} settings">✕</button></div>`
            + `<div class="itabs" role="tablist">${tabs.map(t => `<button type="button" role="tab" data-itab="${t[0]}" class="${t[0] === setTab ? 'on' : ''}" aria-selected="${t[0] === setTab}">${t[1]}</button>`).join('')}</div>`
            + tabs.filter(t => t[0] !== 'alerts').map(t => `<div class="ipane" data-ipane="${t[0]}"${t[0] === setTab ? '' : ' hidden'}>${t[2].map(f => field(ind, f)).join('')}</div>`).join('')
            + (alertChoices.length ? `<div class="ipane ialert-pane" data-ipane="alerts"${setTab === 'alerts' ? '' : ' hidden'}><div class="ialert-conditions" data-ind-alert-conditions></div><div class="ialert-existing"><div data-ind-alert-list></div></div><div class="ialert-error" data-ind-alert-error></div></div>` : '')
            + (setTab === 'alerts' ? '' : `<div class="if"><button type="button" data-a="def">Reset to Default</button></div>`);
        $('iset').setAttribute('role', 'dialog');
        $('iset').setAttribute('aria-label', D.name + ' settings');
        $('iset').hidden = false;
        $('iset').querySelector('[data-a="close"]').focus({ preventScroll: true });
        appEvents.emit(APP_EVENTS.MODAL_PANEL_OPENED, { panelType: 'indicator' });
        const area = $('cw').getBoundingClientRect(), rr = row.getBoundingClientRect();
        $('iset').style.left = Math.max(0, Math.min(area.width - $('iset').offsetWidth, rr.left - area.left)) + 'px';
        $('iset').style.top = Math.max(0, Math.min(area.height - $('iset').offsetHeight, rr.bottom - area.top + 4)) + 'px';
        const refreshIndicatorAlertList = () => {
            const host = $('iset').querySelector('[data-ind-alert-list]');
            if (!host) return;
            host.replaceChildren();
            const items = alertsHost.summaries(ind.t, copyP(ind.p));
            if (!items.length) return; /* nothing to list: the empty box is hidden by CSS (no placeholder text) */
            items.forEach(item => {
                const card = document.createElement('div'); card.className = 'ialert-existing-item';
                const detail = document.createElement('span'); detail.textContent = `${item.symbol} · ${item.summary} · ${item.interval}`;
                const status = document.createElement('small'); status.textContent = item.status;
                const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = 'Edit'; edit.onclick = () => alertsHost.openById(item.id);
                card.append(detail, status, edit); host.append(card);
            });
        };
        const conditionHost = $('iset').querySelector('[data-ind-alert-conditions]');
        if (conditionHost) {
            const available = alertIndicators().find(i => i.id === ind.id);
            (available ? available.alerts : []).forEach(def => {
                const row = document.createElement('div'); row.className = 'ialert-condition';
                const text = document.createElement('span'); text.textContent = def.short || def.label; text.title = def.label; /* Short text keeps phone rows to one line; the full wording stays in the tooltip and the aria-label. */
                const create = document.createElement('button'); create.type = 'button'; create.dataset.a = 'new-ind-alert'; create.dataset.condition = def.id; create.textContent = 'Create'; create.setAttribute('aria-label', 'Create alert: ' + def.label);
                row.append(text, create); conditionHost.append(row);
            });
        }
        refreshIndicatorAlertList();
        $('iset')._alertRefresh = refreshIndicatorAlertList;
        window.addEventListener('alerts-ui-updated', refreshIndicatorAlertList);
    }
    function changed(ind, keep = true) { ind.anchor = null; style(ind); applyFull(ind); markers(true); legend(); save(); if (keep) remember(ind); warm(); }
    $('iset').addEventListener('input', e => {
        const el = e.target, k = el.dataset.k, ind = inds.find(i => i.id === setId);
        if ((!k && !el.dataset.opacity) || !ind)
            return;
        let v;
        if (el.dataset.opacity) {
            const key = el.dataset.opacity + 'Opacity';
            ind.p[key] = Math.max(0, Math.min(100, +el.value));
            const out = $('iset').querySelector(`[data-opacity-value="${el.dataset.opacity}"]`); if (out) out.textContent = ind.p[key] + '%';
            changed(ind); return;
        }
        if (el.type === 'color' && k) {
            v = el.value; const hex = $('iset').querySelector(`.ihex[data-k="${k}"]`); if (hex) hex.value = v;
        }
        else if (el.classList.contains('ihex')) {
            if (!/^#[0-9a-f]{6}$/i.test(el.value)) return;
            v = el.value; const swatch = $('iset').querySelector(`[data-color-toggle="${k}"] .icolor-swatch`); if (swatch) swatch.style.background = v;
        }
        else if (el.type === 'checkbox')
            v = el.checked;
        else if (el.type === 'number') {
            v = parseFloat(el.value);
            if (isNaN(v))
                return;
            v = Math.min(+el.max, Math.max(+el.min, v));
            if (+el.step === 1)
                v = Math.round(v);
        }
        else
            v = el.value;
        ind.p[k] = v;
        if (M(ind.t).edited) M(ind.t).edited(ind, k);
        changed(ind);
    });
    /* The palette is position:fixed beside the window (see ui/color-panel-placement.js); a transformed or contained ancestor (phone window, multichart cell) becomes its containing block. Reading where it landed at 0,0 gives the offset to subtract, so viewport coordinates stay right everywhere. */
    function placeColorPalette(toggle, panel) { placeColorPanelBesideWindow(panel, toggle, $('iset')); }
    /* A floating palette does not follow the scrolling rows, so it closes instead of drifting away from its chip; the inline phone palette scrolls with its row and stays. */
    $('iset').addEventListener('scroll', e => {
        if (e.target.closest?.('.icolor-panel')) return;
        $('iset').querySelectorAll('.icolor-panel:not([hidden])').forEach(p => { if (getComputedStyle(p).position === 'fixed') p.hidden = true; });
        $('iset').querySelectorAll('[data-color-toggle]').forEach(b => { const panel = $('iset').querySelector(`[data-color-panel="${b.dataset.colorToggle}"]`); if (panel?.hidden) b.setAttribute('aria-expanded', 'false'); });
    }, true);
    function dismissSettings() {
        const opener = $('lg').querySelector(`.lr[data-id="${setId}"] button[data-a="s"]`);
        $('iset').hidden = true;
        setId = 0;
        (opener || $('btnInd')).focus({ preventScroll: true });
    }
    $('iset').addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismissSettings(); }
    });
    $('iset').addEventListener('click', e => {
        const tabBtn = e.target.closest('[data-itab]');
        if (tabBtn) {
            setTab = tabBtn.dataset.itab; store.set(KEYS.isTab, setTab);
            $('iset').querySelectorAll('[data-itab]').forEach(b => { const on = b === tabBtn; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
            $('iset').querySelectorAll('[data-ipane]').forEach(p => { p.hidden = p.dataset.ipane !== setTab; p.querySelectorAll('.icolor-panel').forEach(x => { x.hidden = true; }); });
            return;
        }
        const toggle = e.target.closest('[data-color-toggle]');
        if (toggle) { const k = toggle.dataset.colorToggle, panel = $('iset').querySelector(`[data-color-panel="${k}"]`), wasOpen = panel && !panel.hidden; $('iset').querySelectorAll('.icolor-panel').forEach(p => { p.hidden = true; p.style.position = ''; }); $('iset').querySelectorAll('[data-color-toggle]').forEach(b => b.setAttribute('aria-expanded', 'false')); if (panel && !wasOpen) { panel.hidden = false; panel.style.position = 'fixed'; panel.style.zIndex = '1000'; panel.style.left = '0px'; panel.style.top = '0px'; placeColorPalette(toggle, panel); toggle.setAttribute('aria-expanded', 'true'); } return; }
        const target = e.target.closest('[data-palette]');
        if (target) { const ind = inds.find(i => i.id === setId), k = target.dataset.k, v = target.dataset.palette; if (ind && k) { ind.p[k] = v; if (M(ind.t).edited) M(ind.t).edited(ind, k); const hex = $('iset').querySelector(`.ihex[data-k="${k}"]`), swatch = $('iset').querySelector(`[data-color-toggle="${k}"] .icolor-swatch`); if (hex) hex.value = v; if (swatch) swatch.style.background = v; changed(ind); } return; }
        const action = e.target.closest('button')?.dataset.a, ind = inds.find(i => i.id === setId);
        if (action === 'close') {
            dismissSettings();
        } else if (action === 'new-ind-alert' && ind) {
            const condition = e.target.closest('button').dataset.condition;
            alertsHost.openForIndicator(ind.id, condition);
        } else if (action === 'def' && ind) {
            /* Reset only this indicator type: factory settings for this instance, and forget the remembered ones. */
            forget(ind.t);
            ind.p = copyP(M(ind.t).defaults);
            changed(ind, false);
            openSet(ind, document.querySelector(`.lr[data-id="${ind.id}"]`) || $('lg'));
        }
    });
    /* Drag the RSI value scale at the right edge to zoom its vertical range. */
    INDOSC.bind({ inds: () => inds, M, style, margins });
    /* ---------- Indicators menu ---------- */
    INDMENU.bind(add, M);
    /* Close indicator settings when another modal panel opens */
    appEvents.on(APP_EVENTS.MODAL_PANEL_OPENED, ({ panelType }) => {
        if (panelType !== 'indicator' && !$('iset').hidden) {
            $('iset').hidden = true;
            setId = 0;
        }
    });
    document.addEventListener('pointerdown', e => {
        if (!$('btnInd').contains(e.target) && !$('imenu').contains(e.target)) {
            $('imenu').hidden = true;
            $('btnInd').setAttribute('aria-expanded', 'false');
        }
        if (!$('iset').contains(e.target) && !e.target.closest('#lg,.al-create-backdrop')) {
            $('iset').hidden = true;
            setId = 0;
        }
    }, true);
    function add(t) {
        if (M(t).vol && inds.some(i => i.t === t))
            return;
        const ind = { t, p: remembered(t), v: true };
        create(ind);
        inds.push(ind);
        margins();
        applyFull(ind);
        legend();
        save();
        warm();
    }
    /* ---------- History warm-up ----------
       Long averages (e.g. EMA 250) need far more candles than the first request returns.
       Pre-load older candles right away, so the line is complete and its last value is final before the user scrolls. */
    const need = () => Math.min(MAXNEED, inds.reduce((a, i) => Math.max(a, M(i.t).need(i.p)), 0));
    function warm() {
        clearTimeout(wt);
        wt = setTimeout(() => {
            if (inds.length && state.data.length < need())
                loadOlder(); /* loadOlder -> IND.full() -> warm() again until enough candles or no more history */
        }, 0);
    }
    /* ---------- API used by app.js ---------- */
    let tn = 0; /* candle count at the last calculation (a change means a new candle -> full recalc) */
    function full() {
        tn = state.data.length;
        inds.forEach(applyFull);
        if (inds.length)
            markers(true);
        vals();
        warm();
    }
    /* Coalesce bursts of trade/kline events; a candle-count change switches from tail updates to a full recalculation. */
    function tick() {
        if (tt || !inds.length)
            return;
        tt = setTimeout(() => { tt = 0; const n = state.data.length, f = n !== tn; tn = n; inds.forEach(i => f ? applyFull(i) : apply(i, false)); vals(); }, 100);
    }
    /* Called every animation frame: per-indicator hooks (e.g. the RSI value badge on the right edge) */
    function frame() {
        /* The main price axis keeps drawing its ticks through the oscillator panes; cover that part of the axis
           (the panes show their own labels), so coin prices never appear next to RSI / DMI. */
        const vis = inds.filter(i => i.v && M(i.t).osc && i.pane);
        if (vis.length) {
            const H = $('cw').clientHeight - ((chart.timeScale().height && chart.timeScale().height()) || 28), top = Math.round(Math.min(...vis.map(i => i.pane[0])) * H);
            axMask.hidden = false;
            axMask.style.top = top + 'px';
            axMask.style.height = Math.max(0, H - top) + 'px';
            axMask.style.width = chart.priceScale('right').width() + 'px';
        } else axMask.hidden = true;
        const ctx = { H: $('cw').clientHeight, W: chart.priceScale('right').width() + 'px' };
        for (const i of inds) {
            const m = M(i.t);
            m.frame && m.frame(i, ctx);
        }
    }
    function clear() { tn = 0; inds.forEach(i => { i.s.forEach(s => s.setData([])); i.last = null; if (i.pln) { i.s[0].removePriceLine(i.pln); i.pln = null; } i.st = null; i.anchor = null; i.settled = false; const m = M(i.t); if (m.clear) m.clear(i); }); markers(true); vals(); }
    function colors() { inds.filter(i => i.t === 'volume').forEach(i => apply(i, true)); }
    /* Restore saved indicators */
    const migrate = store.get(KEYS.indsV, 0) < 2; /* one-time: line width defaults to 1 for every indicator */
    store.set(KEYS.indsV, 2);
    function restore(migrating) {
        store.get(KEYS.inds, []).filter(x => M(x.t)).forEach(x => {
            const ind = { t: x.t, p: Object.assign({}, M(x.t).defaults, x.p), v: x.v !== false };
            /* DMI: earlier default colours (green / red / blue) -> TradingView's (blue / orange / red) */
            if (x.t === 'dmi' && (ind.p.ca === '#ff9800' || (ind.p.cp === '#26a69a' && ind.p.cm === '#ef5350' && /^#2962ff$/i.test(ind.p.ca)))) Object.assign(ind.p, { cp: '#2962FF', cm: '#FF6D00', ca: '#F23645' });
            if (migrating && 'w' in ind.p)
                ind.p.w = 1;
            create(ind);
            inds.push(ind);
        });
        margins();
        legend();
    }
    restore(migrate);
    /* Multi-chart: the indicator list is shared by every chart. Another chart (another page of the same app) saved a change -> rebuild this chart's
       indicators from storage. Nothing is saved here, so the charts can never ping-pong. */
    /* Storage events rebuild series objects because chart series are pane-local resources, not serializable shared state. */
    /* Recreate chart-local series from shared storage instead of sharing series objects between iframe charts. */
    function reload() {
        inds.forEach(i => { i.s.forEach(s => chart.removeSeries(s)); M(i.t).destroy && M(i.t).destroy(i); if (i.pln) i.pln = null; });
        inds = [];
        $('iset').hidden = true;
        setId = 0;
        restore(false);
        markers(true);
        if (state.data.length)
            full();
    }
    let relT = 0;
    addEventListener('storage', e => {
        if (e.key !== KEYS.inds)
            return;
        clearTimeout(relT);
        relT = setTimeout(reload, 60); /* a settings slider saves on every move: rebuild once it settles */
    });
    /* Remove every indicator at once (no confirmation) */
    function removeAll() {
        inds.forEach(i => { i.s.forEach(s => chart.removeSeries(s)); M(i.t).destroy && M(i.t).destroy(i); });
        inds = [];
        $('iset').hidden = true;
        setId = 0;
        margins();
        markers(true);
        legend();
        save();
    }
    /* Show / hide every indicator at once (used by the drawing toolbar's eye menu) */
    function setVisible(show) {
        inds.forEach(i => { i.v = show; style(i); });
        markers(true);
        legend();
        save();
    }
    /* ---------- Alerts: every indicator declares its OWN alert conditions (module.alerts) ----------
       { id, label, params?: [{ k, l, min, max, step, def }], available?: settings => bool, hidden?: true, test(ctx, params) -> bool }
       `hidden` keeps an old condition id working for alerts saved earlier without offering it again; `available` hides conditions that need a
       setting (e.g. smoothing on). `params` are values of the ALERT (a level, a distance), stored with it, not indicator settings. */
    const publicAlertDef = d => ({ id: d.id, label: d.label, params: (d.params || []).map(x => ({ k: x.k, l: x.l, min: x.min, max: x.max, step: x.step, def: x.def })), group: d.group || '' });
    const alertIndicators = () => inds.filter(i => Array.isArray(M(i.t).alerts) && M(i.t).alerts.some(a => !a.hidden))
        .map(i => ({ id: i.id, indicator: i.t, name: M(i.t).name, settings: copyP(i.p), alerts: M(i.t).alerts.filter(a => !a.hidden && (!a.available || a.available(i.p))).map(publicAlertDef) }));
    const { alertConfigError, alertSignalsFor } = INDALERT.create(M, copyP);
    const count = () => inds.length;
    const allHidden = () => inds.length > 0 && inds.every(i => !i.v);
    return { setMainMargins, full, tick, clear, colors, frame, removeAll, need, setVisible, count, allHidden, reload, alertSignalsFor, alertConfigError, alertIndicators };
})();

features.indicators = IND;

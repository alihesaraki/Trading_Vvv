import { placeColorPanelBesideWindow } from "../../ui/color-panel-placement.js";
import { ColorPalette } from '../../chart/color-palette.js';
import { el, esc2, drTab, setDrTab, getPath, setPath, hexOf } from './panel-shared.js';
import { TOOL_MAP } from '../runtime/registry.js';
import { fmtPrice } from '../core/math.js';
import { tzName, toWall, fromWall } from './wall-time.js';
import { hostAlerts, hostMenu } from '../host.js';
import { appEvents, APP_EVENTS } from '../../core/events.js';
export const withSettings = Base => class extends Base {
  /* Per-drawing settings dialog, its field rows and the context menu (methods of DrawingUI). */
  /* ---------- settings dialog ---------- */
  /* Settings edit the live drawing inside one store transaction; closing the dialog commits it as a single undo step. */
  openSettings(d2) {
    this.closeSettings();
    const def = TOOL_MAP[d2.type], p = el("div", "dr-set");
    p.setAttribute('role', 'dialog');
    p.setAttribute('aria-label', def.label + ' settings');
    this.settings = p;
    this.settingsId = d2.id;
    appEvents.emit(APP_EVENTS.MODAL_PANEL_OPENED, { panelType: 'drawing' });
    p.innerHTML = `<div class="dr-sh"><b>${esc2(def.label)}</b><button class="dr-x" type="button" title="Close" aria-label="Close" data-dr-ui>\u2715</button></div><div class="dr-tabs" role="tablist" data-dr-ui></div><div class="dr-sb dr-sb-style"></div><div class="dr-sb dr-sb-coords" hidden></div><div class="dr-sb dr-alert-pane" hidden><div class="dr-alert-state"></div><div class="dr-alert-list"></div><div class="dr-alert-actions"><button type="button" class="primary" data-dr-alert-create>Create alert</button><button type="button" data-dr-alert-manage>Manage all alerts</button></div></div>
    <div class="dr-sf"><button type="button" data-a="def" data-dr-ui>Reset to Default</button><button data-a="ok" class="pri" data-dr-ui>Done</button></div>`;
    const body = p.querySelector(".dr-sb-style"), cbody = p.querySelector(".dr-sb-coords"), abody = p.querySelector(".dr-alert-pane"), tabs = p.querySelector(".dr-tabs");
    this.store.begin();
    const rows = [];
    const live = () => {
      this.store.saveToolDefaults(d2); /* every change is remembered for the next drawing of this tool */
      this.store.touch();
      rows.forEach((r) => r.sync?.());
    };
    for (const f of colorFieldsTogether(def.fields)) {
      if (f.when && !f.when(d2)) continue;
      const r = this.fieldRow(d2, f, live);
      rows.push(r);
      body.appendChild(r);
    }
    /* ---- Alerts tab: attached alerts are managed from the drawing itself. ---- */
    const refreshDrawingAlerts = () => {
      const items = hostAlerts.summariesForDrawing(d2.id);
      const state = abody.querySelector(".dr-alert-state"), list = abody.querySelector(".dr-alert-list");
      state.textContent = `${items.length} alert${items.length === 1 ? "" : "s"} attached to this drawing`;
      list.replaceChildren();
      if (!items.length) { const empty = el("div", "dr-alert-item"); empty.innerHTML = `<b>No alerts yet</b><span>Create an alert to monitor price interaction with this drawing.</span>`; list.append(empty); }
      items.forEach(item => { const row = el("div", "dr-alert-item"), title = el("b", "", `${item.symbol} · ${item.summary}`), meta = el("span", "", item.status), edit = el("button", "", "Edit"); edit.type = "button"; edit.onclick = () => hostAlerts.openById(item.id); row.append(title, meta, edit); list.append(row); });
    };
    abody.querySelector("[data-dr-alert-create]").onclick = () => hostAlerts.openForDrawing(d2);
    abody.querySelector("[data-dr-alert-manage]").onclick = () => hostAlerts.openManager();
    refreshDrawingAlerts();
    window.addEventListener('alerts-ui-updated', refreshDrawingAlerts);
    p._refreshDrawingAlerts = refreshDrawingAlerts;
    /* ---- Coordinates tab: one aligned row per anchor point (price + date/time in the chart's time zone) ---- */
    const hasCoords = !def.hideCoords && d2.points.length, showTime = def.group !== "lines";
    if (hasCoords) {
      const pts2 = el("div", "dr-pts"), n = d2.points.length, dec = this.c.m.decimals();
      pts2.innerHTML = `<div class="dr-cr dr-cr-h"><span></span><span>Price</span>${showTime ? "<span>Time</span>" : ""}</div>`;
      if (!showTime) pts2.classList.add("no-time");
      const names = n === 2 ? ["Start", "End"] : n === 3 ? ["A", "B", "C"] : null;
      d2.points.forEach((a, i) => {
        const row = el("div", "dr-cr");
        row.innerHTML = `<span title="Point ${i + 1}">${names ? names[i] : "P" + (i + 1)}</span>`;
        const pr = el("input");
        pr.type = "number";
        pr.step = "any";
        pr.value = fmtPrice(a.price, dec);
        pr.title = "Price";
        pr.onchange = () => {
          if (Number.isFinite(+pr.value) && pr.value !== "") {
            d2.points[i].price = +pr.value;
            live();
          }
        };
        const tm = showTime ? el("input") : null;
        if (tm) tm.type = "datetime-local";
        if (tm) {
          tm.step = "1";
          tm.title = "Time (" + tzName() + ")";
          tm.value = toWall(a.time);
          tm.onchange = () => {
            const t = fromWall(tm.value);
            if (Number.isFinite(t)) {
              d2.points[i].time = t;
              live();
            }
          };
        }
        row.sync = () => {
          if (document.activeElement !== pr) pr.value = fmtPrice(d2.points[i].price, dec);
          if (tm && document.activeElement !== tm) tm.value = toWall(d2.points[i].time);
        };
        rows.push(row);
        tm ? row.append(pr, tm) : row.append(pr);
        pts2.appendChild(row);
      });
      cbody.appendChild(pts2);
    }
    /* ---- tabs (Style / Coordinates), TradingView-style; a single pane needs no tab bar ---- */
    const hasStyle = body.children.length > 0;
    const hasAlerts = hostAlerts.canOpenForDrawing() && hostAlerts.canAlertOnDrawing(d2);
    const showTab = (id) => {
      if (id === "coords" && !hasCoords) id = hasStyle ? "style" : "alerts";
      if (id === "style" && !hasStyle) id = hasCoords ? "coords" : "alerts";
      if (id === "alerts" && !hasAlerts) id = hasCoords ? "coords" : "style";
      if (id === "alerts") refreshDrawingAlerts();
      setDrTab(id);
      body.hidden = id !== "style";
      cbody.hidden = id !== "coords";
      abody.hidden = id !== "alerts";
      tabs.querySelectorAll("button").forEach((x) => {
        const on = x.dataset.tab === id;
        x.classList.toggle("on", on);
        x.setAttribute("aria-selected", String(on));
      });
    };
    const tabDefs = [["style", "Style", hasStyle], ["coords", "Coordinates", hasCoords], ["alerts", "Alerts", hasAlerts]].filter(x => x[2]);
    if (tabDefs.length > 1) {
      for (const [id, label] of tabDefs) {
        const tb = el("button", "", label);
        tb.type = "button";
        tb.dataset.tab = id;
        tb.setAttribute("role", "tab");
        tb.onclick = () => showTab(id);
        tabs.appendChild(tb);
      }
    } else tabs.hidden = true;
    showTab(drTab);
    /* Draggable: grab the title bar (same behaviour as the indicator settings panel). */
    const head = p.querySelector(".dr-sh");
    head.setAttribute("data-dr-ui", "");
    head.style.cursor = "move";
    head.style.userSelect = "none";
    head.style.touchAction = "none";
    let dragS = null;
    head.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      const hr = this.host.getBoundingClientRect(), pr = p.getBoundingClientRect();
      dragS = { x: e.clientX, y: e.clientY, left: pr.left - hr.left, top: pr.top - hr.top, w: pr.width, h: pr.height, hw: hr.width, hh: hr.height };
      head.setPointerCapture?.(e.pointerId);
      e.preventDefault();
      e.stopPropagation();
    });
    head.addEventListener("pointermove", (e) => {
      if (!dragS) return;
      const l = Math.max(0, Math.min(dragS.hw - dragS.w, dragS.left + e.clientX - dragS.x));
      const t = Math.max(0, Math.min(dragS.hh - Math.min(dragS.h, dragS.hh), dragS.top + e.clientY - dragS.y));
      p.style.left = l + "px";
      p.style.top = t + "px";
    });
    const endDrag = () => { dragS = null; };
    head.addEventListener("pointerup", endDrag);
    head.addEventListener("pointercancel", endDrag);
    const close = () => this.closeSettings();
    p.querySelector(".dr-x").onclick = close;
    p.querySelector("[data-a=ok]").onclick = close;
    p.querySelector("[data-a=def]").onclick = () => {
      const left = p.style.left, top = p.style.top;
      this.store.resetTool(d2);
      this.openSettings(d2); /* rebuild the form with the original values, keeping the window where the user put it */
      if (this.settings && left) { this.settings.style.left = left; this.settings.style.top = top; }
    };
    this.host.appendChild(p);
    /* Keep the floating settings window inside its chart host and out of the watchlist's footprint. */
    requestAnimationFrame(() => {
      if (!p.isConnected) return;
      const hostRect = this.host.getBoundingClientRect();
      const panelRect = p.getBoundingClientRect();
      const watchlist = document.querySelector('#side:not(.hidden)');
      const watchRect = watchlist?.getBoundingClientRect();
      let left = Math.max(8, panelRect.left - hostRect.left);
      let top = Math.max(8, panelRect.top - hostRect.top);
      if (watchRect && panelRect.right > watchRect.left && panelRect.left < watchRect.right
          && panelRect.bottom > watchRect.top && panelRect.top < watchRect.bottom) {
        const leftOfWatchlist = watchRect.left - hostRect.left - panelRect.width - 12;
        left = leftOfWatchlist >= 8 ? leftOfWatchlist : Math.max(8, Math.min(left, watchRect.left - hostRect.left - panelRect.width - 8));
      }
      left = Math.min(left, Math.max(8, hostRect.width - panelRect.width - 8));
      top = Math.min(top, Math.max(8, hostRect.height - Math.min(panelRect.height, hostRect.height) - 8));
      p.style.left = `${left}px`;
      p.style.top = `${top}px`;
    });
    p.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") close();
    });
  }

  closeSettings() {
    if (this.settings) {
      if (this.settings._refreshDrawingAlerts) window.removeEventListener('alerts-ui-updated', this.settings._refreshDrawingAlerts);
      this.settings.remove();
      this.settings = null;
      this.store.end();
    }
  }

  /* Field descriptors are supplied by each tool, keeping this renderer generic across different drawing types. */
  fieldRow(d2, f, live) {
    const row = el("div", "dr-row");
    row.innerHTML = `<span>${esc2(f.label)}</span>`;
    const m = this.c.m;
    const v = f.get ? f.get(d2, m) : getPath(d2, f.key);
    const set = (x) => {
      if (f.set) f.set(d2, x, m);
      else setPath(d2, f.key, x);
      live();
    };
    let inp;
    switch (f.type) {
      case "color": {
        const wrap = el("div", "dr-color-control");
        const toggle = el("button", "icolor-toggle", `<span class="icolor-swatch" style="background:${hexOf(v)}"></span>${esc2(f.label)}`); toggle.type = "button"; toggle.setAttribute("aria-expanded", "false"); toggle.setAttribute("aria-label", f.label);
        const panel = el("div", "dr-color-panel"); panel.hidden = true;
        panel.innerHTML = `${ColorPalette.html((c) => `data-draw-color="${c}"`)}<label>HEX <input type="text" class="ihex" value="${hexOf(v)}" maxlength="7"></label><div class="iopacity"><span>Opacity</span><input type="range" min="0" max="100" value="${d2.style.opacity ?? 100}"><output>${d2.style.opacity ?? 100}%</output></div>`;
        toggle.onclick = () => {
          panel.hidden = !panel.hidden;
          toggle.setAttribute("aria-expanded", String(!panel.hidden));
          if (panel.hidden) return;
          placeColorPanelBesideWindow(panel, toggle, toggle.closest(".dr-set") || toggle);
          /* The popover is fixed beside the window and does not follow the scrolling rows, so scrolling closes it. */
          toggle.closest(".dr-sb")?.addEventListener("scroll", () => { panel.hidden = true; toggle.setAttribute("aria-expanded", "false"); }, { once: true });
        };
        const update = (hex) => { set(hex); toggle.querySelector(".icolor-swatch").style.background = hex; panel.querySelector(".ihex").value = hex; };
        panel.querySelectorAll("[data-draw-color]").forEach((b) => b.onclick = () => update(b.dataset.drawColor));
        const hi = panel.querySelector(".ihex"); hi.onchange = () => { if (/^#[0-9a-f]{6}$/i.test(hi.value)) update(hi.value); else hi.value = hexOf(f.get ? f.get(d2, m) : getPath(d2, f.key)); };
        const range = panel.querySelector('input[type="range"]'), out = panel.querySelector("output");
        range.onpointerdown = () => live();
        range.oninput = () => { d2.style.opacity = Math.max(0, Math.min(100, +range.value)); out.textContent = range.value + "%"; live(); };
        if (f.noOpacity) range.parentElement.remove();
        inp = wrap; wrap.append(toggle, panel); break;
      }
      case "number": {
        const i = el("input");
        i.type = "number";
        i.value = String(v);
        if (f.min != null) i.min = String(f.min);
        if (f.max != null) i.max = String(f.max);
        i.step = String(f.step ?? 1);
        i.onchange = () => {
          let n = +i.value;
          if (!Number.isFinite(n)) return;
          if (f.min != null) n = Math.max(f.min, n);
          if (f.max != null) n = Math.min(f.max, n);
          i.value = String(n);
          set(n);
          if (f.get) i.value = String(f.get(d2, m));
        };
        if (f.get) row.sync = () => {
          if (document.activeElement !== i) i.value = String(f.get(d2, m));
        };
        inp = i;
        break;
      }
      case "bool": {
        const i = el("input");
        i.type = "checkbox";
        i.checked = !!v;
        i.onchange = () => set(i.checked);
        inp = i;
        break;
      }
      case "select": {
        const i = el("select");
        i.innerHTML = (f.options ?? []).map((o) => {
          const [val, lab] = Array.isArray(o) ? o : [o, o];
          return `<option value="${esc2(val)}" ${val === v ? "selected" : ""}>${esc2(lab)}</option>`;
        }).join("");
        i.onchange = () => set(i.value);
        inp = i;
        break;
      }
      case "text": {
        const i = el("input");
        i.type = "text";
        i.value = v ?? "";
        i.oninput = () => set(i.value);
        inp = i;
        break;
      }
      case "textarea": {
        const i = el("textarea");
        i.rows = 3;
        i.value = v ?? "";
        i.oninput = () => set(i.value);
        inp = i;
        break;
      }
      case "levels": {
        const wrap = el("div", "dr-lv");
        row.classList.add("col");
        v.forEach((l) => {
          const r = el("div", "dr-lr"), cb = el("input");
          cb.type = "checkbox";
          cb.checked = l.on;
          cb.onchange = () => {
            l.on = cb.checked;
            live();
          };
          const nv = el("input");
          nv.type = "number";
          nv.step = "any";
          nv.value = String(l.v);
          nv.onchange = () => {
            if (Number.isFinite(+nv.value)) {
              l.v = +nv.value;
              live();
            }
          };
          const colorRow = this.fieldRow(d2, { type: 'color', label: 'Level color', noOpacity: true, get: () => l.color, set: (_, hex) => { l.color = hex; } }, live);
          r.append(cb, nv, colorRow.querySelector('.dr-color-control'));
          wrap.appendChild(r);
        });
        inp = wrap;
        break;
      }
    }
    row.appendChild(inp);
    return row;
  }

  /* ---------- tiny context menu (falls back if app's showMenu is unavailable) ---------- */
  menu(x, y, items, railAnchor) {
    const above = !!railAnchor && matchMedia('(max-width: 743px), (pointer: coarse) and (max-height: 500px)').matches;
    if (above) { x = railAnchor.left; y = railAnchor.top - 4; }
    this.closeFly?.();
    this.fallbackMenu?.remove();
    const showMenu = hostMenu();
    if (showMenu) {
      showMenu(x, y, items, { above });
      return;
    }
    const m = el("div", "dr-menu");
    m.style.left = x + "px";
    m.style.top = y + "px";
    items.forEach(([t, fn]) => {
      const b = el("button", "", esc2(t));
      b.onclick = () => {
        m.remove();
        fn();
      };
      m.appendChild(b);
    });
    this.fallbackMenu = m;
    m.classList.toggle('rail-menu', above);
    document.body.appendChild(m);
    if (above) {
      m.style.left = Math.max(4, Math.min(x, innerWidth - m.offsetWidth - 4)) + 'px';
      m.style.top = Math.max(4, y - m.offsetHeight) + 'px';
    }
    const off = (e) => {
      if (!m.contains(e.target)) {
        m.remove();
        document.removeEventListener("pointerdown", off, true);
      }
    };
    document.addEventListener("pointerdown", off, true);
  }
};

/* "Text color" is shown directly under the main "Color" row so the two colour pickers sit together. */
function colorFieldsTogether(fields) {
  const textIndex = fields.findIndex((f) => f.key === "style.textColor");
  const colorIndex = fields.findIndex((f) => f.key === "style.color");
  if (textIndex < 0 || colorIndex < 0 || textIndex === colorIndex + 1) return fields;
  const ordered = fields.filter((_, i) => i !== textIndex);
  ordered.splice(ordered.indexOf(fields[colorIndex]) + 1, 0, fields[textIndex]);
  return ordered;
}

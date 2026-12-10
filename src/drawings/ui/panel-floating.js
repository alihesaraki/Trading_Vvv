import { placeColorPanelBesideWindow } from '../../ui/color-panel-placement.js';
import { ColorPalette } from '../../chart/color-palette.js';
import { el, hexOf } from './panel-shared.js';
import { TOOL_MAP } from '../runtime/registry.js';
import { icon } from './icons.js';
import { hostAlerts } from '../host.js';
export const withFloating = Base => class extends Base {
  /* Floating style toolbar above the selected drawing and inline text editing (methods of DrawingUI; see panel.js). */
  /* The floating bar follows the selected geometry, but remains separate from the left tool palette and settings dialog. */
  updateFloating() {
    const sel = this.c.selected();
    if (!sel.length || this.c.draft || this.c.tool) {
      this.fb.hidden = true;
      this.fbKey = "";
      return;
    }
    const box = this.c.selectionBox();
    if (!box) {
      this.fb.hidden = true;
      return;
    }
    const d2 = sel[0], def = TOOL_MAP[d2.type];
    const key = sel.map((x2) => x2.id).join() + d2.locked + sel.length + d2.style.color + d2.style.width + d2.style.dash + d2.style.fill;
    if (key !== this.fbKey) {
      this.fbKey = key;
      const hasFill = def.fields.some((f) => f.key === "style.fill"), hasLine = def.fields.some((f) => f.key === "style.color");
      this.fb.innerHTML = "";
      const add = (n) => this.fb.appendChild(n);
      const addColorPicker = (key2, title) => {
        const wrap = el("div", "dr-float-color");
        const toggle = el("button", "icolor-toggle", `<span class="icolor-swatch" style="background:${hexOf(d2.style[key2])}"></span><span class="dr-fb-label">${title}</span>`);
        toggle.title = title;
        toggle.type = "button"; toggle.setAttribute("aria-expanded", "false");
        const panel = el("div", "dr-color-panel"); panel.hidden = true;
        panel.innerHTML = `${ColorPalette.html((c) => `data-float-color="${c}"`)}<label>HEX <input type="text" class="ihex" value="${hexOf(d2.style[key2])}" maxlength="7"></label><div class="iopacity"><span>Opacity</span><input type="range" min="0" max="100" value="${d2.style.opacity ?? 100}"><output>${d2.style.opacity ?? 100}%</output></div>`;
        toggle.onclick = () => { const open = panel.hidden; this.fb.querySelectorAll(".dr-color-panel").forEach((x2) => x2.hidden = true); this.fb.querySelectorAll(".dr-float-color .icolor-toggle").forEach((x2) => x2.setAttribute("aria-expanded", "false")); panel.hidden = !open; toggle.setAttribute("aria-expanded", String(open)); if (open) { panel.removeAttribute('style'); if (matchMedia('(max-width: 743px), (pointer: coarse) and (max-height: 500px)').matches) placeColorPanelBesideWindow(panel, toggle, toggle); } };
        const setColor = (hex) => { this.store.begin(); sel.forEach((x2) => { x2.style[key2] = hex; if (key2 === "color" && !hasFill) x2.style.fill = hex; }); sel.forEach((x2) => this.store.saveToolDefaults(x2)); this.store.touch(); this.store.end(); toggle.querySelector(".icolor-swatch").style.background = hex; panel.querySelector(".ihex").value = hex; };
        panel.querySelectorAll("[data-float-color]").forEach((b) => b.onclick = () => setColor(b.dataset.floatColor));
        const hex = panel.querySelector(".ihex"); hex.onchange = () => { if (/^#[0-9a-f]{6}$/i.test(hex.value)) setColor(hex.value); else hex.value = hexOf(d2.style[key2]); };
        const range = panel.querySelector('input[type="range"]'), output = panel.querySelector("output");
        range.onpointerdown = () => this.store.begin();
        range.oninput = () => { const opacity = Math.max(0, Math.min(100, +range.value)); sel.forEach((x2) => { x2.style.opacity = opacity; this.store.saveToolDefaults(x2); }); this.store.touch(); output.textContent = opacity + "%"; };
        range.onchange = () => this.store.end();
        wrap.append(toggle, panel); add(wrap);
      };
      if (hasLine) addColorPicker("color", "Color");
      if (hasFill) addColorPicker("fill", "Fill");
      if (def.fields.some((f) => f.key === "style.width")) {
        const w3 = el("select");
        w3.title = "Line width";
        w3.innerHTML = [1, 2, 3, 4, 6].map((n) => `<option ${n === d2.style.width ? "selected" : ""}>${n}</option>`).join("");
        w3.onchange = () => this.store.mutate(() => sel.forEach((x2) => {
          x2.style.width = +w3.value;
          this.store.saveToolDefaults(x2);
        }));
        add(w3);
        const ds = el("select");
        ds.title = "Line style";
        ds.innerHTML = ["solid", "dashed", "dotted"].map((n) => `<option ${n === d2.style.dash ? "selected" : ""}>${n}</option>`).join("");
        ds.onchange = () => this.store.mutate(() => sel.forEach((x2) => {
          x2.style.dash = ds.value;
          this.store.saveToolDefaults(x2);
        }));
        add(ds);
      }
      const mk2 = (ic, t, fn) => {
        const b = el("button", "dr-fbb", icon(ic, 16));
        b.title = t;
        b.onclick = fn;
        add(b);
      };
      mk2("gear", "Settings", () => this.openSettings(d2));
      if (hostAlerts.canAlertOnDrawing(d2)) {
        const hasAlert = () => hostAlerts.hasDrawingAlert(d2);
        mk2("bell", "", () => {
          hostAlerts.toggleDrawingAlert(d2);
          syncBell();
        });
        const bell = this.fb.lastElementChild;
        bell.classList.add("dr-alert-action");
        const syncBell = () => {
          const active = hasAlert();
          bell.classList.toggle("is-active", active && hostAlerts.summariesForDrawing(d2.id).some(item => item.status === 'Active'));
          bell.title = active ? "Delete alert on this drawing" : "Add alert on this drawing";
          bell.setAttribute("aria-pressed", String(active));
        };
        syncBell();
        const onAlertsChanged = () => { if (bell.isConnected) syncBell(); else window.removeEventListener("alerts-ui-updated", onAlertsChanged); };
        window.addEventListener("alerts-ui-updated", onAlertsChanged);
      }
      mk2(d2.locked ? "lock" : "unlock", d2.locked ? "Unlock" : "Lock", () => this.store.mutate(() => {
        const v = !d2.locked;
        sel.forEach((x2) => {
          x2.locked = v;
        });
      }));
      mk2("eyeoff", "Hide", () => {
        this.store.mutate(() => sel.forEach((x2) => {
          x2.hidden = true;
        }));
        this.c.selection.clear();
        this.c.hooks.changed?.();
      });
      mk2("copy", "Clone (Ctrl+D)", () => this.c.duplicateSelection());
      mk2("trash", "Delete (Del)", () => this.c.deleteSelection(true));
    }
    this.fb.hidden = false;
    const hr = this.host.getBoundingClientRect(), sr = this.c.svg.getBoundingClientRect();
    this.fb.style.setProperty('--plot-tools-width', `${Math.max(0, sr.width - 8)}px`);
    const w2 = this.fb.offsetWidth, h = this.fb.offsetHeight;
    let x = sr.left - hr.left + box.x + box.w / 2 - w2 / 2, y = sr.top - hr.top + box.y - h - 10;
    if (y < 4) y = sr.top - hr.top + box.y + box.h + 10;
    x = Math.max(sr.left - hr.left + 4, Math.min(x, sr.left - hr.left + sr.width - w2 - 4));
    y = Math.max(4, Math.min(y, hr.height - h - 40));
    this.fb.style.left = x + "px";
    this.fb.style.top = y + "px";
  }

  /* ---------- text editor ---------- */
  /* Inline text editing writes content to the selected drawing; it is not part of the reusable tool-style defaults. */
  editText(d2) {
    const box = this.c.selectionBox(), sr = this.c.svg.getBoundingClientRect(), hr = this.host.getBoundingClientRect();
    const ta = el("textarea", "dr-ta");
    ta.value = d2.props.text ?? "";
    ta.rows = 2;
    ta.style.left = sr.left - hr.left + (box?.x ?? 40) + "px";
    ta.style.top = sr.top - hr.top + (box?.y ?? 40) + "px";
    this.host.appendChild(ta);
    ta.focus();
    ta.select();
    let done = false;
    const end = (ok) => {
      if (done) return;
      done = true;
      if (ok && ta.value !== d2.props.text) this.store.update(d2.id, (x) => {
        x.props.text = ta.value || " ";
      });
      ta.remove();
    };
    ta.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        end(true);
      }
      if (e.key === "Escape") end(false);
    };
    ta.onblur = () => end(true);
  }
};

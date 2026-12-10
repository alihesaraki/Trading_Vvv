/* ---------- ColorPalette: reusable 8 x 8 colour picker palette ----------
   ColorPalette.html(attrsFor)  -> markup (attrsFor(hex) returns the data-* attributes that tell the caller's own click handler what the swatch does)
   ColorPalette.mount(el, attrsFor) -> same markup injected into an element
   Clicking any swatch ALSO copies its HEX code to the clipboard (one delegated listener, installed once). */
const colorPalette = [
  // Light to dark: neutrals, then the seven rainbow hues. Column six is the pure hue.
  ["#FFFFFF", "#EEEEEE", "#DADADA", "#BDBDBD", "#999999", "#666666", "#333333", "#000000"],
  ["#FF94B0", "#FF7694", "#FF6677", "#FF525D", "#FF343C", "#FF0000", "#D92020", "#AB1515"],
  ["#FFCA86", "#FFC376", "#FFBC62", "#FFB84D", "#FFB135", "#FFA500", "#E28B00", "#AF6600"],
  ["#FFFF85", "#FFFF70", "#FFFF58", "#FFFF43", "#FFFF26", "#FFFF00", "#D9C700", "#AB9600"],
  ["#95F5AB", "#79F894", "#60FB7B", "#47FD5D", "#2BFF3E", "#00FF00", "#00C320", "#008F21"],
  ["#90C8FF", "#76B8FF", "#5EA8FF", "#4496FF", "#2B82FF", "#0066FF", "#0053D6", "#003EAB"],
  ["#BAABFF", "#AA98FF", "#9A84FC", "#8871F8", "#775BF3", "#6342EE", "#5133C9", "#42299F"],
  ["#E8A1FF", "#E48DFF", "#DD78FD", "#D764FB", "#D04EF8", "#C536F5", "#A525D2", "#831BA6"]
];
/* IIFE keeps the clipboard helpers private; only the palette data and the three public helpers are returned */
export const ColorPalette = (function () {
    const flat = colorPalette.flat();
    function copyText(text) {
        if (navigator.clipboard && window.isSecureContext)
            return navigator.clipboard.writeText(text).then(() => true, () => legacy(text));
        return Promise.resolve(legacy(text)); /* file:// and http pages have no async clipboard API */
    }
    /* Fallback for insecure contexts: copy through a hidden, selected <textarea> (execCommand is deprecated but is the only option there) */
    function legacy(text) {
        const ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
        document.body.appendChild(ta); ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        ta.remove();
        return ok;
    }
    function html(attrsFor) {
        return `<div class="ipal cp" role="group" aria-label="Color palette">${colorPalette.map(row => row.map(c => `<button type="button" class="cp-sw" ${attrsFor ? attrsFor(c) : ''} data-cp-hex="${c}" title="${c} (click to apply and copy)" aria-label="${c}"><span class="cp-box" style="background:${c}"></span></button>`).join('')).join('')}</div>`;
    }
    function mount(el, attrsFor) { el.innerHTML = html(attrsFor); return el; }
    document.addEventListener('click', e => {
        const b = e.target.closest && e.target.closest('.cp-sw');
        if (!b) return;
        const hex = b.dataset.cpHex;
        Promise.resolve(copyText(hex)).then(ok => {
            if (!ok) return;
            b.classList.add('cp-copied'); /* brief highlight; the HEX is still in the tooltip */
            setTimeout(() => b.classList.remove('cp-copied'), 600);
        });
    });
    return { colors: colorPalette, flat, html, mount, copy: copyText };
})();
window.COLOR_PALETTE = ColorPalette.flat; /* flat list kept for older callers */

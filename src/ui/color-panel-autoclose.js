/* Every colour palette popover stays open only while a colour is being chosen: a press anywhere outside the palette
   (and outside its own chip, which toggles it) closes it. The indicator, drawing-settings and floating-toolbar palettes
   share this rule; the chart-settings palette closes itself in candle-colors.js. */
const PALETTE_SELECTOR = '.icolor-panel:not([hidden]), .dr-color-panel:not([hidden])';

function closePalette(panel) {
    panel.hidden = true;
    /* The chip is a sibling inside the same wrapper as the palette. */
    panel.parentElement?.querySelectorAll('.icolor-toggle[aria-expanded="true"]').forEach(chip => chip.setAttribute('aria-expanded', 'false'));
}

document.addEventListener('pointerdown', event => {
    for (const panel of document.querySelectorAll(PALETTE_SELECTOR)) {
        const owner = panel.parentElement;
        if (owner?.contains(event.target)) continue; /* inside the palette, or on its own chip (which toggles it) */
        closePalette(panel);
    }
}, true);

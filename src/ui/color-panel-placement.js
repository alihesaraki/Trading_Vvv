/* Colour palette popovers open beside their settings window (right when there is room, otherwise left), never on top of it.
   The panel is position:fixed; a transformed ancestor becomes its containing block, so the position it lands at is measured and subtracted. */
const VIEWPORT_MARGIN_PX = 8;
const WINDOW_GAP_PX = 8;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function placeColorPanelBesideWindow(panel, anchor, windowElement) {
    if (matchMedia('(max-width: 743px), (pointer: coarse) and (max-height: 500px)').matches) {
        // Measure after sizing: a fixed 100%-wide palette can otherwise inherit the whole dialog width.
        const viewport = window.visualViewport;
        const x = viewport?.offsetLeft || 0, y = viewport?.offsetTop || 0;
        const w = viewport?.width || innerWidth, h = viewport?.height || innerHeight;
        const box = windowElement.getBoundingClientRect();
        const within = windowElement !== anchor;
        const left = Math.max(x + 8, within ? box.left + 4 : x + 8);
        const right = Math.min(x + w - 8, within ? box.right - 4 : x + w - 8);
        const top = Math.max(y + 8, within ? box.top + 4 : y + 8);
        const bottom = Math.min(y + h - 8, within ? box.bottom - 4 : y + h - 8);
        Object.assign(panel.style, {position:'fixed', inset:'auto', left:'0px', top:'0px', margin:'0', zIndex:'1000', boxSizing:'border-box', minWidth:'0', width: Math.min(192, Math.max(1, right-left))+'px', maxWidth:'none', maxHeight:Math.max(1,bottom-top)+'px', overflow:'auto'});
        const origin = panel.getBoundingClientRect(), chip = anchor.getBoundingClientRect();
        panel.style.left = (clamp(chip.right-origin.width, left, right-origin.width)-origin.left)+'px';
        panel.style.top = (clamp(chip.bottom+4+origin.height <= bottom ? chip.bottom+4 : chip.top-4-origin.height, top, bottom-origin.height)-origin.top)+'px';
        return;
    }
    panel.style.position = 'fixed';
    panel.style.zIndex = '1000';
    panel.style.left = '0px';
    panel.style.top = '0px';
    panel.style.maxHeight = (innerHeight - 2 * VIEWPORT_MARGIN_PX) + 'px';
    const origin = panel.getBoundingClientRect();
    const width = panel.offsetWidth, height = panel.offsetHeight;
    const windowRect = windowElement.getBoundingClientRect(), anchorRect = anchor.getBoundingClientRect();
    const roomRight = innerWidth - windowRect.right - VIEWPORT_MARGIN_PX;
    const roomLeft = windowRect.left - VIEWPORT_MARGIN_PX;
    const needed = width + WINDOW_GAP_PX;
    let left, top;
    if (roomRight >= needed || roomLeft >= needed) {
        const opensRight = roomRight >= needed && (roomRight >= roomLeft || roomLeft < needed);
        left = opensRight ? windowRect.right + WINDOW_GAP_PX : windowRect.left - needed;
        top = anchorRect.top;
    } else { /* narrow screens: no side room, so fall back to the chip's edge */
        left = anchorRect.right - width;
        top = anchorRect.bottom + 4 + height <= innerHeight - VIEWPORT_MARGIN_PX ? anchorRect.bottom + 4 : anchorRect.top - 4 - height;
    }
    left = clamp(left, VIEWPORT_MARGIN_PX, innerWidth - width - VIEWPORT_MARGIN_PX);
    top = clamp(top, VIEWPORT_MARGIN_PX, innerHeight - height - VIEWPORT_MARGIN_PX);
    panel.style.left = (left - origin.left) + 'px';
    panel.style.top = (top - origin.top) + 'px';
}

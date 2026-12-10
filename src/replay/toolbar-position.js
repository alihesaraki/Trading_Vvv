import { $, clamp } from '../core/bootstrap.js';
export function bindReplayToolbarPosition() {
    /* draggable toolbar */
    $('rpGrip').addEventListener('pointerdown', e => {
        const bar = $('rpBar'), cw = $('cw').getBoundingClientRect(), r = bar.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
        bar.style.cssText += `;left:${r.left - cw.left}px;top:${r.top - cw.top}px;bottom:auto;transform:none`;
        const mv = ev => {
            bar.style.left = clamp(ev.clientX - dx - cw.left, 0, Math.max(0, cw.width - r.width)) + 'px';
            bar.style.top = clamp(ev.clientY - dy - cw.top, 0, Math.max(0, cw.height - r.height)) + 'px';
        };
        const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
        addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
        e.preventDefault();
    });
    /* Keyboard: arrow keys move the bar (the grip is a focusable button), Shift moves it faster. */
    $('rpGrip').addEventListener('keydown', e => {
        const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!dir) return;
        e.preventDefault(); e.stopPropagation();
        const bar = $('rpBar'), cw = $('cw').getBoundingClientRect(), r = bar.getBoundingClientRect(), step = e.shiftKey ? 64 : 16;
        bar.style.cssText += ';bottom:auto;transform:none';
        bar.style.left = clamp(r.left - cw.left + dir[0] * step, 0, Math.max(0, cw.width - r.width)) + 'px';
        bar.style.top = clamp(r.top - cw.top + dir[1] * step, 0, Math.max(0, cw.height - r.height)) + 'px';
    });
    addEventListener('resize', () => {
        const bar = $('rpBar');
        if (!bar.style.left || bar.hidden) return;
        const cw = $('cw').getBoundingClientRect(), r = bar.getBoundingClientRect();
        bar.style.left = clamp(r.left - cw.left, 0, Math.max(0, cw.width - r.width)) + 'px';
        bar.style.top = clamp(r.top - cw.top, 0, Math.max(0, cw.height - r.height)) + 'px';
    });
}

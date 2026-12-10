/* Number fields: no visible spin buttons (hidden by number-input.css). The mouse wheel over a field raises (scroll up)
   or lowers (scroll down) its value by one step, honouring min / max / step. ArrowUp / ArrowDown / PageUp / PageDown
   stay disabled so a stray key press never changes a value. Left / Right, Home, End and all editing keys keep working. */
const STEP_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown']);
const FALLBACK_STEP = 1; /* used when step="any": the browser's stepUp() refuses to run without a numeric step */
const isNumberField = target => target instanceof HTMLInputElement && target.type === 'number';

function stepByWheel(field, direction) {
    try {
        direction > 0 ? field.stepUp() : field.stepDown();
    } catch {
        const next = (Number(field.value) || 0) + direction * FALLBACK_STEP;
        const min = field.min === '' ? -Infinity : Number(field.min), max = field.max === '' ? Infinity : Number(field.max);
        field.value = String(Math.min(max, Math.max(min, next)));
    }
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
}

/* Capture phase and non-passive: preventDefault keeps the panel / page from scrolling while a value is being changed. */
document.addEventListener('wheel', event => {
    const field = event.target;
    if (!isNumberField(field) || field.disabled || field.readOnly || event.deltaY === 0 || event.ctrlKey) return;
    event.preventDefault();
    stepByWheel(field, event.deltaY < 0 ? 1 : -1);
}, { capture: true, passive: false });

document.addEventListener('keydown', event => {
    if (isNumberField(event.target) && STEP_KEYS.has(event.key)) event.preventDefault();
}, true);

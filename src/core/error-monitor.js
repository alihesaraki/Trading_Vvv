// Only records constructed by the handler enter this bounded, per-page buffer.
const recent = [];
export const errorHistory = () => recent.slice();
export function recordDiagnostic(record) {
    if (recent.length >= 128) recent.shift();
    recent.push(Object.freeze(record));
    if (record.severity === 'CRITICAL') {
        console.error('[chart]', record);
        globalThis.dispatchEvent?.(new CustomEvent('chart:critical-error', {detail: record}));
    }
}

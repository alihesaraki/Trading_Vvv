import { errorTypes } from './error-definitions.js';
import { recordDiagnostic } from './error-monitor.js';
const traces = new WeakSet();
export function startTrace() {
    const trace = Object.freeze({id: globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`});
    traces.add(trace);
    return trace;
}
const scopes = new Set(['application','http','storage-write','market-caps','app-state','websocket','history-sync','drawings-saved']);
export function handleFailure(err, code = 'SYS_HANDLED', context = {}) {
    if (err?.name === 'AbortError') return null;
    if (!Object.hasOwn(errorTypes, code)) code = 'SYS_HANDLED';
    const [category, level, message] = errorTypes[code];
    const trace = traces.has(context.trace) ? context.trace : startTrace();
    // Never serialize an exception, URL, headers, body, arbitrary context, or stack message.
    // Preserve only coordinates in known deployed bundles for offline source-map lookup.
    const stack = typeof err?.stack === 'string' ? err.stack.split('\n').slice(1, 20).flatMap(line => {
        const m = /\/(dist\/(?:min\/)?app\.js|static\/[a-f0-9]{16}-app\.js):(\d{1,8}):(\d{1,8})\)?$/.exec(line);
        return m ? [`${m[1]}:${m[2]}:${m[3]}`] : [];
    }) : [];
    const record = {code, category, severity: context.retrying ? 'INFO' : level, message, traceId: trace.id,
        time: new Date().toISOString(), scope: scopes.has(context.scope) ? context.scope : 'application',
        request: ['ticker','klines','other'].includes(context.request) ? context.request : null,
        method: context.scope === 'http' ? 'GET' : null,
        status: Number.isInteger(err?.status) && err.status >= 100 && err.status <= 599 ? err.status : null,
        attempt: Number.isSafeInteger(context.attempt) && context.attempt > 0 ? context.attempt : null,
        stack: Object.freeze(stack)};
    recordDiagnostic(record);
    return record;
}

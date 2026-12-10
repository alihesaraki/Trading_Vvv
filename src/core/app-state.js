import { handleFailure } from './error-handler.js';
/* Observable app state ----------
   Small keyed store (not the localStorage wrapper `store`): appState.get(k) / set(k, v) / subscribe(k, fn) -> off / notify(k) / batch(fn).
   - set() notifies only when the value changed (Object.is); subscribers get (value, previous).
   - notify(k) re-publishes a key whose value was mutated in place (arrays/maps such as the ticker list).
   - A throwing subscriber is logged via console.warn and never blocks the others or the setter.
   Keys used: 'sym' (active symbol), 'tickers' (ticker list/map refreshed; value = tick counter).
   Depends on: nothing. */
const appState = (() => {
    const values = new Map(), subs = new Map();
    let depth = 0;
    const queued = new Map();
    const fire = (k, v, prev) => {
        for (const fn of [...(subs.get(k) || [])]) {
            try { fn(v, prev); } catch (e) { handleFailure(e, 'SYS_HANDLED', {scope:'app-state'}); }
        }
    };
    /* Inside batch() notifications are queued per key: subscribers get ONE call per key after the outermost batch ends, with the LAST value
       and the `prev` from before the batch started (so several set() calls in a row cause one UI update).
    */
    const publish = (k, v, prev) => { if (depth) { queued.has(k) ? (queued.get(k).v = v) : queued.set(k, { v, prev }); } else fire(k, v, prev); };
    return {
        get: (k, d) => (values.has(k) ? values.get(k) : d),
        set(k, v) {
            const prev = values.get(k);
            if (values.has(k) && Object.is(prev, v)) return false;
            values.set(k, v);
            publish(k, v, prev);
            return true;
        },
        notify(k) { const v = values.get(k); publish(k, v, v); },
        subscribe(k, fn) {
            if (!subs.has(k)) subs.set(k, new Set());
            subs.get(k).add(fn);
            return () => subs.get(k).delete(fn);
        },
        batch(fn) {
            depth++;
            try { fn(); } finally {
                if (--depth === 0) { const q = [...queued]; queued.clear(); q.forEach(([k, e]) => fire(k, e.v, e.prev)); }
            }
        },
    };
})();
export { appState };

// Resources belong to one active page visit, including visits restored from BFCache.
const factories = new Set();
let visit = new AbortController();
window.addEventListener('pagehide', event => {
    visit?.abort(); visit = null;
    if (!event.persisted) factories.clear();
});
window.addEventListener('pageshow', event => {
    if (!event.persisted || visit) return;
    visit = new AbortController();
    for (const mount of factories) mount(visit.signal);
});
export function onVisit(mount) {
    factories.add(mount);
    if (visit) mount(visit.signal);
}
export function visitInterval(fn, ms) {
    onVisit(signal => {
        const id = setInterval(fn, ms);
        signal.addEventListener('abort', () => clearInterval(id), {once:true});
    });
}
export function visitListener(target, type, listener) {
    onVisit(signal => target.addEventListener(type, listener, {signal}));
}

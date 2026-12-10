// The complete, expiring index doubles as the negative cache: an absent ticker
// never generates a per-symbol HTTP request, even after a reload.
const INDEX = 'assets/images/logo-index.json', STORAGE = 'watchlist.logo-index.v1';
export const REFRESH_MS = 300000;
let current, until = 0, pending, failures = 0;
export function parseIndex(data) {
    const {columns, keys, sheets} = data ?? {};
    const validKeys = Array.isArray(keys) && keys.length > 0 && keys.every(k => typeof k === 'string' && k.length) && new Set(keys).size === keys.length;
    const validSheets = Array.isArray(sheets) && sheets.length > 0 && sheets.every((s,i) => s && Number.isSafeInteger(s.size) && s.size > (i ? sheets[i-1].size : 0) && typeof s.file === 'string' && /^coin-logos-[a-f0-9]{12}\.webp$/.test(s.file));
    if (!Number.isSafeInteger(columns) || columns < 1 || !validKeys || !validSheets) throw Error('Invalid logo index');
    const exact = new Map(data.keys.map((k,i) => [k,i])), folded = new Map(data.keys.map((k,i) => [k.toUpperCase(),i]));
    return {...data, tile(keys) { for (const key of keys) { const i = exact.get(key) ?? folded.get(key.toUpperCase()); if (i !== undefined) return i; } }};
}
try {
    const saved = JSON.parse(localStorage.getItem(STORAGE));
    current = parseIndex(saved.data);
    until = Math.min(Number(saved.until) || 0, Date.now()+REFRESH_MS);
} catch { /* unavailable storage or first visit */ }
export const cachedIndex = () => current;
export async function logoIndex() {
    if (Date.now() < until) return current;
    if (!pending) pending = (async () => {
        try {
            const response = await fetch(INDEX, {cache:'no-cache', signal:AbortSignal.timeout(20000)});
            if (!response.ok) throw Error(`Logo index HTTP ${response.status}`);
            const data = await response.json();
            current = parseIndex(data); until = Date.now()+REFRESH_MS; failures = 0;
            try { localStorage.setItem(STORAGE, JSON.stringify({data, until})); } catch { /* optional */ }
        } catch (error) {
            until = Date.now()+Math.min(REFRESH_MS, 2000 * 2 ** Math.min(failures++,8));
            console.warn('Logo index unavailable', error);
        }
        return current;
    })().finally(() => { pending = null; });
    return pending;
}

import { state } from '../core/state.js';
/* ---------- In-memory cache: going back to a recent coin/timeframe is instant, no full download ---------- */
export const cache = new Map();
/* Stores the candles on screen under their `sym|tf` key. Re-inserting moves the key to the newest position, so the Map doubles as an LRU (the
   oldest of 32 is evicted). The array is stored by reference: resetState() replaces `data` with a new array afterwards, so the copy is never mutated.
*/
export function stash() {
    if (!state.curKey || !state.data.length)
        return;
    cache.delete(state.curKey);
    cache.set(state.curKey, { d: state.data, nm: state.noMore });
    if (cache.size > 32)
        cache.delete(cache.keys().next().value); /* keep the 32 most recent */
}

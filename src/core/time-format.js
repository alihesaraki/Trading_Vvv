import { store, KEYS, log } from './bootstrap.js';
import { state } from './state.js';
/* ---------- Chart time zone: time axis + crosshair label ----------
   Default is Asia/Tehran (original behaviour). The user can pick another zone in Settings > Canvas; the choice is stored as an
   IANA name or 'auto' (= the browser's zone) under localStorage key 'tz'. Intl handles historical DST, so old candles are
   labelled correctly too. Other parts of the app read the live zone through the global `TZ`. */
const DEFAULT_TZ = 'Asia/Tehran', DAILY = new Set(['1d', '1w', '1M']);
/* [value, label]: a short curated list (the full IANA list is far too long for a select); 'auto' resolves at runtime */
export const TZ_CHOICES = [['auto', 'Browser time zone'], ['UTC', 'UTC'], ['Asia/Tehran', 'Tehran'], ['Asia/Dubai', 'Dubai'], ['Europe/Istanbul', 'Istanbul'],
    ['Europe/Moscow', 'Moscow'], ['Europe/Berlin', 'Berlin'], ['Europe/London', 'London'], ['America/New_York', 'New York'], ['America/Chicago', 'Chicago'],
    ['America/Los_Angeles', 'Los Angeles'], ['Asia/Kolkata', 'Kolkata'], ['Asia/Shanghai', 'Shanghai'], ['Asia/Singapore', 'Singapore'],
    ['Asia/Tokyo', 'Tokyo'], ['Australia/Sydney', 'Sydney']];
export const isValidTz = name => { try { new Intl.DateTimeFormat('en-GB', { timeZone: name }); return typeof name === 'string' && name !== ''; } catch (_) { return false; } };
/* saved choice -> IANA name; anything unknown or invalid falls back to the default */
export const resolveTz = choice => {
    if (choice === 'auto') {
        const local = new Intl.DateTimeFormat().resolvedOptions().timeZone;
        return isValidTz(local) ? local : DEFAULT_TZ;
    }
    return TZ_CHOICES.some(c => c[0] === choice) && isValidTz(choice) ? choice : DEFAULT_TZ;
};
/* `tzChoice` = what the user picked ('auto' allowed); `TZ` = the resolved IANA name every formatter uses. An unknown saved value falls back to the default. */
const savedTz = store.get(KEYS.tz, DEFAULT_TZ);
let tzChoice = TZ_CHOICES.some(c => c[0] === savedTz) ? savedTz : DEFAULT_TZ;
let TZ = resolveTz(tzChoice);
/* The zone every formatter uses right now, as an IANA name: 'auto' is already resolved to the browser's zone. */
export const currentTimeZone = () => TZ;
/* shared with other modules as bare globals (single instance, live binding) */
export const tzf = o => new Intl.DateTimeFormat('en-GB', Object.assign({ timeZone: TZ, hourCycle: 'h23' }, o));
/* Intl.DateTimeFormat objects are expensive to build, so they are created once per zone change (here) and reused for every axis tick and crosshair label. */
const makeFormatters = () => ({ hm: tzf({ hour: '2-digit', minute: '2-digit' }), d: tzf({ day: 'numeric' }), m: tzf({ month: 'short' }), y: tzf({ year: 'numeric' }),
    f: tzf({ weekday: 'short', day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) });
let FT = makeFormatters();
/* callbacks run after the zone changed (chart.js re-applies the axis formatters; the drawings UI re-reads the zone) */
export const tzListeners = [];
/* Apply a zone choice from the Settings dialog (save = true) or from another chart/tab via the storage event (save = false). */
export function setTimeZone(choice, save = true) {
    if (!TZ_CHOICES.some(c => c[0] === choice) || choice === tzChoice) return false;
    tzChoice = choice;
    TZ = resolveTz(choice);
    FT = makeFormatters();
    if (save) store.set(KEYS.tz, choice);
    for (const fn of tzListeners) { try { fn(); } catch (err) { log.warn('tz-listener', err); } }
    window.dispatchEvent(new Event('tzchange'));
    return true;
}
/* Multi-chart: the zone chosen in the main page is shared with the other charts (iframes) */
addEventListener('storage', e => { if (e.key === KEYS.tz) setTimeZone(store.get(KEYS.tz, DEFAULT_TZ), false); });
/* time-axis tick: 0 = year, 1 = month, 2 = day, 3+ = time of day */
export const tickFmt = (t, type) => { const d = new Date(t * 1000); return type === 0 ? FT.y.format(d) : type === 1 ? FT.m.format(d) : type === 2 ? FT.d.format(d) : FT.hm.format(d); };
/* label shown on the time axis under the crosshair */
export const crossFmt = t => {
    if (typeof t !== 'number')
        return '';
    /* formatToParts() returns locale-independent fields, so the label layout stays fixed whatever the browser language is */
    const p = {};
    for (const x of FT.f.formatToParts(new Date(t * 1000)))
        p[x.type] = x.value;
    const day = `${p.weekday} ${p.day} ${p.month} '${p.year}`;
    /* daily and longer timeframes show the date only; intraday adds the time */
    return DAILY.has(state.tf) ? day : `${day}  ${p.hour}:${p.minute}`;
};

export { TZ, tzChoice };

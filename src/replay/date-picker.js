import { tzf } from '../core/time-format.js';
import { state } from '../core/state.js';
import { $ } from '../core/bootstrap.js';
export function createReplayDatePicker(toast, startFromTime) {
    /* ---------- Date picker (chart time zone) ---------- */
    /* Interpret the picker value in the active chart time zone, correcting the offset twice to account for DST transitions. */
    function tehranToUnix(y, mo, d, h, mi) {
        const OFF = tzf({ year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
        const off = ms => { const p = {}; for (const x of OFF.formatToParts(new Date(ms))) p[x.type] = x.value; return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000; };
        const local = Date.UTC(y, mo - 1, d, h, mi);
        const utc = local - off(local - off(local));
        return utc + off(utc) === local ? utc / 1000 : NaN;
    }
    const isoDay = ms => { const p = {}; for (const x of tzf({ year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms))) p[x.type] = x.value; return `${p.year}-${p.month}-${p.day}`; };
    function openDate() {
        const l = state.data[state.data.length - 1];
        if (!l) return;
        $('rpD').max = isoDay(l.time * 1000);
        if (!$('rpD').value) $('rpD').value = isoDay((l.time - 86400 * 7) * 1000);
        $('rpDate').hidden = false;
        $('rpD').focus();
    }
    function closeDate() { $('rpDate').hidden = true; }
    function goDate() {
        const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec($('rpD').value), t = /^(\d{2}):(\d{2})$/.exec($('rpT').value || '00:00');
        if (!d || !t) { toast('Enter a valid date'); return; }
        const time = tehranToUnix(+d[1], +d[2], +d[3], +t[1], +t[2]);
        if (!Number.isFinite(time)) { toast('This time does not exist in the chart time zone'); return; }
        closeDate();
        startFromTime(time, 0);
    }
    return { openDate, closeDate, goDate };
}

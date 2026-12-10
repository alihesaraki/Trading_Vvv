import { onVisit } from '../core/page-lifetime.js';
import { KEYS, PANE, log, store } from '../core/bootstrap.js';
import { isPlainObject } from './alert-storage.js';
/* ---------- Alert engine leadership: exactly one tab evaluates alerts and notifies ----------
   Every tab of this app keeps its own WebSocket, so without coordination each tab would evaluate every alert and notify once per tab.
   Only the leader evaluates ticks and candles, subscribes the alert-only streams and shows notifications; the other tabs still draw
   the alert list and chart lines and follow every change through the 'storage' event.
   1. Web Locks (all current browsers): the leader is whoever holds the exclusive lock 'tv-alert-engine'. The lock is released by the
      browser the moment the holder closes, crashes or is discarded, and the next waiting tab is granted it: no timers, no stale leader.
   2. Fallback without Web Locks: a lease in localStorage ('alertLeader' = { id, until }) refreshed every ALERT_LEASE_BEAT_MS. A tab
      takes a free or expired lease, waits ALERT_LEASE_VERIFY_MS and reads it back: only the tab whose id survived becomes leader.
   A multi-chart pane (PANE > 0) is never a candidate. Without a browser (unit tests) the single context is the leader.
   Leadership is only half of the protection: every trigger is also claimed against the stored state before it is announced
   (see claimAlertEntries in alert-log.js), so even an overlap during a hand-over cannot notify twice. */
const ALERT_LOCK_NAME = (globalThis.tradingScope || '') + 'tv-alert-engine', ALERT_LEASE_KEY = KEYS.alertLeader;
const ALERT_LEASE_MS = 6000, ALERT_LEASE_BEAT_MS = 2000, ALERT_LEASE_VERIFY_MS = 60;
const alertTabId = 't' + Date.now().toString(36) + Math.floor(Math.random() * 1e9).toString(36);
let alertLeaderFlag = typeof navigator === 'undefined', alertElectionStarted = false;
export const alertLeaderListeners = [];

let leaseValidUntil = Infinity;
export const alertIsLeader = () => PANE === 0 && alertLeaderFlag && Date.now() < leaseValidUntil;
function setAlertLeader(isLeader) {
    if (alertLeaderFlag === isLeader) return;
    alertLeaderFlag = isLeader;
    for (const fn of alertLeaderListeners) { try { fn(isLeader); } catch (err) { log.warn('alert-leader-listener', err); } }
}
let verifyTimer;
function claimLease() {
    const lease = store.get(ALERT_LEASE_KEY, null), now = Date.now();
    const mine = isPlainObject(lease) && lease.id === alertTabId;
    const free = !isPlainObject(lease) || !(lease.until > now);
    if (!mine && !free) { setAlertLeader(false); return; }
    leaseValidUntil = now + ALERT_LEASE_MS;
    if (store.set(ALERT_LEASE_KEY, { id: alertTabId, until: leaseValidUntil }) === false) { leaseValidUntil = 0; setAlertLeader(false); return; }
    clearTimeout(verifyTimer);
    if (!alertLeaderFlag) verifyTimer = setTimeout(verifyLease, ALERT_LEASE_VERIFY_MS);
}
function verifyLease() {
    const lease = store.get(ALERT_LEASE_KEY, null);
    setAlertLeader(isPlainObject(lease) && lease.id === alertTabId && lease.until > Date.now());
}
function startLeaseElection(signal) {
    claimLease();
    const beat = setInterval(claimLease, ALERT_LEASE_BEAT_MS);
    window.addEventListener('storage', e => { if (e.key === ALERT_LEASE_KEY) claimLease(); }, {signal});
    signal.addEventListener('abort', () => {
        clearInterval(beat); clearTimeout(verifyTimer); setAlertLeader(false);
        const lease = store.get(ALERT_LEASE_KEY, null);
        if (isPlainObject(lease) && lease.id === alertTabId) store.set(ALERT_LEASE_KEY, null);
    }, {once:true});
}
export function startAlertLeaderElection() {
    if (PANE || alertElectionStarted || typeof navigator === 'undefined') return;
    alertElectionStarted = true;
    onVisit(signal => {
        if (!navigator.locks?.request) return startLeaseElection(signal);
        navigator.locks.request(ALERT_LOCK_NAME, {mode:'exclusive', signal}, async () => {
            if (signal.aborted) return;
            setAlertLeader(true);
            await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}));
            setAlertLeader(false);
        }).catch(err => { if (!signal.aborted) { log.warn('alert-leader-lock', err); startLeaseElection(signal); } });
    });
}

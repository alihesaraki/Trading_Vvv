// Stable codes identify failure types; a trace identifies one operation across attempts.
export const errorTypes = Object.freeze({
    VALID_INPUT: ['Validation', 'WARNING', 'Invalid input.'],
    BIZ_DENIED: ['Business', 'WARNING', 'Not available.'],
    AUTH_ACCESS: ['Authentication', 'WARNING', 'Access denied.'],
    NET_OFFLINE: ['Network', 'WARNING', 'Exchange unreachable.', true],
    NET_TIMEOUT: ['Network', 'WARNING', 'Exchange timed out.', true],
    NET_LIMIT: ['Network', 'WARNING', 'Rate limited. Wait a moment.', true],
    NET_SERVER: ['Network', 'ERROR', 'Exchange unavailable.', true],
    SYS_RESPONSE: ['System', 'ERROR', 'Unreadable exchange data.'],
    SYS_HANDLED: ['System', 'WARNING', 'Action failed.'],
    SYS_UNCAUGHT: ['System', 'CRITICAL', 'Unexpected error. Reload.'],
});
Object.values(errorTypes).forEach(Object.freeze);
export function httpCode(kind, status) {
    if (status === 401 || status === 403) return 'AUTH_ACCESS';
    return ({'rate-limit':'NET_LIMIT', server:'NET_SERVER', timeout:'NET_TIMEOUT', network:'NET_OFFLINE', parse:'SYS_RESPONSE', client:'VALID_INPUT'})[kind] || 'SYS_HANDLED';
}

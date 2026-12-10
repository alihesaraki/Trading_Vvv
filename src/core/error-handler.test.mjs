import test from 'node:test';
import assert from 'node:assert/strict';
import { handleFailure, startTrace } from './error-handler.js';
import { errorHistory } from './error-monitor.js';

test('attempts share a trace, not secrets; stack keeps bundle coordinates only', () => {
    const trace = startTrace();
    const err = {status:503, stack:'Error: secret\n at user (https://secret.example/dist/min/app.js:10:42)', token:'secret'};
    const first = handleFailure(err,'NET_SERVER',{scope:'http',request:'ticker',attempt:1,retrying:true,trace});
    const last = handleFailure(err,'NET_SERVER',{scope:'secret',request:'secret',attempt:2,trace});
    assert.equal(first.traceId,last.traceId);
    assert.equal(first.severity,'INFO');
    assert.equal(last.severity,'ERROR');
    assert.deepEqual(last.stack,['dist/min/app.js:10:42']);
    assert.ok(!JSON.stringify(errorHistory()).includes('secret'));
    assert.equal(handleFailure({name:'AbortError'}), null);
});

test('buffer evicts old entries and critical alerts contain only a sanitized record', () => {
    const events = new EventTarget();
    let alert;
    events.addEventListener('chart:critical-error', e => {alert = e.detail;});
    const previous = globalThis.dispatchEvent;
    globalThis.dispatchEvent = events.dispatchEvent.bind(events);
    try {
        for (let i=0;i<130;i++) handleFailure(null);
        const critical = handleFailure(new Error('private'), 'SYS_UNCAUGHT');
        assert.equal(alert, critical);
        assert.equal(errorHistory().length,128);
        assert.ok(!JSON.stringify(alert).includes('private'));
    } finally { if (previous) globalThis.dispatchEvent=previous; else delete globalThis.dispatchEvent; }
});

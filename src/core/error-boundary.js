import { handleFailure } from './error-handler.js';
// Report without suppressing native browser error handling or exposing raw text in the UI.
for (const type of ['error', 'unhandledrejection']) {
    globalThis.addEventListener?.(type, event => {
        handleFailure(type === 'error' ? event.error : event.reason, 'SYS_UNCAUGHT');
    });
}

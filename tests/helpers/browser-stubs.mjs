/* Minimal, deterministic stand-ins for the browser APIs the source fragments touch at load time. */

/**
 * In-memory Storage holding JSON text, like the real one.
 * `failWrites` simulates a full or blocked localStorage: `true` rejects every write, a function
 * `(key, valueText) => boolean` rejects selected writes (e.g. only large values or only one key).
 */
export function createFakeLocalStorage({ initial = {}, failWrites = false } = {}) {
  const entries = new Map(Object.entries(initial));
  const shouldReject = typeof failWrites === 'function' ? failWrites : () => failWrites;
  return {
    getItem: (key) => (entries.has(key) ? entries.get(key) : null),
    setItem(key, value) {
      if (shouldReject(key, String(value))) throw new Error('QuotaExceededError');
      entries.set(key, String(value));
    },
    removeItem: (key) => entries.delete(key),
    get length() { return entries.size; },
    key: (index) => [...entries.keys()][index] ?? null,
    dump: () => Object.fromEntries(entries),
  };
}

/** Records dispatched events so tests can assert on them without a DOM. */
export function createEventRecorder() {
  const dispatched = [];
  return {
    dispatched,
    dispatchEvent(event) { dispatched.push(event); return true; },
    addEventListener() {},
  };
}

/** Globals every app-bundle fragment may read while loading (bootstrap.js: PANE, store, log...). */
export function createAppGlobals({ storage = createFakeLocalStorage(), search = '' } = {}) {
  const recorder = createEventRecorder();
  class FakeEvent { constructor(type) { this.type = type; } }
  class FakeCustomEvent extends FakeEvent { constructor(type, init = {}) { super(type); this.detail = init.detail; } }
  const globals = {
    localStorage: storage,
    location: { search },
    document: { getElementById: () => null },
    Event: FakeEvent,
    CustomEvent: FakeCustomEvent,
    dispatchEvent: recorder.dispatchEvent,
    addEventListener: recorder.addEventListener,
    fetch: () => { throw new Error('Network access is not allowed in unit tests.'); },
  };
  globals.window = globals;
  return { globals, storage, dispatched: recorder.dispatched };
}

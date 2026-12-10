import test from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../../scripts/check-integrity.mjs';
// This guards both the inline-script allowlist and the pinned hash of the vendored chart library.
test('index.html CSP hashes and LIB_INTEGRITY are in sync', async () => {
  assert.deepEqual(await check(), []);
});

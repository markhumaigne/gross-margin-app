import assert from 'node:assert/strict';
import { test } from '../../../../shared/testing/harness';
import { SavedToken, TokenStorage } from './saved-token';

/** Stands in for the browser's sessionStorage, which Node does not have. */
function memoryStorage(): TokenStorage {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

test('a saved token is read back, as after a refresh, until it is cleared', () => {
  const storage = memoryStorage();
  assert.equal(new SavedToken(() => storage).read(), null);
  new SavedToken(() => storage).save('token-1');
  assert.equal(new SavedToken(() => storage).read(), 'token-1');
  new SavedToken(() => storage).clear();
  assert.equal(new SavedToken(() => storage).read(), null);
});

test('blocked storage keeps nothing and never stops sign-in or sign-out', () => {
  // Browsers that block site data throw as soon as sessionStorage is touched.
  const blocked = new SavedToken(() => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  });
  assert.doesNotThrow(() => blocked.save('token-1'));
  assert.equal(blocked.read(), null);
  assert.doesNotThrow(() => blocked.clear());
});

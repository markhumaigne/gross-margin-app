import assert from 'node:assert/strict';
import { test } from '../../../../shared/testing/harness';
import { LeftPage } from './left-page';
import type { TokenStorage } from './saved-token';

/** Stands in for the browser's sessionStorage, which Node does not have. */
function memoryStorage(): TokenStorage {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

const PAGE = '/price-books/PL000030';

test('the page a session ended on is only for the person whose session it was', () => {
  const page = new LeftPage(() => memoryStorage());
  page.signedIn('u-4');
  page.ended(PAGE);
  assert.equal(page.isSomeoneElses(PAGE, 'u-5'), true);
  assert.equal(page.isSomeoneElses(PAGE, 'u-4'), false);
  // A link someone opened themselves, not where the last session ended.
  assert.equal(page.isSomeoneElses('/price-books/PL000013', 'u-5'), false);
});

test('it is remembered after a refresh, and by the next person’s sign-in', () => {
  const storage = memoryStorage();
  const before = new LeftPage(() => storage);
  before.signedIn('u-4');
  // The page was refreshed, and the server refused the saved token.
  const refreshed = new LeftPage(() => storage);
  refreshed.ended(PAGE);
  const again = new LeftPage(() => storage);
  again.signedIn('u-5');
  assert.equal(again.isSomeoneElses(PAGE, 'u-5'), true);
  // Their own session ends there later: now it is theirs.
  again.ended(PAGE);
  assert.equal(again.isSomeoneElses(PAGE, 'u-5'), false);
  assert.equal(again.isSomeoneElses(PAGE, 'u-4'), true);
});

test('the same page is recognised however its address is written', () => {
  const page = new LeftPage(() => memoryStorage());
  page.signedIn('u-4');
  page.ended('/price-books/PL%30%30%30030?from=list');
  assert.equal(page.isSomeoneElses('/price-books/PL000030?from=list#products', 'u-5'), true);
  page.ended('/price-books/%ZZ');
  assert.equal(page.isSomeoneElses('/price-books/%ZZ', 'u-5'), true);
});

test('with nobody signed in before, or unreadable storage, every page may be returned to', () => {
  const page = new LeftPage(() => memoryStorage());
  page.ended(PAGE);
  assert.equal(page.isSomeoneElses(PAGE, 'u-5'), false);
  for (const kept of ['not json', 'null', '{"left":5}', '[]']) {
    const storage = memoryStorage();
    storage.setItem('ledger.left-page', kept);
    assert.equal(new LeftPage(() => storage).isSomeoneElses(PAGE, 'u-5'), false, kept);
  }
});

test('when the browser blocks storage it still works until the page is refreshed', () => {
  const page = new LeftPage(() => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  });
  assert.doesNotThrow(() => page.signedIn('u-4'));
  assert.doesNotThrow(() => page.ended(PAGE));
  assert.equal(page.isSomeoneElses(PAGE, 'u-5'), true);
});

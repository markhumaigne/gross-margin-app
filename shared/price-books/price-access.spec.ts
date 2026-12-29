import assert from 'node:assert/strict';
import { expectFail, expectOk, test } from '../testing/harness';
import {
  canOpenPriceBook,
  creatableTypes,
  describeAccess,
  hiddenReason,
  priceBookAccess,
  pricingAccess,
  validateAccess,
  visiblePriceBooks,
  booksVisibleTo,
} from './price-access';
import { emptyDraft, PriceIdPrefix, savePriceBook } from './price-books';
import { emptyManualProduct } from './manual-products';
import { SEED_PRICE_BOOKS } from './seed';

const manager = (types: ('PL' | 'PS' | 'PI')[], priceIds: string[] = []) =>
  priceBookAccess({ role: 'product-manager', access: { types, priceIds } });

test('a type grant opens every book of that type, nothing else', () => {
  const access = manager(['PL']);
  assert.ok(canOpenPriceBook(access, 'PL000013'));
  assert.ok(canOpenPriceBook(access, 'PL000030'));
  assert.ok(!canOpenPriceBook(access, 'PS000015'));
  assert.ok(!canOpenPriceBook(access, 'PI000001'));
});

test('a Price ID grant opens only that book', () => {
  const access = priceBookAccess({
    role: 'product-assistant',
    access: { types: [], priceIds: ['PL000013'] },
  });
  assert.ok(canOpenPriceBook(access, 'PL000013'));
  assert.ok(!canOpenPriceBook(access, 'PL000030'));
  assert.deepEqual(
    visiblePriceBooks(access, SEED_PRICE_BOOKS).map((b) => b.id),
    ['PL000013'],
  );
});

test('a staff account without access sees nothing', () => {
  const access = priceBookAccess({ role: 'product-manager', access: null });
  assert.deepEqual(visiblePriceBooks(access, SEED_PRICE_BOOKS), []);
  assert.deepEqual(creatableTypes(access), []);
});

test('creating needs a type grant; Price ID grants do not count', () => {
  assert.deepEqual(creatableTypes(manager([], ['PS000015'])), []);
  assert.deepEqual(creatableTypes(manager(['PL', 'PS'])), ['PS', 'PL']);
});

test('the log says why a Product Manager or Product Assistant could not open a Price ID', () => {
  const stored = { archivedAt: null };
  const archived = { archivedAt: '2026-12-07T02:00:00.000Z' };
  const outside = 'The price book exists, but it is outside their access.';
  const missing = 'No price book has this Price ID.';
  for (const role of ['product-manager', 'product-assistant'] as const) {
    const user = { role, access: { types: ['PL' as const], priceIds: ['PS000015'] } };
    assert.equal(hiddenReason(user, 'PL000013', stored), null);
    assert.equal(hiddenReason(user, ' ps000015 ', stored), null);
    assert.equal(hiddenReason(user, 'PS000016', stored), outside);
    assert.equal(hiddenReason(user, 'PS000016', archived), outside);
    // A Price ID nobody has used, whether or not its type is in their access.
    assert.equal(hiddenReason(user, 'PS000099', null), missing);
    assert.equal(hiddenReason(user, 'PL000099', undefined), missing);
    assert.equal(
      hiddenReason(user, 'PL000013', archived),
      'The price book is archived, so only the Product Head and Admins can open it.',
    );
    assert.equal(hiddenReason({ role, access: null }, 'PL000013', stored), outside);
  }
  // Nothing is outside the access of someone who works on every price book.
  for (const role of ['admin', 'product-head', 'accounting-head'] as const)
    for (const book of [stored, archived, null])
      assert.equal(hiddenReason({ role, access: null }, 'PL000013', book), null);
});

test('Admin, Product Head and Accounting Head see every book', () => {
  for (const role of ['admin', 'product-head', 'accounting-head'] as const) {
    const access = priceBookAccess({ role, access: null });
    assert.deepEqual(access, { kind: 'all' });
    assert.equal(visiblePriceBooks(access, SEED_PRICE_BOOKS).length, SEED_PRICE_BOOKS.length);
    assert.deepEqual(creatableTypes(access), ['PS', 'PI', 'PL']);
  }
});

test('pricingAccess tells the screens what the viewer may do', () => {
  const all = { all: true, createTypes: ['PS', 'PI', 'PL'] };
  assert.deepEqual(pricingAccess({ role: 'admin', access: null }), {
    ...all,
    canImport: true,
    canLock: true,
    canArchive: true,
  });
  assert.deepEqual(pricingAccess({ role: 'product-head', access: null }), {
    ...all,
    canImport: true,
    canLock: true,
    canArchive: true,
  });
  assert.deepEqual(
    pricingAccess({ role: 'product-manager', access: { types: ['PL'], priceIds: [] } }),
    { all: false, createTypes: ['PL'], canImport: false, canLock: false, canArchive: false },
  );
});

test('only the Product Head and Admins may lock and unlock price books', () => {
  const grant = { types: ['PS', 'PI', 'PL'] as PriceIdPrefix[], priceIds: ['PS000015'] };
  for (const role of ['admin', 'product-head'] as const)
    assert.equal(pricingAccess({ role, access: null }).canLock, true, role);
  for (const role of ['product-manager', 'product-assistant'] as const)
    assert.equal(pricingAccess({ role, access: grant }).canLock, false, role);
  assert.equal(pricingAccess({ role: 'accounting-head', access: null }).canLock, false);
});

test('validateAccess normalizes and refuses what does not exist', () => {
  const ids = ['PL000013', 'PL000030'];
  assert.deepEqual(
    expectOk(
      validateAccess(
        { types: ['PL', 'PS', 'PL'], priceIds: [' pl000030 ', 'PL000013', 'PL000013'] },
        ids,
      ),
    ),
    { types: ['PS', 'PL'], priceIds: ['PL000013', 'PL000030'] },
  );
  assert.equal(
    expectFail(validateAccess({ types: ['PX' as 'PL'], priceIds: [] }, ids)),
    'Unknown Price ID type.',
  );
  assert.equal(
    expectFail(validateAccess({ types: [], priceIds: ['PS000099'] }, ids)),
    'Price ID PS000099 does not exist.',
  );
});

test('describeAccess summarizes an account’s access', () => {
  assert.equal(describeAccess(null), 'No access');
  assert.equal(describeAccess({ types: [], priceIds: [] }), 'No access');
  assert.equal(describeAccess({ types: ['PS', 'PI'], priceIds: [] }), 'PS, PI');
  assert.equal(
    describeAccess({ types: ['PS'], priceIds: ['PL000013', 'PL000030'] }),
    'PS + 2 Price IDs',
  );
  assert.equal(describeAccess({ types: [], priceIds: ['PL000013'] }), '1 Price ID');
});

test('an automatic Price ID uses the chosen type', () => {
  const draft = {
    ...emptyDraft('2026-11-17'),
    autoPrefix: 'PS' as const,
    name: 'Supplier week',
    entries: [
      {
        productId: 'A-1',
        manual: {
          ...emptyManualProduct(),
          name: 'A',
          masterListPrice: '100',
          unitPrice: '100',
          netPrice: '90',
          cost: '50',
        },
        updatedPrice: '',
        promoPrice: '',
        effectiveStart: '2026-11-17',
        effectiveEnd: '',
        memo: '',
      },
    ],
  };
  const { book } = expectOk(savePriceBook(SEED_PRICE_BOOKS, draft, null, 'Someone', new Date()));
  assert.equal(book.id, 'PS000001');
  const plain = expectOk(
    savePriceBook(
      SEED_PRICE_BOOKS,
      { ...draft, autoPrefix: undefined, name: 'Plain' },
      null,
      'S',
      new Date(),
    ),
  );
  assert.equal(plain.book.id, 'PL000035');
});

test('only the Product Head and Admins may archive, restore and delete price books', () => {
  const grant = { types: ['PS', 'PI', 'PL'] as PriceIdPrefix[], priceIds: ['PS000015'] };
  for (const role of ['admin', 'product-head'] as const)
    assert.equal(pricingAccess({ role, access: null }).canArchive, true, role);
  for (const role of ['product-manager', 'product-assistant'] as const)
    assert.equal(pricingAccess({ role, access: grant }).canArchive, false, role);
  assert.equal(pricingAccess({ role: 'accounting-head', access: null }).canArchive, false);
});

test('archived books go only to the Product Head and Admins', () => {
  const books = SEED_PRICE_BOOKS.map((b) =>
    b.id === 'PL000030' ? { ...b, archivedAt: '2026-11-17T00:00:00.000Z', archivedBy: 'Head' } : b,
  );
  const ids = (role: Parameters<typeof booksVisibleTo>[0]['role'], access = null) =>
    booksVisibleTo({ role, access }, books).map((b) => b.id);
  assert.deepEqual(ids('admin'), ['PL000013', 'PL000030', 'PL000034']);
  assert.deepEqual(ids('product-head'), ['PL000013', 'PL000030', 'PL000034']);
  // The calculator ignores archived books, so the Accounting Head doesn't need them.
  assert.deepEqual(ids('accounting-head'), ['PL000013', 'PL000034']);
  // Granted every PL book, or that Price ID itself: still not sent.
  for (const access of [
    { types: ['PL'] as PriceIdPrefix[], priceIds: [] },
    { types: [] as PriceIdPrefix[], priceIds: ['PL000030'] },
  ])
    assert.deepEqual(
      booksVisibleTo({ role: 'product-manager', access }, books).map((b) => b.id),
      access.types.length ? ['PL000013', 'PL000034'] : [],
    );
});

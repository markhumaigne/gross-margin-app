import assert from 'node:assert/strict';
import { test } from '../../../shared/testing/harness';
import { Prisma } from '../generated/prisma/client';
import type { PriceBook } from '../../../shared/price-books/price-books';
import { applyZenposPriceBook } from '../../../shared/price-books/price-book-import';
import type {
  ZenposPriceBook,
  ZenposProductRow,
} from '../../../shared/price-books/zenpos-price-book';
import { SEED_PRICE_BOOKS } from '../../../shared/price-books/seed';
import { bookFromRow, bookToRows, dateValue, diffBooks, isoDate, userFromRow } from './mappers';
import { testDatabase } from '../env';

const zrow = (productId: string, netPrice: number): ZenposProductRow => ({
  productId,
  name: 'Item ' + productId,
  qty: 0,
  toQty: 99999,
  unit: 'PCS',
  unitPrice: netPrice,
  discount: 0,
  discountPercent: 0,
  netPrice,
  cost: 1000,
});

function importedPsBookWithManualAndSupport(): PriceBook {
  const parsed: ZenposPriceBook = {
    priceId: 'PS000015',
    name: 'Imported Promo',
    active: true,
    memo: 'REF#: 1',
    period: { start: '2026-11-06', end: '2026-11-19' },
    products: [zrow('A', 2499), zrow('B', 1999)],
    skippedRows: 0,
  };
  const { book } = applyZenposPriceBook(
    [],
    parsed,
    'Price Book.xlsx',
    '2026-11-18',
    new Date('2026-11-18T02:00:00Z'),
    'Lead',
  );
  return { ...book, entries: [{ ...book.entries[0], support: 100 }, ...book.entries.slice(1)] };
}

const dec = (v: unknown): unknown =>
  typeof v === 'string' ? new Prisma.Decimal(v) : v === undefined ? null : v;

// Turns the mapper's decimal strings into Prisma.Decimal, the way the database returns them.
function asStoredRow(rows: ReturnType<typeof bookToRows>) {
  const moneyKeys = new Set([
    'updatedPrice',
    'promoPrice',
    'support',
    'manualMasterListPrice',
    'manualUnitPrice',
    'manualDiscountPercent',
    'manualDiscount',
    'manualNetPrice',
    'manualCost',
  ]);
  const entries = rows.entries.map((e) => {
    const stored: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(e)) stored[k] = moneyKeys.has(k) ? dec(v) : (v ?? null);
    for (const k of moneyKeys) if (!(k in stored)) stored[k] = null;
    for (const k of ['manualName', 'manualQty', 'manualToQty', 'manualUnit', 'effectiveEnd'])
      if (!(k in stored)) stored[k] = null;
    return stored;
  });
  return { ...rows.book, expirationDate: rows.book.expirationDate ?? null, entries } as never;
}

test('calendar dates map to UTC midnight and back', () => {
  assert.equal(dateValue('2026-11-30').toISOString(), '2026-11-30T00:00:00.000Z');
  assert.equal(isoDate(dateValue('2026-11-30')), '2026-11-30');
});

test('every seed price book and an imported PS book survive the row mapping', () => {
  for (const book of [...SEED_PRICE_BOOKS, importedPsBookWithManualAndSupport()])
    assert.deepStrictEqual(bookFromRow(asStoredRow(bookToRows(book))), book);
});

test('a locked book keeps who locked it and when through the row mapping', () => {
  const book: PriceBook = {
    ...importedPsBookWithManualAndSupport(),
    lockedAt: '2026-12-04T01:15:30.123Z',
    lockedBy: 'Demo Product Head',
  };
  const rows = bookToRows(book);
  assert.equal((rows.book.lockedAt as Date).toISOString(), book.lockedAt);
  assert.equal(rows.book.lockedBy, 'Demo Product Head');
  assert.deepStrictEqual(bookFromRow(asStoredRow(rows)), book);
  const unlocked = bookToRows(SEED_PRICE_BOOKS[0]).book;
  assert.equal(unlocked.lockedAt, null);
  assert.equal(unlocked.lockedBy, null);
});

test('an archived book keeps who archived it and when through the row mapping', () => {
  const book: PriceBook = {
    ...importedPsBookWithManualAndSupport(),
    archivedAt: '2026-12-07T02:30:00.456Z',
    archivedBy: 'Demo Product Head',
  };
  const rows = bookToRows(book);
  assert.equal((rows.book.archivedAt as Date).toISOString(), book.archivedAt);
  assert.equal(rows.book.archivedBy, 'Demo Product Head');
  assert.deepStrictEqual(bookFromRow(asStoredRow(rows)), book);
  const kept = bookToRows(SEED_PRICE_BOOKS[0]).book;
  assert.equal(kept.archivedAt, null);
  assert.equal(kept.archivedBy, null);
});

test('an entry stored without its own product details fails loudly', () => {
  const stored = asStoredRow(bookToRows(importedPsBookWithManualAndSupport())) as {
    entries: Record<string, unknown>[];
  };
  for (const k of [
    'manualName',
    'manualQty',
    'manualToQty',
    'manualUnit',
    'manualMasterListPrice',
    'manualUnitPrice',
    'manualDiscountPercent',
    'manualDiscount',
    'manualNetPrice',
    'manualCost',
  ])
    stored.entries[1][k] = null;
  assert.throws(
    () => bookFromRow(stored as never),
    (e: Error) =>
      e.message ===
      'Price book PS000015 has no product details for product B. ' +
        'Re-import the price book from ZenPOS or enter the product manually.',
  );
});

test('test database settings refuse anything that could reach real data', () => {
  const real = {
    DATABASE_URL: 'postgresql://u:p@h:6543/postgres',
    DIRECT_URL: 'postgresql://u:p@h:5432/postgres',
  };
  const ok = {
    ...real,
    TEST_DATABASE_URL: real.DATABASE_URL + '?schema=test',
    TEST_DIRECT_URL: real.DIRECT_URL + '?schema=test',
  };
  assert.equal(testDatabase(ok).schema, 'test');
  assert.throws(() => testDatabase({ ...ok, TEST_DIRECT_URL: real.DIRECT_URL })); // no schema
  assert.throws(() =>
    testDatabase({ ...ok, TEST_DATABASE_URL: real.DATABASE_URL + '?schema=public' }),
  );
  assert.throws(() => testDatabase({ ...ok, TEST_DATABASE_URL: undefined }));
  const same = (k: string, v: string) => assert.throws(() => testDatabase({ ...ok, [k]: v }));
  same('TEST_DATABASE_URL', real.DATABASE_URL);
  same('TEST_DIRECT_URL', real.DIRECT_URL);
  assert.throws(() =>
    testDatabase({ ...ok, DATABASE_URL: ok.TEST_DATABASE_URL, DIRECT_URL: ok.TEST_DIRECT_URL }),
  );
});

test('diffBooks reports only changed, added and removed books', () => {
  const [a, b, c] = SEED_PRICE_BOOKS;
  const changed = { ...b, entries: [{ ...b.entries[0], promoPrice: 4899 }, ...b.entries.slice(1)] };
  const reordered = Object.fromEntries(Object.entries(a).reverse()) as unknown as PriceBook;
  assert.deepStrictEqual(diffBooks([a, b, c], [reordered, changed]), {
    upserts: [changed],
    deletes: [c.id],
  });
});

test('user rows map to accounts without the password hash', () => {
  const row = {
    id: 'u-9',
    username: 'someone',
    displayName: 'Some One',
    passwordHash: '$2b$12$abcdefghijklmnopqrstuv',
    role: 'admin',
    active: true,
    resignedAt: null,
    passwordChangedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    typeGrants: [],
    bookGrants: [],
  };
  const account = userFromRow(row as never);
  assert.deepStrictEqual(account, {
    id: 'u-9',
    username: 'someone',
    displayName: 'Some One',
    role: 'admin',
    active: true,
    resignedAt: null,
    access: null,
  });
  assert.ok(!('passwordHash' in account));
});

test('a staff row carries its grants, ordered; a resigned row its date', () => {
  const account = userFromRow({
    id: 'u-9',
    username: 'pm',
    displayName: 'P M',
    passwordHash: '$2b$12$abcdefghijklmnopqrstuv',
    role: 'product-manager',
    active: false,
    resignedAt: new Date('2026-12-01T02:00:00.000Z'),
    passwordChangedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    typeGrants: [{ priceType: 'PL' }, { priceType: 'PS' }],
    bookGrants: [{ priceBookId: 'PS000021' }, { priceBookId: 'PI000002' }],
  } as never);
  assert.equal(account.resignedAt, '2026-12-01T02:00:00.000Z');
  assert.deepStrictEqual(account.access, {
    types: ['PS', 'PL'],
    priceIds: ['PI000002', 'PS000021'],
  });
});

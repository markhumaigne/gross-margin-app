import assert from 'node:assert/strict';
import { expectFail, expectOk, test } from '../testing/harness';
import { emptyManualProduct, ManualProductDraft } from './manual-products';
import {
  deletePriceBook,
  draftFromBook,
  duplicatePriceBook,
  emptyDraft,
  filterEntries,
  filterPriceBooks,
  hasErrors,
  isLocked,
  isSupportBook,
  lockedReason,
  nextPriceBookId,
  PriceBook,
  PriceBookDraft,
  savePriceBook,
  setPriceBookActive,
  setPriceBookLocked,
  supportList,
  validatePriceBook,
  archivedReason,
  archivePriceBook,
  isArchived,
  restorePriceBook,
} from './price-books';
import { PriceBookEntry, PriceBookEntryDraft } from './pricing';
import { SEED_PRICE_BOOKS } from './seed';
import { matchPriceBook } from './price-match';

const now = new Date('2026-11-17T02:00:00Z');
const entryDraft = (
  productId: string,
  manual: Partial<ManualProductDraft> = {},
): PriceBookEntryDraft => ({
  productId,
  manual: {
    ...emptyManualProduct(),
    name: 'Item ' + productId,
    masterListPrice: '5795',
    unitPrice: '5795',
    netPrice: '5495',
    cost: '4681',
    ...manual,
  },
  updatedPrice: '',
  promoPrice: '',
  effectiveStart: '2026-11-17',
  effectiveEnd: '',
  memo: '',
});
const base = (): PriceBookDraft => ({
  ...emptyDraft('2026-11-17'),
  name: 'Weekend Flash Sale',
  entries: [entryDraft('4800000100011', { netPrice: '₱5,495.00' })],
});

test('ids increment from the highest existing id', () => {
  assert.equal(nextPriceBookId([]), 'PL000001');
  assert.equal(nextPriceBookId(SEED_PRICE_BOOKS), 'PL000035');
});

test('creating a price book takes each price from the product details', () => {
  const { books, book } = expectOk(
    savePriceBook(SEED_PRICE_BOOKS, base(), null, 'Demo Product Lead', now),
  );
  assert.equal(book.id, 'PL000035');
  assert.deepEqual(
    [book.entries[0].updatedPrice, book.entries[0].promoPrice, book.entries[0].manual.netPrice],
    [5495, null, 5495],
  );
  assert.equal(book.entries[0].manual.masterListPrice, 5795);
  assert.deepEqual(
    [book.updatedAt, book.updatedBy],
    ['2026-11-17T02:00:00.000Z', 'Demo Product Lead'],
  );
  assert.equal(books.length, 4);
  assert.equal(SEED_PRICE_BOOKS.length, 3);
});

test('editing keeps the id and allows keeping its own name', () => {
  const d = { ...draftFromBook(SEED_PRICE_BOOKS[0]), description: 'Updated memo' };
  const { book } = expectOk(savePriceBook(SEED_PRICE_BOOKS, d, 'PL000013', 'Demo Admin', now));
  assert.deepEqual(
    [book.id, book.name, book.description],
    ['PL000013', 'Standard Retail 2026', 'Updated memo'],
  );
  assert.equal(
    expectFail(savePriceBook(SEED_PRICE_BOOKS, d, 'PL999999', 'x', now)),
    'Price book not found.',
  );
});

test('price book validation', () => {
  const e = (d: PriceBookDraft) => validatePriceBook(d, SEED_PRICE_BOOKS, null);
  assert.equal(e({ ...base(), name: ' ' }).name, 'Price book name is required.');
  assert.equal(
    e({ ...base(), name: 'november monitor sale ' }).name,
    'A price book named "november monitor sale" already exists.',
  );
  assert.equal(
    e({ ...base(), expirationDate: '2026-11-01' }).expirationDate,
    'Expiration date cannot be before the effective date.',
  );
  assert.equal(e({ ...base(), effectiveDate: '' }).effectiveDate, 'Effective date is required.');
  const dup = base();
  dup.entries.push({ ...dup.entries[0] });
  assert.deepEqual(e(dup).form, ['Product 4800000100011 is listed more than once.']);
  const bad = base();
  bad.entries[0].manual.netPrice = 'abc';
  assert.deepEqual(e(bad).entries['4800000100011'], [
    'Net Price must be zero or more with up to 2 decimals.',
  ]);
  assert.equal(hasErrors(e(base())), false);
  assert.equal(
    expectFail(savePriceBook(SEED_PRICE_BOOKS, bad, null, 'x', now)),
    'Fix the highlighted fields before saving.',
  );
});

test('duplicate creates an inactive independent copy with a unique name', () => {
  const first = expectOk(duplicatePriceBook(SEED_PRICE_BOOKS, 'PL000013', 'x', now));
  assert.deepEqual(
    [first.book.id, first.book.name, first.book.active],
    ['PL000035', 'Standard Retail 2026 (copy)', false],
  );
  const second = expectOk(duplicatePriceBook(first.books, 'PL000013', 'x', now));
  assert.equal(second.book.name, 'Standard Retail 2026 (copy 2)');
  first.book.entries[0].memo = 'changed';
  assert.equal(SEED_PRICE_BOOKS[0].entries[0].memo, '');
});

test('duplicating an 80-character name keeps copy names within 80 characters', () => {
  const long: PriceBook = { ...SEED_PRICE_BOOKS[0], name: 'N'.repeat(80) };
  const books = [long];
  const first = expectOk(duplicatePriceBook(books, long.id, 'x', now));
  assert.ok(first.book.name.length <= 80 && first.book.name.endsWith(' (copy)'));
  const second = expectOk(duplicatePriceBook(first.books, long.id, 'x', now));
  assert.ok(second.book.name.length <= 80 && second.book.name.endsWith(' (copy 2)'));
  assert.equal(new Set([long.name, first.book.name, second.book.name]).size, 3);
});

test('delete removes only that price book, once it is archived', () => {
  // Only an archived book can be deleted for good: archive it first.
  assert.equal(
    expectFail(deletePriceBook(SEED_PRICE_BOOKS, 'PL000030')),
    'Price book PL000030 is not archived. Archive it before deleting it for good.',
  );
  const books = SEED_PRICE_BOOKS.map((b) =>
    b.id === 'PL000030' ? { ...b, archivedAt: '2026-11-21T01:00:00.000Z', archivedBy: 'Head' } : b,
  );
  const left = expectOk(deletePriceBook(books, 'PL000030'));
  assert.deepEqual(
    left.map((b) => b.id),
    SEED_PRICE_BOOKS.filter((b) => b.id !== 'PL000030').map((b) => b.id),
  );
  assert.ok(books.some((b) => b.id === 'PL000030'));
  assert.equal(expectFail(deletePriceBook(books, 'PL999999')), 'Price book not found.');
});

test('activate/deactivate and filtering', () => {
  const off = expectOk(setPriceBookActive(SEED_PRICE_BOOKS, 'PL000030', false, 'x', now));
  assert.equal(off.find((b) => b.id === 'PL000030')!.active, false);
  assert.equal(
    expectFail(setPriceBookActive(SEED_PRICE_BOOKS, 'PL999999', true, 'x', now)),
    'Price book not found.',
  );
  assert.deepEqual(
    filterPriceBooks(SEED_PRICE_BOOKS, 'HOLIDAY', 'all').map((b) => b.id),
    ['PL000034'],
  );
  assert.deepEqual(
    filterPriceBooks(SEED_PRICE_BOOKS, 'pl000030', 'all').map((b) => b.id),
    ['PL000030'],
  );
  assert.deepEqual(
    filterPriceBooks(SEED_PRICE_BOOKS, '', 'inactive').map((b) => b.id),
    ['PL000034'],
  );
  assert.deepEqual(
    filterPriceBooks(SEED_PRICE_BOOKS, 'branches', 'active').map((b) => b.id),
    ['PL000013'],
  );
});

test('product search inside a price book matches product ID and every word of the name', () => {
  const entries = [
    entryDraft('5707119059558', {
      name: 'STEELSERIES ARCTIS NOVA 3P WIRELESS HEADSET AQUA (61688)',
    }),
    entryDraft('5707119061315', {
      name: 'STEELSERIES ARCTIS NOVA 3P WIRELESS HEADSET LAVENDER (61692)',
    }),
    entryDraft('4800000100011', { name: '24" IPS Monitor FHD 100Hz' }),
  ];
  const ids = (query: string) => filterEntries(entries, query).map((e) => e.productId);
  assert.deepEqual(ids(''), ['5707119059558', '5707119061315', '4800000100011']);
  assert.deepEqual(ids('   '), ['5707119059558', '5707119061315', '4800000100011']);
  assert.deepEqual(ids('5707119061'), ['5707119061315']);
  assert.deepEqual(ids('arctis lavender'), ['5707119061315']);
  assert.deepEqual(ids('  Lavender   ARCTIS '), ['5707119061315']);
  assert.deepEqual(ids('61688'), ['5707119059558']);
  assert.deepEqual(ids('steelseries'), ['5707119059558', '5707119061315']);
  assert.deepEqual(ids('monitor 4800'), ['4800000100011']);
  assert.deepEqual(ids('keyboard'), []);
  // Saved entries search the same way.
  assert.deepEqual(
    filterEntries(SEED_PRICE_BOOKS[0]!.entries, 'keyboard').map((e) => e.productId),
    ['4800000200014'],
  );
});

test('seed price books are valid and priced from their own product details', () => {
  for (const b of SEED_PRICE_BOOKS) {
    assert.equal(
      hasErrors(validatePriceBook(draftFromBook(b), SEED_PRICE_BOOKS, b.id)),
      false,
      b.id,
    );
    for (const e of b.entries)
      assert.deepEqual([e.updatedPrice, e.promoPrice], [e.manual.netPrice, null], e.productId);
  }
});

test('auto IDs follow the POS price list format', () => {
  assert.equal(nextPriceBookId([]), 'PL000001');
  assert.equal(nextPriceBookId(SEED_PRICE_BOOKS), 'PL000035');
  assert.deepEqual(
    SEED_PRICE_BOOKS.map((b) => b.id),
    ['PL000013', 'PL000030', 'PL000034'],
  );
});

test('manual Price IDs are normalised, validated and unique', () => {
  const manual = (id: string) => ({ ...base(), autoId: false, id });
  const e = (id: string) => validatePriceBook(manual(id), SEED_PRICE_BOOKS, null).id;
  assert.equal(e(' ps000015 '), undefined);
  assert.equal(e('PX123'), 'Price ID must be PL, PS or PI followed by 6 digits (e.g. PL000123).');
  assert.equal(e('pl000013'), 'Price ID PL000013 is already used.');
  const { book } = expectOk(savePriceBook(SEED_PRICE_BOOKS, manual(' ps000015 '), null, 'x', now));
  assert.equal(book.id, 'PS000015');
  const auto = expectOk(savePriceBook(SEED_PRICE_BOOKS, base(), null, 'x', now));
  assert.equal(auto.book.id, 'PL000035');
});

test('editing never changes the Price ID', () => {
  const d = { ...draftFromBook(SEED_PRICE_BOOKS[0]), id: 'PL999999' };
  assert.equal(
    expectOk(savePriceBook(SEED_PRICE_BOOKS, d, 'PL000013', 'x', now)).book.id,
    'PL000013',
  );
});

const manualEntry = () => ({
  ...entryDraft('001-NEW'),
  manual: {
    name: ' Custom monitor ',
    qty: '1.5',
    toQty: '10',
    unit: ' PCS ',
    masterListPrice: '₱1,200.00',
    unitPrice: '1000',
    discountPercent: '10',
    discount: '100',
    netPrice: '900',
    cost: '950',
  },
});

test('manual products retain all fields and resolve net price', () => {
  const entry = manualEntry();
  const { book } = expectOk(savePriceBook([], { ...base(), entries: [entry] }, null, 'x', now));
  assert.deepEqual(JSON.parse(JSON.stringify(book.entries[0])).manual, {
    name: 'Custom monitor',
    qty: 1.5,
    toQty: 10,
    unit: 'PCS',
    masterListPrice: 1200,
    unitPrice: 1000,
    discountPercent: 10,
    discount: 100,
    netPrice: 900,
    cost: 950,
  });
  assert.deepEqual(matchPriceBook([book], book.id, '001-NEW', null), {
    status: 'matched',
    price: 900,
    source: 'updated',
    support: null,
  });
  const reopened = draftFromBook(book);
  const savedAgain = expectOk(savePriceBook([book], reopened, book.id, 'x', now)).book;
  assert.deepEqual(savedAgain.entries, book.entries);
  const copy = expectOk(duplicatePriceBook([book], book.id, 'x', now)).book;
  assert.deepEqual(copy.entries, book.entries);
  assert.notEqual(Reflect.get(copy.entries[0], 'manual'), Reflect.get(book.entries[0], 'manual'));
});

test('manual products reject invalid identity, ranges, and numbers before saving', () => {
  const invalidValues = [
    { name: ' ' },
    { unit: '' },
    { qty: '-1' },
    { qty: 'abc' },
    { toQty: '1' },
    { masterListPrice: '-1' },
    { unitPrice: '1.234' },
    { discountPercent: '101' },
    { discount: '-5' },
    { netPrice: 'NaN' },
    { cost: '' },
  ];
  for (const patch of invalidValues) {
    const entry = manualEntry();
    entry.productId = '4800000100011';
    const draft = { ...base(), entries: [{ ...entry, manual: { ...entry.manual, ...patch } }] };
    assert.equal(hasErrors(validatePriceBook(draft, [], null)), true, JSON.stringify(patch));
    expectFail(savePriceBook([], draft, null, 'x', now));
  }
  for (const productId of ['', '   ']) {
    const draft = { ...base(), entries: [{ ...manualEntry(), productId }] };
    assert.equal(hasErrors(validatePriceBook(draft, [], null)), true);
  }
});

test('manual products accept zero prices and an open quantity range', () => {
  const entry = manualEntry();
  entry.productId = '4800000100011';
  entry.manual = {
    ...entry.manual,
    toQty: '',
    masterListPrice: '0',
    unitPrice: '0',
    discountPercent: '0',
    discount: '0',
    netPrice: '0',
    cost: '0',
  };
  const { book } = expectOk(savePriceBook([], { ...base(), entries: [entry] }, null, 'x', now));
  assert.equal(JSON.parse(JSON.stringify(book.entries[0])).manual.toQty, null);
  assert.equal(matchPriceBook([book], book.id, entry.productId, 500).price, 0);
});

test('duplicate manual product IDs are rejected after trimming and case normalization', () => {
  const entry = manualEntry();
  entry.productId = '4800000100011';
  const draft = { ...base(), entries: [entry, { ...entry, productId: ` ${entry.productId} ` }] };
  assert.equal(hasErrors(validatePriceBook(draft, [], null)), true);
  expectFail(savePriceBook([], draft, null, 'x', now));
});

test('manual product IDs cannot hide entry validation errors behind object prototype keys', () => {
  for (const productId of ['__proto__', 'constructor', 'toString']) {
    const entry = { ...manualEntry(), productId, effectiveStart: '' };
    const draft = { ...base(), entries: [entry] };
    assert.equal(hasErrors(validatePriceBook(draft, [], null)), true, productId);
    expectFail(savePriceBook([], draft, null, 'x', now));
  }
});

test('small decimal quantities can be saved again after reopening', () => {
  const entry = manualEntry();
  entry.manual.qty = '0.0000001';
  const { book } = expectOk(savePriceBook([], { ...base(), entries: [entry] }, null, 'x', now));
  const saved = expectOk(savePriceBook([book], draftFromBook(book), book.id, 'x', now)).book;
  assert.deepEqual(saved.entries, book.entries);
});

const book = (id: string): PriceBook => ({
  id,
  name: 'Book ' + id,
  description: '',
  effectiveDate: '2026-11-01',
  expirationDate: null,
  active: true,
  entries: [],
  updatedAt: now.toISOString(),
  updatedBy: 'x',
  lockedAt: null,
  lockedBy: null,
  archivedAt: null,
  archivedBy: null,
});

test('PI Price IDs are accepted and the error names all three prefixes', () => {
  const draft = { ...emptyDraft('2026-11-18'), autoId: false, id: 'pi000004', name: 'Internal' };
  assert.equal(validatePriceBook(draft, SEED_PRICE_BOOKS, null).id, undefined);
  const bad = validatePriceBook({ ...draft, id: 'PX000001' }, SEED_PRICE_BOOKS, null);
  assert.equal(bad.id, 'Price ID must be PL, PS or PI followed by 6 digits (e.g. PL000123).');
  assert.equal(isSupportBook('PS000005'), true);
  assert.equal(isSupportBook('PI000005'), false);
  assert.equal(isSupportBook('PL000005'), false);
});

test('automatic IDs count per prefix', () => {
  const books = [book('PS000005'), book('PS000010'), book('PL000034')];
  assert.equal(nextPriceBookId(books, 'PS'), 'PS000011');
  assert.equal(nextPriceBookId(books, 'PI'), 'PI000001');
  assert.equal(nextPriceBookId(books), 'PL000035');
});

test('duplicating a PS book gives the copy the next PS number', () => {
  const books = [...SEED_PRICE_BOOKS, book('PS000010')];
  const { book: copy } = expectOk(duplicatePriceBook(books, 'PS000010', 'Lead', now));
  assert.equal(copy.id, 'PS000011');
});

const supportDraft = (id: string, value = '1500'): PriceBookDraft => ({
  ...base(),
  autoId: false,
  id,
  entries: [{ ...base().entries[0], support: value }],
});

test('PS entries keep Support and PL entries drop it on save', () => {
  const ps = expectOk(savePriceBook([], supportDraft('PS000077'), null, 'x', now)).book;
  assert.equal(ps.entries[0].support, 1500);
  const pl = expectOk(savePriceBook([], supportDraft('PL000077'), null, 'x', now)).book;
  assert.equal('support' in pl.entries[0], false);
});

test('invalid Support blocks saving', () => {
  const draft = supportDraft('PS000077', '-5');
  const errors = validatePriceBook(draft, [], null);
  assert.deepEqual(errors.entries['4800000100011'], [
    'Support must be zero or more with up to 2 decimals.',
  ]);
  expectFail(savePriceBook([], draft, null, 'x', now));
});

test('duplicate copies Support to the next PS number', () => {
  const { book: ps, books } = expectOk(savePriceBook([], supportDraft('PS000077'), null, 'x', now));
  const { book: copy } = expectOk(duplicatePriceBook(books, ps.id, 'x', now));
  assert.equal(copy.id, 'PS000078');
  assert.equal(copy.entries[0].support, 1500);
});

test('manual products accept Qty 0 and store no typed margin', () => {
  const entry = manualEntry();
  entry.manual = { ...entry.manual, qty: '0', toQty: '99999' };
  const draft = { ...base(), entries: [entry] };
  assert.equal(hasErrors(validatePriceBook(draft, [], null)), false);
  const { book } = expectOk(savePriceBook([], draft, null, 'x', now));
  assert.equal(book.entries[0].manual!.qty, 0);
  assert.equal('margin' in book.entries[0].manual!, false);
});

test('support list holds PS entries with Support only, active or not', () => {
  const entry = (productId: string, support?: number): PriceBookEntry => ({
    productId,
    manual: {
      name: 'Item ' + productId,
      qty: 1,
      toQty: null,
      unit: 'PCS',
      masterListPrice: 100,
      unitPrice: 100,
      discountPercent: 0,
      discount: 0,
      netPrice: 100,
      cost: 50,
    },
    updatedPrice: 100,
    promoPrice: null,
    effectiveStart: '2026-11-01',
    effectiveEnd: null,
    memo: '',
    ...(support !== undefined ? { support } : {}),
  });
  const ps = { ...book('PS000015'), active: false, entries: [entry('A', 500), entry('B')] };
  const pl = { ...book('PL000001'), entries: [entry('C', 100)] };
  assert.deepEqual(supportList([ps, pl]), [
    { priceId: 'PS000015', productId: 'A', support: '500.00' },
  ]);
});

const later = new Date('2026-11-20T03:15:00Z');

test('locking records who and when and changes nothing else', () => {
  const books = [...SEED_PRICE_BOOKS];
  const before = books.find((b) => b.id === 'PL000030')!;
  assert.equal(isLocked(before), false);
  const locked = expectOk(setPriceBookLocked(books, 'PL000030', true, 'Head', later));
  const after = locked.find((b) => b.id === 'PL000030')!;
  assert.equal(isLocked(after), true);
  assert.equal(after.lockedAt, later.toISOString());
  assert.equal(after.lockedBy, 'Head');
  // Still active, same products and prices, same "Last updated".
  assert.deepEqual({ ...after, lockedAt: null, lockedBy: null }, before);
  assert.deepEqual(
    locked.filter((b) => b.id !== 'PL000030'),
    books.filter((b) => b.id !== 'PL000030'),
  );
});

test('unlocking clears the lock; locking twice or unlocking twice is refused', () => {
  const locked = expectOk(setPriceBookLocked(SEED_PRICE_BOOKS, 'PL000013', true, 'Head', later));
  assert.equal(
    expectFail(setPriceBookLocked(locked, 'PL000013', true, 'Admin', later)),
    'Price book PL000013 is already locked.',
  );
  const unlocked = expectOk(setPriceBookLocked(locked, 'PL000013', false, 'Admin', later));
  assert.deepEqual(unlocked, [...SEED_PRICE_BOOKS]);
  assert.equal(
    expectFail(setPriceBookLocked(unlocked, 'PL000013', false, 'Admin', later)),
    'Price book PL000013 is already unlocked.',
  );
  assert.equal(
    expectFail(setPriceBookLocked(SEED_PRICE_BOOKS, 'PL999999', true, 'Head', later)),
    'Price book not found.',
  );
});

test('every Price ID type can be locked, active or inactive', () => {
  const books = [book('PS000010'), book('PI000004'), { ...book('PL000077'), active: false }];
  let next: PriceBook[] = books;
  for (const b of books) next = expectOk(setPriceBookLocked(next, b.id, true, 'Head', later));
  assert.deepEqual(
    next.map((b) => [b.id, b.active, isLocked(b)]),
    [
      ['PS000010', true, true],
      ['PI000004', true, true],
      ['PL000077', false, true],
    ],
  );
});

test('a locked book names who locked it when a change is refused', () => {
  assert.equal(lockedReason(book('PS000010')), null);
  assert.equal(lockedReason(undefined), null);
  const locked = { ...book('PS000010'), lockedAt: later.toISOString(), lockedBy: 'Demo Head' };
  assert.equal(
    lockedReason(locked),
    'Price book PS000010 is locked by Demo Head. Ask the Product Head or an Admin to unlock it first.',
  );
});

test('saving keeps the stored lock; new books and duplicates start unlocked', () => {
  const locked = {
    ...SEED_PRICE_BOOKS[0],
    lockedAt: later.toISOString(),
    lockedBy: 'Demo Head',
  };
  const saved = expectOk(savePriceBook([locked], draftFromBook(locked), locked.id, 'x', now)).book;
  assert.equal(saved.lockedAt, locked.lockedAt);
  assert.equal(saved.lockedBy, 'Demo Head');
  const created = expectOk(savePriceBook([locked], base(), null, 'x', now)).book;
  assert.equal(created.lockedAt, null);
  assert.equal(created.lockedBy, null);
  const copy = expectOk(duplicatePriceBook([locked], locked.id, 'x', now)).book;
  assert.equal(copy.lockedAt, null);
  assert.equal(copy.lockedBy, null);
});

test('a locked PS promo keeps sending its Support to the calculator', () => {
  const { book: ps, books } = expectOk(savePriceBook([], supportDraft('PS000077'), null, 'x', now));
  const locked = expectOk(setPriceBookLocked(books, ps.id, true, 'Head', later));
  assert.deepEqual(supportList(locked), supportList(books));
  assert.equal(supportList(locked).length, 1);
});

const archivedAt = '2026-11-21T01:00:00.000Z';
const archived = (b: PriceBook): PriceBook => ({ ...b, archivedAt, archivedBy: 'Demo Head' });

test('archiving records who and when, deactivates the book and changes nothing else', () => {
  const books = [...SEED_PRICE_BOOKS];
  const before = books.find((b) => b.id === 'PL000030')!;
  assert.equal(isArchived(before), false);
  assert.equal(before.active, true);
  const next = expectOk(archivePriceBook(books, 'PL000030', 'Head', later));
  const after = next.find((b) => b.id === 'PL000030')!;
  assert.equal(isArchived(after), true);
  assert.equal(after.archivedAt, later.toISOString());
  assert.equal(after.archivedBy, 'Head');
  assert.equal(after.active, false);
  // Same products, prices, Support and "Last updated".
  assert.deepEqual({ ...after, archivedAt: null, archivedBy: null, active: true }, before);
  assert.deepEqual(
    next.filter((b) => b.id !== 'PL000030'),
    books.filter((b) => b.id !== 'PL000030'),
  );
});

test('archiving twice, restoring a book that is not archived, or a missing book is refused', () => {
  const next = expectOk(archivePriceBook(SEED_PRICE_BOOKS, 'PL000013', 'Head', later));
  assert.equal(
    expectFail(archivePriceBook(next, 'PL000013', 'Admin', later)),
    'Price book PL000013 is already archived.',
  );
  assert.equal(
    expectFail(restorePriceBook(SEED_PRICE_BOOKS, 'PL000013')),
    'Price book PL000013 is not archived.',
  );
  assert.equal(
    expectFail(archivePriceBook(SEED_PRICE_BOOKS, 'PL999999', 'Head', later)),
    'Price book not found.',
  );
  assert.equal(expectFail(restorePriceBook(SEED_PRICE_BOOKS, 'PL999999')), 'Price book not found.');
});

test('restoring brings the book back as it was, but inactive', () => {
  for (const id of ['PL000013', 'PL000034']) {
    const next = expectOk(archivePriceBook(SEED_PRICE_BOOKS, id, 'Head', later));
    assert.deepEqual(
      expectOk(restorePriceBook(next, id)),
      SEED_PRICE_BOOKS.map((b) => (b.id === id ? { ...b, active: false } : b)),
      id,
    );
  }
});

test('restoring adds the Price ID to the name when another book has taken it', () => {
  const books = [archived(book('PS000010')), { ...book('PS000011'), name: 'book ps000010' }];
  const restored = expectOk(restorePriceBook(books, 'PS000010')).find((b) => b.id === 'PS000010')!;
  assert.equal(restored.name, 'Book PS000010 (PS000010)');
  assert.equal(isArchived(restored), false);
  // The name still fits the 80-character limit.
  const long = 'L'.repeat(80);
  const crowded = [
    { ...archived(book('PS000010')), name: long },
    { ...book('PS000011'), name: long },
  ];
  const trimmed = expectOk(restorePriceBook(crowded, 'PS000010')).find((b) => b.id === 'PS000010')!;
  assert.equal(trimmed.name, 'L'.repeat(69) + ' (PS000010)');
  // Another archived book with the same name doesn't count.
  const quiet = [
    archived(book('PS000010')),
    { ...archived(book('PS000011')), name: 'Book PS000010' },
  ];
  const kept = expectOk(restorePriceBook(quiet, 'PS000010')).find((b) => b.id === 'PS000010')!;
  assert.equal(kept.name, 'Book PS000010');
});

test('archived books show only under the Archived filter', () => {
  const books = SEED_PRICE_BOOKS.map((b) => (b.id === 'PL000030' ? archived(b) : b));
  assert.deepEqual(
    filterPriceBooks(books, '', 'all').map((b) => b.id),
    ['PL000013', 'PL000034'],
  );
  assert.deepEqual(
    filterPriceBooks(books, '', 'active').map((b) => b.id),
    ['PL000013'],
  );
  assert.deepEqual(filterPriceBooks(books, 'november', 'all'), []);
  assert.deepEqual(
    filterPriceBooks(books, '', 'archived').map((b) => b.id),
    ['PL000030'],
  );
  assert.deepEqual(
    filterPriceBooks(books, 'november', 'archived').map((b) => b.id),
    ['PL000030'],
  );
  assert.deepEqual(filterPriceBooks(books, 'holiday', 'archived'), []);
});

test('an archived book must be restored before it changes', () => {
  assert.equal(archivedReason(book('PS000010')), null);
  assert.equal(archivedReason(undefined), null);
  assert.equal(
    archivedReason(archived(book('PS000010'))),
    'Price book PS000010 is archived. Restore it first.',
  );
});

test('an archived Price ID is refused for a new price book', () => {
  const books = [archived(book('PL000077'))];
  const errors = validatePriceBook({ ...base(), autoId: false, id: 'pl000077' }, books, null);
  assert.equal(
    errors.id,
    'Price ID PL000077 is archived. Restore it, or delete it for good, before using it again.',
  );
  // An automatic Price ID skips it.
  assert.equal(nextPriceBookId(books, 'PL'), 'PL000078');
});

test('an archived book frees up its name', () => {
  const old = { ...archived(book('PL000077')), name: 'Weekend Flash Sale' };
  assert.equal(validatePriceBook(base(), [old], null).name, undefined);
  const other = { ...book('PL000078'), name: 'Other' };
  const renamed = { ...draftFromBook(other), name: 'weekend flash sale' };
  assert.equal(validatePriceBook(renamed, [old, other], other.id).name, undefined);
  // Not archived, the same name is still refused.
  assert.equal(
    validatePriceBook(base(), [{ ...old, archivedAt: null, archivedBy: null }], null).name,
    'A price book named "Weekend Flash Sale" already exists.',
  );
  // A duplicate may take the name of an archived copy.
  const source = { ...book('PL000079'), name: 'Promo' };
  const oldCopy = { ...archived(book('PL000080')), name: 'Promo (copy)' };
  assert.equal(
    expectOk(duplicatePriceBook([source, oldCopy], source.id, 'x', now)).book.name,
    'Promo (copy)',
  );
});

test('saving keeps the stored archive; new books and duplicates start not archived', () => {
  const stored = archived(SEED_PRICE_BOOKS[0]);
  const saved = expectOk(savePriceBook([stored], draftFromBook(stored), stored.id, 'x', now)).book;
  assert.equal(saved.archivedAt, archivedAt);
  assert.equal(saved.archivedBy, 'Demo Head');
  const created = expectOk(savePriceBook([stored], base(), null, 'x', now)).book;
  assert.equal(created.archivedAt, null);
  assert.equal(created.archivedBy, null);
  const copy = expectOk(duplicatePriceBook([stored], stored.id, 'x', now)).book;
  assert.equal(copy.archivedAt, null);
  assert.equal(copy.archivedBy, null);
});

test('the calculator ignores an archived price book: no price and no Support', () => {
  const entry: PriceBookEntry = {
    productId: 'A',
    manual: {
      name: 'Item A',
      qty: 1,
      toQty: null,
      unit: 'PCS',
      masterListPrice: 100,
      unitPrice: 100,
      discountPercent: 0,
      discount: 0,
      netPrice: 90,
      cost: 50,
    },
    updatedPrice: 90,
    promoPrice: null,
    effectiveStart: '2026-11-01',
    effectiveEnd: null,
    memo: '',
    support: 500,
  };
  const ps = { ...book('PS000015'), entries: [entry] };
  const inactive = { ...book('PS000016'), active: false, entries: [entry] };
  const gone = { ...archived(book('PS000017')), entries: [entry] };
  const goneInactive = { ...archived(book('PS000018')), active: false, entries: [entry] };
  assert.deepEqual(
    supportList([ps, inactive, gone, goneInactive]).map((s) => s.priceId),
    ['PS000015', 'PS000016'],
  );
  const books = [ps, inactive, gone, goneInactive];
  assert.equal(matchPriceBook(books, 'PS000015', 'A', 100).status, 'matched');
  assert.equal(matchPriceBook(books, 'PS000016', 'A', 100).support, 500);
  for (const id of ['PS000017', 'PS000018'])
    assert.deepEqual(matchPriceBook(books, id, 'A', 100), {
      status: 'not-found',
      price: null,
      source: null,
      support: null,
    });
});

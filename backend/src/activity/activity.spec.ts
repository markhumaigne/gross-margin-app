import assert from 'node:assert/strict';
import { test } from '../../../shared/testing/harness';
import {
  bookSnapshot,
  describeAccountChanges,
  describeArchive,
  describeBookEdit,
  describeImport,
  peso,
} from './describe';
import { activityWorkbook, changeLine, describeFilter } from './activity-export';
import { type ActivityDraft, MAX_CHANGES, recordActivity } from './activity-log.service';
import { actionLabel, type ActivityEntry } from '../../../shared/activity/activity';
import type { PriceBook } from '../../../shared/price-books/price-books';
import type { PriceBookEntry } from '../../../shared/price-books/pricing';
import { SEED_USERS } from '../../../shared/accounts/seed';
import type { Db } from '../database/prisma.service';
import ExcelJS from 'exceljs';

/** A row as saving writes it: the updated price is the Net Price and there is no promo price. */
const entry = (
  productId: string,
  values: Partial<PriceBookEntry> = {},
  netPrice = 2795,
): PriceBookEntry => ({
  productId,
  updatedPrice: netPrice,
  promoPrice: null,
  effectiveStart: '2026-11-01',
  effectiveEnd: null,
  memo: '',
  manual: {
    name: 'Monitor ' + productId.toUpperCase(),
    qty: 1,
    toQty: null,
    unit: 'PCS',
    masterListPrice: 3000,
    unitPrice: 3000,
    discountPercent: 0,
    discount: 0,
    netPrice,
    cost: 2000,
  },
  ...values,
});

const book = (values: Partial<PriceBook> = {}): PriceBook => ({
  id: 'PS000015',
  name: 'Holiday Promo',
  description: '',
  effectiveDate: '2026-11-01',
  expirationDate: null,
  active: true,
  entries: [entry('A-1', { support: 100 }), entry('B-2')],
  updatedAt: '2026-11-01T00:00:00.000Z',
  updatedBy: 'Demo Product Lead',
  lockedAt: null,
  lockedBy: null,
  archivedAt: null,
  archivedBy: null,
  ...values,
});

test('peso formats amounts the way the issue shows them', () => {
  assert.equal(peso(2795), '₱2,795.00');
  assert.equal(peso('2495.5'), '₱2,495.50');
  assert.equal(peso(null), null);
  assert.equal(peso(undefined), null);
});

test('a price change is logged once, with its before and after values', () => {
  const after = book({ entries: [entry('A-1', { support: 100 }, 2495), entry('B-2')] });
  assert.deepEqual(describeBookEdit(book(), after), [
    {
      action: 'price-book.prices-changed',
      changes: [{ field: 'Net Price', item: 'A-1', before: '₱2,795.00', after: '₱2,495.00' }],
    },
  ]);
});

test('an older separate updated or promo price is shown when a save replaces it', () => {
  const legacy = book({
    entries: [entry('A-1', { support: 100, updatedPrice: 2600, promoPrice: 2500 }), entry('B-2')],
  });
  assert.deepEqual(describeBookEdit(legacy, book())[0].changes, [
    { field: 'Updated price', item: 'A-1', before: '₱2,600.00', after: null },
    { field: 'Promo price', item: 'A-1', before: '₱2,500.00', after: null },
  ]);
});

test('one save is split into one entry per kind of change', () => {
  const after = book({
    name: 'Holiday Promo 2026',
    active: false,
    entries: [entry('A-1', { support: 150, memo: 'raised' }), entry('C-3')],
  });
  const entries = describeBookEdit(book(), after);
  assert.deepEqual(
    entries.map((e) => e.action),
    [
      'price-book.edited',
      'price-book.products-added',
      'price-book.products-removed',
      'price-book.support-changed',
      'price-book.deactivated',
    ],
  );
  assert.deepEqual(entries[0].changes, [
    { field: 'Name', before: 'Holiday Promo', after: 'Holiday Promo 2026' },
    { field: 'Memo', item: 'A-1', before: null, after: 'raised' },
  ]);
  assert.deepEqual(entries[1].changes, [
    { field: 'Product', item: 'C-3', before: null, after: 'Monitor C-3 · ₱2,795.00' },
  ]);
  assert.deepEqual(entries[2].changes, [
    { field: 'Product', item: 'B-2', before: 'Monitor B-2 · ₱2,795.00', after: null },
  ]);
  assert.deepEqual(entries[3].changes, [
    { field: 'Support', item: 'A-1', before: '₱100.00', after: '₱150.00' },
  ]);
  assert.deepEqual(entries[4].changes, [{ field: 'Status', before: 'Active', after: 'Inactive' }]);
});

test('products are matched by Product ID regardless of case and position', () => {
  const after = book({ entries: [entry('b-2'), entry('a-1', { support: 100 })] });
  assert.deepEqual(describeBookEdit(book(), after), [{ action: 'price-book.edited', changes: [] }]);
});

test('a created book lists every value, a deleted book keeps a copy of them', () => {
  const created = bookSnapshot(book(), 'after');
  assert.deepEqual(created.slice(0, 5), [
    { field: 'Name', before: null, after: 'Holiday Promo' },
    { field: 'Description', before: null, after: null },
    { field: 'Effective date', before: null, after: '2026-11-01' },
    { field: 'Expiration date', before: null, after: null },
    { field: 'Status', before: null, after: 'Active' },
  ]);
  assert.equal(created.filter((c) => c.field === 'Product').length, 2);
  const deleted = bookSnapshot(book(), 'before');
  assert.ok(deleted.every((c) => c.after === null));
  assert.equal(describeImport(undefined, book()).length, created.length);
});

test('an archive and a restore record the archive, who did it, the status and a changed name', () => {
  const archived = book({ archivedAt: '2026-12-07T02:00:00.000Z', archivedBy: 'Demo Head' });
  assert.deepEqual(describeArchive(book(), archived), [
    { field: 'Archive', before: 'Not archived', after: 'Archived' },
    { field: 'Archived by', before: null, after: 'Demo Head' },
  ]);
  // Archiving deactivates an active book.
  assert.deepEqual(describeArchive(book({ active: true }), { ...archived, active: false }), [
    { field: 'Archive', before: 'Not archived', after: 'Archived' },
    { field: 'Archived by', before: null, after: 'Demo Head' },
    { field: 'Status', before: 'Active', after: 'Inactive' },
  ]);
  assert.deepEqual(describeArchive(archived, book()), [
    { field: 'Archive', before: 'Archived', after: 'Not archived' },
    { field: 'Archived by', before: 'Demo Head', after: null },
  ]);
  // Restored under a new name because another book took the old one.
  assert.deepEqual(describeArchive(archived, book({ name: 'Holiday Promo (PS000015)' })), [
    { field: 'Archive', before: 'Archived', after: 'Not archived' },
    { field: 'Archived by', before: 'Demo Head', after: null },
    { field: 'Name', before: 'Holiday Promo', after: 'Holiday Promo (PS000015)' },
  ]);
});

test('account changes record name, role and status as they were and are', () => {
  const before = SEED_USERS.map(({ password: _p, ...u }) => u);
  const after = [
    ...before.map((u) =>
      u.id === 'u-1' ? { ...u, role: 'accounting-head' as const, active: false } : u,
    ),
    {
      id: 'u-6',
      username: 'cashier',
      displayName: 'Cashier',
      role: 'admin' as const,
      active: true,
      resignedAt: null,
      access: null,
    },
  ];
  assert.deepEqual(describeAccountChanges(before, after), [
    { field: 'Role', item: 'admin', before: 'Admin', after: 'Accounting Head' },
    { field: 'Status', item: 'admin', before: 'Active', after: 'Inactive' },
    { field: 'Username', item: 'cashier', before: null, after: 'cashier' },
    { field: 'Name', item: 'cashier', before: null, after: 'Cashier' },
    { field: 'Role', item: 'cashier', before: null, after: 'Admin' },
    { field: 'Status', item: 'cashier', before: null, after: 'Active' },
  ]);
});

test('a username change is recorded under the old username, with both values', () => {
  const before = SEED_USERS.map(({ password: _p, ...u }) => u);
  const after = before.map((u) => (u.id === 'u-2' ? { ...u, username: 'karen' } : u));
  assert.deepEqual(describeAccountChanges(before, after), [
    { field: 'Username', item: 'accounting', before: 'accounting', after: 'karen' },
  ]);
  assert.equal(actionLabel('account.username-changed'), 'Changed username');
  assert.equal(actionLabel('account.password-changed'), 'Changed own password');
});

test('the export lists each entry with its changes in Philippine time', async () => {
  const logged: ActivityEntry = {
    id: '7',
    occurredAt: '2026-12-01T01:15:04.000Z',
    actorId: 'u-3',
    actorUsername: '=cmd',
    actorName: 'Demo Product Head',
    actorRole: 'product-head',
    action: 'price-book.prices-changed',
    targets: ['PS000015'],
    summary: 'PS000015 · Holiday Promo',
    result: 'succeeded',
    reason: null,
    changeCount: 1,
    changes: [{ field: 'Promo price', item: 'A-1', before: '₱2,795.00', after: '₱2,495.00' }],
    details: { changesOmitted: 3 },
  };
  assert.equal(changeLine(logged.changes[0]), 'Promo price (A-1): ₱2,795.00 → ₱2,495.00');
  assert.equal(describeFilter({}), 'None');
  assert.equal(
    describeFilter({ account: 'u-2' }, 'Karen Labor (karen)'),
    'Person: Karen Labor (karen)',
  );
  assert.equal(describeFilter({ account: 'u-2' }), 'Person: u-2');
  assert.equal(
    describeFilter({ role: 'product-head', action: 'price-book.deleted', from: '2026-11-01' }),
    'Role: Product Head; Action: Deleted price book; From: 2026-11-01',
  );
  const buffer = await activityWorkbook([logged], { record: 'PS000015' }, 'Demo Admin', new Date());
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheet = workbook.getWorksheet('Activity log')!;
  const row = sheet.getRow(2);
  assert.match(String(row.getCell(1).value), /Dec 01, 2026, 09:15:04\sAM/);
  assert.equal(row.getCell(3).value, "'=cmd");
  assert.equal(row.getCell(6).value, 'Changed prices');
  assert.equal(row.getCell(11).value, 'Promo price (A-1): ₱2,795.00 → ₱2,495.00\n…and 3 more');
  assert.equal(workbook.getWorksheet('Export')!.getRow(4).getCell(2).value, 'Record: PS000015');
});

test('the export has an IP address column only for viewers who may see it', async () => {
  const logged: ActivityEntry = {
    id: '8',
    occurredAt: '2026-12-29T01:15:04.000Z',
    actorId: 'u-4',
    actorUsername: 'productmanager',
    actorName: 'Demo Product Manager',
    actorRole: 'product-manager',
    action: 'price-book.outside-access',
    targets: ['PL000030'],
    summary: 'Edit price book PL000030',
    result: 'refused',
    reason: 'The price book exists, but it is outside their access.',
    changeCount: 0,
    changes: [],
    details: { route: 'PUT /api/price-books/PL000030' },
    ipAddress: '198.51.100.7',
  };
  const { ipAddress: _none, ...older } = logged;
  const rows = async (withIpAddresses: boolean) => {
    const workbook = new ExcelJS.Workbook();
    const buffer = await activityWorkbook(
      [logged, older],
      {},
      'Demo Admin',
      new Date(),
      undefined,
      withIpAddresses,
    );
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = workbook.getWorksheet('Activity log')!;
    return [1, 2, 3].map((n) => sheet.getRow(n).getCell(13).value || null);
  };
  assert.deepEqual(await rows(true), ['IP address', '198.51.100.7', null]);
  assert.deepEqual(await rows(false), [null, null, null]);
});

test('text the database or an Excel file cannot hold is replaced before it is logged', async () => {
  const stored = async (text: string) => {
    let rows: { targets: string[]; summary: string; changes: unknown; details: unknown }[] = [];
    const db = {
      activityLog: { createMany: async ({ data }: { data: typeof rows }) => void (rows = data) },
    };
    const draft: ActivityDraft = {
      actor: { id: 'u-5', username: 'productassistant', name: 'Demo', role: 'product-assistant' },
      action: 'price-book.not-found',
      targets: [text],
      summary: text,
      reason: text,
      hiddenReason: text,
      changes: [{ field: 'Name', item: text, before: text, after: text }],
      details: { route: text },
    };
    await recordActivity(db as unknown as Db, draft);
    return rows[0];
  };
  for (const [sent, kept] of [
    ['PL\x0000030', 'PL\uFFFD00030'],
    ['PL\uFFFE000030', 'PL\uFFFD000030'],
    ['PL\uFFFF\x0B\x1F\uD83D', 'PL\uFFFD\uFFFD\uFFFD\uFFFD'],
    // Ordinary text, emoji, accents and line breaks included, stays as it is.
    ['Año 😀\r\n\tPL000030', 'Año 😀\r\n\tPL000030'],
  ]) {
    const row = await stored(sent);
    assert.deepEqual(
      { ...row, actorId: 0, actorUsername: 0, actorName: 0, actorRole: 0 },
      {
        actorId: 0,
        actorUsername: 0,
        actorName: 0,
        actorRole: 0,
        action: 'price-book.not-found',
        targets: [kept],
        summary: kept,
        result: 'succeeded',
        reason: kept,
        hiddenReason: kept,
        changes: [{ field: 'Name', item: kept, before: kept, after: kept }],
        details: { route: kept },
        ipAddress: null,
      },
    );
  }
  // Cutting long text never leaves half an emoji, which the database refuses.
  for (const length of [150, 400]) {
    const { targets, summary } = await stored('😀'.repeat(length) + 'x');
    for (const text of [targets[0], summary]) assert.doesNotMatch(text, /\p{Cs}/u);
    assert.ok(targets[0].length <= 200 && targets[0].endsWith('…'));
    assert.ok(summary.length <= 500);
  }
});

test('an export opens even when an entry from before holds text Excel cannot', async () => {
  const odd = 'PL\uFFFE000030\x01';
  const entry: ActivityEntry = {
    id: '9',
    occurredAt: '2026-12-29T01:15:04.000Z',
    actorId: 'u-1',
    actorUsername: 'admin',
    actorName: odd,
    actorRole: 'admin',
    action: 'price-book.edited',
    targets: [odd],
    summary: odd,
    result: 'refused',
    reason: odd,
    changeCount: 1,
    changes: [{ field: 'Name', item: odd, before: odd, after: null }],
    details: { fileName: odd },
  };
  const workbook = new ExcelJS.Workbook();
  const buffer = await activityWorkbook([entry], { record: odd }, odd, new Date());
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const row = workbook.getWorksheet('Activity log')!.getRow(2);
  const shown = 'PL\uFFFD000030\uFFFD';
  for (const column of [4, 7, 8, 10]) assert.equal(row.getCell(column).value, shown);
  assert.equal(row.getCell(11).value, `Name (${shown}): ${shown} → (none)`);
  assert.equal(row.getCell(12).value, `fileName: ${shown}`);
  assert.equal(workbook.getWorksheet('Export')!.getRow(4).getCell(2).value, `Record: ${shown}`);
});

test('an entry keeps a bounded number of changes', () => {
  assert.equal(MAX_CHANGES, 500);
});

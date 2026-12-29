import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from '../../../shared/testing/harness';
import { freshDb } from '../../test/db-helpers';
import { AccountsRepository } from '../accounts/accounts.repository';
import { ActivityLogService } from '../activity/activity-log.service';
import type { PrismaService } from '../database/prisma.service';
import type { PrismaClient } from '../generated/prisma/client';
import { PricingRepository } from './pricing.repository';
import { PricingService } from './pricing.service';
import { draftFromBook, emptyDraft, PriceBook } from '../../../shared/price-books/price-books';
import { parseZenposPriceBook } from '../../../shared/price-books/zenpos-price-book';
import { SAMPLE_PRICE_BOOK_ROWS } from '../../../frontend/src/app/features/price-books/sample-price-book';

type Refusal = { status?: number; message?: string };

/**
 * u-1 Admin, u-2 Accounting Head, u-3 Product Head, u-4 Product Manager (type PL),
 * u-5 Product Assistant (PL000013).
 */
async function setup() {
  const db = await freshDb();
  const prisma = db as unknown as PrismaService;
  const repository = new AccountsRepository(prisma);
  const pricing = new PricingService(
    prisma,
    new PricingRepository(prisma),
    new ActivityLogService(prisma),
    repository,
  );
  const user = async (id: string) => (await repository.findById(id))!;
  return {
    db,
    pricing,
    admin: await user('u-1'),
    accountant: await user('u-2'),
    head: await user('u-3'),
    manager: await user('u-4'),
    assistant: await user('u-5'),
  };
}

const dbNow = async (db: PrismaClient): Promise<Date> =>
  (await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`)[0].now;
const logSince = (db: PrismaClient, since: Date) =>
  db.activityLog.findMany({ where: { occurredAt: { gte: since } }, orderBy: { id: 'asc' } });
const find = (books: readonly PriceBook[], id: string) => books.find((b) => b.id === id)!;
const stored = (db: PrismaClient, id: string) =>
  db.priceBook.findUniqueOrThrow({ where: { id }, include: { entries: true } });
const code = (e: unknown): unknown => (e as { code?: unknown }).code;
const denied = (e: Refusal) =>
  e.status === 403 &&
  e.message === 'Only the Product Head or an Admin can archive, restore or delete price books.';
const notFound = (e: Refusal) => e.status === 404 && e.message === 'Price book not found.';
/** The demo ZenPOS export: PS000015 with Support on its products. */
const sampleBook = () => {
  const parsed = parseZenposPriceBook(SAMPLE_PRICE_BOOK_ROWS as unknown[][]);
  assert.ok(parsed.ok);
  return parsed.value;
};

test('the Product Head archives a promo: it is kept and logged, and hidden from everyone else', async () => {
  const { db, pricing, head, admin, accountant, manager } = await setup();
  try {
    const before = find((await pricing.snapshot(head)).books, 'PL000030');
    const since = await dbNow(db);
    // archivedAt comes from the API's clock, the log's times from the database's.
    const started = Date.now();
    const { book, pricing: snapshot } = await pricing.setArchived(head, 'PL000030', true);
    assert.equal(book.archivedBy, 'Demo Product Head');
    assert.ok(
      book.archivedAt &&
        Date.parse(book.archivedAt) >= started &&
        Date.parse(book.archivedAt) <= Date.now(),
    );
    // It is deactivated; nothing else changes: same products, same "Last updated".
    assert.equal(before.active, true);
    assert.equal(book.active, false);
    assert.equal((await stored(db, 'PL000030')).active, false);
    assert.deepStrictEqual({ ...book, archivedAt: null, archivedBy: null, active: true }, before);
    assert.equal((await stored(db, 'PL000030')).entries.length, before.entries.length);
    // The Product Head and Admins still get it, for the Archive page.
    assert.deepStrictEqual(find(snapshot.books, 'PL000030'), book);
    assert.deepStrictEqual(find((await pricing.snapshot(admin)).books, 'PL000030'), book);
    // Nobody else does: not the Accounting Head's calculator, not a manager granted every PL book.
    for (const viewer of [accountant, manager])
      assert.deepEqual(
        (await pricing.snapshot(viewer)).books.map((b) => b.id),
        ['PL000013', 'PL000034'],
        viewer.role,
      );

    const entries = await logSince(db, since);
    assert.deepEqual(
      entries.map((e) => [e.action, e.result, e.actorId, e.targets, e.summary]),
      [
        [
          'price-book.archived',
          'succeeded',
          'u-3',
          ['PL000030'],
          'PL000030 · November Monitor Sale',
        ],
      ],
    );
    assert.deepEqual(entries[0].changes, [
      { field: 'Archive', before: 'Not archived', after: 'Archived' },
      { field: 'Archived by', before: null, after: 'Demo Product Head' },
      { field: 'Status', before: 'Active', after: 'Inactive' },
    ]);
    assert.deepEqual(entries[0].details, { status: 'Inactive' });
  } finally {
    await db.$disconnect();
  }
});

test("an archived book can't change until it is restored; each refusal is logged", async () => {
  const { db, pricing, admin, head, manager, assistant } = await setup();
  try {
    await pricing.setArchived(head, 'PL000013', true);
    const kept = await stored(db, 'PL000013');
    const book = find((await pricing.snapshot(head)).books, 'PL000013');
    const edit = { ...draftFromBook(book), name: 'Changed while archived' };
    const archived = (e: Refusal) =>
      e.status === 409 && e.message === 'Price book PL000013 is archived. Restore it first.';

    const since = await dbNow(db);
    for (const actor of [head, admin]) {
      await assert.rejects(pricing.update(actor, 'PL000013', edit, book.updatedAt), archived);
      await assert.rejects(pricing.setActive(actor, 'PL000013', false), archived);
      await assert.rejects(pricing.duplicate(actor, 'PL000013'), archived);
      await assert.rejects(pricing.setLocked(actor, 'PL000013', true), archived);
    }
    // Both work on PL000013 (type PL, and that Price ID), yet it answers as if it did not exist.
    for (const actor of [manager, assistant]) {
      await assert.rejects(pricing.update(actor, 'PL000013', edit, book.updatedAt), notFound);
      await assert.rejects(pricing.setActive(actor, 'PL000013', false), notFound);
      await assert.rejects(pricing.duplicate(actor, 'PL000013'), notFound);
    }

    assert.deepEqual(await stored(db, 'PL000013'), kept);
    assert.equal(await db.priceBook.count(), 3);
    const refused = await logSince(db, since);
    const changes = ['price-book.edited', 'price-book.deactivated', 'price-book.duplicated'];
    assert.deepEqual(
      refused.map((e) => [e.action, e.actorId]),
      [
        ...[...changes, 'price-book.locked'].map((a) => [a, 'u-3']),
        ...[...changes, 'price-book.locked'].map((a) => [a, 'u-1']),
        ...changes.map(() => ['price-book.outside-access', 'u-4']),
        ...changes.map(() => ['price-book.outside-access', 'u-5']),
      ],
    );
    for (const entry of refused) {
      assert.equal(entry.result, 'refused');
      assert.ok(entry.targets.includes('PL000013'), entry.action);
    }
  } finally {
    await db.$disconnect();
  }
});

test('restoring brings the book back inactive, with its Price ID added if its name was taken', async () => {
  const { db, pricing, head, admin, accountant } = await setup();
  try {
    const before = find((await pricing.snapshot(head)).books, 'PL000030');
    await pricing.setArchived(head, 'PL000030', true);
    // Its name is free while it is archived.
    const { book: taker } = await pricing.create(head, {
      ...emptyDraft('2026-12-07'),
      name: 'november monitor sale',
    });
    assert.equal(taker.name, 'november monitor sale');

    const since = await dbNow(db);
    // An Admin may restore the Product Head's archive.
    const { book: restored } = await pricing.setArchived(admin, 'PL000030', false);
    assert.equal(restored.name, 'November Monitor Sale (PL000030)');
    // Archiving deactivated it, so it comes back inactive; activating it is a separate step.
    assert.equal(restored.active, false);
    assert.deepStrictEqual({ ...restored, name: before.name, active: true }, before);
    // Back for everyone, the calculator included.
    assert.deepStrictEqual(find((await pricing.snapshot(accountant)).books, 'PL000030'), restored);

    const entries = await logSince(db, since);
    assert.deepEqual(
      entries.map((e) => [e.action, e.result, e.actorId, e.targets, e.summary]),
      [
        [
          'price-book.restored',
          'succeeded',
          'u-1',
          ['PL000030'],
          'PL000030 · November Monitor Sale (PL000030)',
        ],
      ],
    );
    assert.deepEqual(entries[0].changes, [
      { field: 'Archive', before: 'Archived', after: 'Not archived' },
      { field: 'Archived by', before: 'Demo Product Head', after: null },
      { field: 'Name', before: 'November Monitor Sale', after: 'November Monitor Sale (PL000030)' },
    ]);
    assert.deepEqual(entries[0].details, { status: 'Inactive' });
  } finally {
    await db.$disconnect();
  }
});

test('an archived Price ID is refused for new and imported books; each refusal is logged', async () => {
  const { db, pricing, head, admin, manager } = await setup();
  try {
    await pricing.importBook(head, 'sample.xlsx', sampleBook());
    await pricing.setArchived(head, 'PS000015', true);
    await pricing.setArchived(head, 'PL000030', true);
    const kept = await stored(db, 'PS000015');
    const books = await db.priceBook.count();
    const draft = (id: string) => ({
      ...emptyDraft('2026-12-07'),
      autoId: false,
      id,
      name: 'Reused',
    });
    const archivedId = (id: string) => (e: Refusal) =>
      e.status === 409 &&
      e.message ===
        `Price ID ${id} is archived. Restore it, or delete it for good, before using it again.`;

    const since = await dbNow(db);
    await assert.rejects(pricing.create(head, draft('ps000015')), archivedId('PS000015'));
    await assert.rejects(pricing.create(admin, draft('PS000015')), archivedId('PS000015'));
    await assert.rejects(
      pricing.importBook(head, 'again.xlsx', sampleBook()),
      archivedId('PS000015'),
    );
    // The manager may create PL books but can't see archived ones: it is "used", as today.
    await assert.rejects(
      pricing.create(manager, draft('PL000030')),
      (e: Refusal) => e.status === 400 && e.message === 'Price ID PL000030 is already used.',
    );

    assert.deepEqual(await stored(db, 'PS000015'), kept);
    assert.equal(await db.priceBook.count(), books);
    assert.deepEqual(
      (await logSince(db, since)).map((e) => [e.action, e.result, e.actorId, e.targets]),
      [
        ['price-book.created', 'refused', 'u-3', ['PS000015']],
        ['price-book.created', 'refused', 'u-1', ['PS000015']],
        ['price-book.imported', 'refused', 'u-3', ['PS000015', 'again.xlsx']],
        ['price-book.created', 'refused', 'u-4', ['PL000030']],
      ],
    );
  } finally {
    await db.$disconnect();
  }
});

test("Product Managers and Product Assistants can't archive, restore or delete, even books they work on", async () => {
  const { db, pricing, head, manager, assistant } = await setup();
  try {
    const since = await dbNow(db);
    for (const actor of [manager, assistant]) {
      await assert.rejects(pricing.setArchived(actor, 'PL000013', true), denied);
      await assert.rejects(pricing.remove(actor, 'PL000013'), denied);
    }
    await pricing.setArchived(head, 'PL000013', true);
    for (const actor of [manager, assistant])
      await assert.rejects(pricing.setArchived(actor, 'PL000013', false), denied);
    assert.equal(
      find((await pricing.snapshot(head)).books, 'PL000013').archivedBy,
      'Demo Product Head',
    );

    assert.deepEqual(
      (await logSince(db, since)).map((e) => [e.action, e.result, e.actorId, e.targets]),
      [
        ['price-book.archived', 'refused', 'u-4', ['PL000013']],
        ['price-book.deleted', 'refused', 'u-4', ['PL000013']],
        ['price-book.archived', 'refused', 'u-5', ['PL000013']],
        ['price-book.deleted', 'refused', 'u-5', ['PL000013']],
        ['price-book.archived', 'succeeded', 'u-3', ['PL000013']],
        ['price-book.restored', 'refused', 'u-4', ['PL000013']],
        ['price-book.restored', 'refused', 'u-5', ['PL000013']],
      ],
    );
  } finally {
    await db.$disconnect();
  }
});

test("a locked book can't be archived or deleted; only an archived book can be deleted for good", async () => {
  const { db, pricing, head, admin } = await setup();
  try {
    await pricing.setLocked(head, 'PL000030', true);
    const locked = (e: Refusal) =>
      e.status === 409 &&
      e.message ===
        'Price book PL000030 is locked by Demo Product Head. Ask the Product Head or an Admin to unlock it first.';
    await assert.rejects(pricing.setArchived(head, 'PL000030', true), locked);
    await assert.rejects(pricing.remove(admin, 'PL000030'), locked);
    await pricing.setLocked(head, 'PL000030', false);
    // Unlocked but not archived: Delete is only for archived books.
    await assert.rejects(
      pricing.remove(admin, 'PL000030'),
      (e: Refusal) =>
        e.status === 400 &&
        e.message ===
          'Price book PL000030 is not archived. Archive it before deleting it for good.',
    );
    assert.equal(await db.priceBook.count({ where: { id: 'PL000030' } }), 1);
    await pricing.setArchived(head, 'PL000030', true);

    const since = await dbNow(db);
    const snapshot = await pricing.remove(admin, 'PL000030');
    assert.ok(!snapshot.books.some((b) => b.id === 'PL000030'));
    assert.equal(await db.priceBook.count({ where: { id: 'PL000030' } }), 0);
    assert.equal(await db.priceBookEntry.count({ where: { priceBookId: 'PL000030' } }), 0);
    assert.deepEqual(
      (await logSince(db, since)).map((e) => [e.action, e.result, e.actorId, e.targets]),
      [['price-book.deleted', 'succeeded', 'u-1', ['PL000030']]],
    );
  } finally {
    await db.$disconnect();
  }
});

test('archiving twice or restoring a book that is not archived is refused', async () => {
  const { db, pricing, head } = await setup();
  try {
    await pricing.setArchived(head, 'PL000030', true);
    await assert.rejects(
      pricing.setArchived(head, 'PL000030', true),
      (e: Refusal) => e.status === 400 && e.message === 'Price book PL000030 is already archived.',
    );
    await assert.rejects(
      pricing.setArchived(head, 'PL000013', false),
      (e: Refusal) => e.status === 400 && e.message === 'Price book PL000013 is not archived.',
    );
  } finally {
    await db.$disconnect();
  }
});

test('the database keeps an archive whole, never with a lock, and frees the archived name', async () => {
  const db = await freshDb();
  try {
    const at = new Date();
    await assert.rejects(
      db.priceBook.update({ where: { id: 'PL000013' }, data: { archivedAt: at } }),
      /price_books_archive_check/,
    );
    await assert.rejects(
      db.priceBook.update({ where: { id: 'PL000013' }, data: { archivedBy: 'Someone' } }),
      /price_books_archive_check/,
    );
    await assert.rejects(
      db.priceBook.update({
        where: { id: 'PL000013' },
        data: { archivedAt: at, archivedBy: 'Head', lockedAt: at, lockedBy: 'Head' },
      }),
      /price_books_archive_lock_check/,
    );

    await db.priceBook.update({
      where: { id: 'PL000030' },
      data: { archivedAt: at, archivedBy: 'Head' },
    });
    await db.priceBook.update({
      where: { id: 'PL000034' },
      data: { name: 'NOVEMBER MONITOR SALE' },
    });
    await assert.rejects(
      db.priceBook.update({ where: { id: 'PL000013' }, data: { name: 'november monitor sale' } }),
      (e) => code(e) === 'P2002',
    );
  } finally {
    await db.$disconnect();
  }
});

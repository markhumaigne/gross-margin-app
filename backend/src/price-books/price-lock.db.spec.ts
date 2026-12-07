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
import { draftFromBook, PriceBook } from '../../../shared/price-books/price-books';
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
const lockedBy = (id: string, name: string) =>
  `Price book ${id} is locked by ${name}. Ask the Product Head or an Admin to unlock it first.`;
/** The demo ZenPOS export: PS000015 with one product carrying Support after an edit. */
const sampleBook = () => {
  const parsed = parseZenposPriceBook(SAMPLE_PRICE_BOOK_ROWS as unknown[][]);
  assert.ok(parsed.ok);
  return parsed.value;
};

test('the Product Head locks a promo: it stays active, and who and when are kept and logged', async () => {
  const { db, pricing, head, accountant } = await setup();
  try {
    const before = find((await pricing.snapshot(head)).books, 'PL000030');
    const since = await dbNow(db);
    // lockedAt comes from the API's clock, the log's times from the database's.
    const started = Date.now();
    const { book, pricing: snapshot } = await pricing.setLocked(head, 'PL000030', true);
    assert.equal(book.lockedBy, 'Demo Product Head');
    assert.ok(
      book.lockedAt &&
        Date.parse(book.lockedAt) >= started &&
        Date.parse(book.lockedAt) <= Date.now(),
    );
    // Nothing else changes: still active, same products, same "Last updated".
    assert.deepStrictEqual({ ...book, lockedAt: null, lockedBy: null }, before);
    assert.deepStrictEqual(find(snapshot.books, 'PL000030'), book);
    // The calculator still gets it, active and with its prices.
    assert.deepStrictEqual(find((await pricing.snapshot(accountant)).books, 'PL000030'), book);

    const entries = await logSince(db, since);
    assert.deepEqual(
      entries.map((e) => [e.action, e.result, e.actorId, e.targets, e.summary]),
      [['price-book.locked', 'succeeded', 'u-3', ['PL000030'], 'PL000030 · November Monitor Sale']],
    );
    assert.deepEqual(entries[0].changes, [
      { field: 'Lock', before: 'Unlocked', after: 'Locked' },
      { field: 'Locked by', before: null, after: 'Demo Product Head' },
    ]);
    assert.deepEqual(entries[0].details, { status: 'Active' });
  } finally {
    await db.$disconnect();
  }
});

test('nobody can change a locked book, the Product Head included; each refusal is logged', async () => {
  const { db, pricing, admin, head, manager, assistant } = await setup();
  try {
    await pricing.setLocked(head, 'PL000013', true);
    const stored = await db.priceBook.findUniqueOrThrow({
      where: { id: 'PL000013' },
      include: { entries: true },
    });
    const books = await db.priceBook.count();
    const book = find((await pricing.snapshot(head)).books, 'PL000013');
    const edit = { ...draftFromBook(book), name: 'Changed while locked' };
    const locked = (e: Refusal) =>
      e.status === 409 && e.message === lockedBy('PL000013', 'Demo Product Head');

    const since = await dbNow(db);
    // The manager (type PL) and the assistant (PL000013) both have access to this book.
    for (const actor of [head, admin, manager, assistant]) {
      await assert.rejects(pricing.update(actor, 'PL000013', edit, book.updatedAt), locked);
      await assert.rejects(pricing.setActive(actor, 'PL000013', false), locked);
      await assert.rejects(pricing.duplicate(actor, 'PL000013'), locked);
      // Only the Product Head and Admins may delete at all (issue #14).
      if (actor === head || actor === admin)
        await assert.rejects(pricing.remove(actor, 'PL000013'), locked);
    }
    await assert.rejects(
      pricing.importBook(head, 'pl.xlsx', { ...sampleBook(), priceId: 'PL000013' }),
      locked,
    );

    assert.deepEqual(
      await db.priceBook.findUniqueOrThrow({
        where: { id: 'PL000013' },
        include: { entries: true },
      }),
      stored,
    );
    assert.equal(await db.priceBook.count(), books);
    const refused = await logSince(db, since);
    const perActor = (id: string, deletes = false) => [
      ['price-book.edited', id],
      ['price-book.deactivated', id],
      ['price-book.duplicated', id],
      ...(deletes ? [['price-book.deleted', id]] : []),
    ];
    assert.deepEqual(
      refused.map((e) => [e.action, e.actorId]),
      [
        ...perActor('u-3', true),
        ...perActor('u-1', true),
        ...perActor('u-4'),
        ...perActor('u-5'),
        ['price-book.imported', 'u-3'],
      ],
    );
    for (const entry of refused) {
      assert.equal(entry.result, 'refused');
      assert.ok(entry.targets.includes('PL000013'), entry.action);
      assert.equal(entry.reason, lockedBy('PL000013', 'Demo Product Head'));
    }
  } finally {
    await db.$disconnect();
  }
});

test('Product Managers and Product Assistants cannot lock or unlock, even books they work on', async () => {
  const { db, pricing, head, manager, assistant } = await setup();
  try {
    const denied = (e: Refusal) =>
      e.status === 403 &&
      e.message === 'Only the Product Head or an Admin can lock or unlock price books.';
    const since = await dbNow(db);
    await assert.rejects(pricing.setLocked(manager, 'PL000013', true), denied);
    await assert.rejects(pricing.setLocked(assistant, 'PL000013', true), denied);
    await pricing.setLocked(head, 'PL000013', true);
    await assert.rejects(pricing.setLocked(manager, 'PL000013', false), denied);
    await assert.rejects(pricing.setLocked(assistant, 'PL000013', false), denied);
    const book = find((await pricing.snapshot(head)).books, 'PL000013');
    assert.equal(book.lockedBy, 'Demo Product Head');

    assert.deepEqual(
      (await logSince(db, since)).map((e) => [e.action, e.result, e.actorId, e.targets]),
      [
        ['price-book.locked', 'refused', 'u-4', ['PL000013']],
        ['price-book.locked', 'refused', 'u-5', ['PL000013']],
        ['price-book.locked', 'succeeded', 'u-3', ['PL000013']],
        ['price-book.unlocked', 'refused', 'u-4', ['PL000013']],
        ['price-book.unlocked', 'refused', 'u-5', ['PL000013']],
      ],
    );
  } finally {
    await db.$disconnect();
  }
});

test('unlocking makes the book and its Support editable again; it can be locked again', async () => {
  const { db, pricing, admin, head } = await setup();
  try {
    await pricing.importBook(head, 'sample.xlsx', sampleBook());
    await pricing.setLocked(head, 'PS000015', true);
    const book = find((await pricing.snapshot(head)).books, 'PS000015');
    const withSupport = (value: string) => {
      const draft = draftFromBook(book);
      draft.entries[0] = { ...draft.entries[0], support: value };
      return draft;
    };
    await assert.rejects(
      pricing.update(head, 'PS000015', withSupport('25.00'), book.updatedAt),
      (e: Refusal) => e.status === 409,
    );

    // An Admin may unlock the Product Head's lock.
    const since = await dbNow(db);
    const { book: unlocked } = await pricing.setLocked(admin, 'PS000015', false);
    assert.equal(unlocked.lockedAt, null);
    assert.equal(unlocked.lockedBy, null);
    const { book: saved } = await pricing.update(
      head,
      'PS000015',
      withSupport('25.00'),
      book.updatedAt,
    );
    assert.equal(saved.entries[0].support, 25);
    const { book: relocked } = await pricing.setLocked(head, 'PS000015', true);
    assert.equal(relocked.entries[0].support, 25);
    assert.equal(relocked.lockedBy, 'Demo Product Head');
    await assert.rejects(pricing.setActive(head, 'PS000015', false), (e: Refusal) =>
      /is locked by Demo Product Head/.test(e.message ?? ''),
    );

    const entries = await logSince(db, since);
    assert.deepEqual(
      entries.map((e) => [e.action, e.result, e.actorId]),
      [
        ['price-book.unlocked', 'succeeded', 'u-1'],
        ['price-book.support-changed', 'succeeded', 'u-3'],
        ['price-book.locked', 'succeeded', 'u-3'],
        ['price-book.deactivated', 'refused', 'u-3'],
      ],
    );
    assert.deepEqual(entries[0].changes, [
      { field: 'Lock', before: 'Locked', after: 'Unlocked' },
      { field: 'Locked by', before: 'Demo Product Head', after: null },
    ]);
  } finally {
    await db.$disconnect();
  }
});

test('locking twice is refused; a locked book outside access is still not found', async () => {
  const { db, pricing, head, assistant } = await setup();
  try {
    await pricing.setLocked(head, 'PL000030', true);
    await assert.rejects(
      pricing.setLocked(head, 'PL000030', true),
      (e: Refusal) => e.status === 400 && e.message === 'Price book PL000030 is already locked.',
    );
    await assert.rejects(
      pricing.setLocked(head, 'PL000013', false),
      (e: Refusal) => e.status === 400 && e.message === 'Price book PL000013 is already unlocked.',
    );
    // The assistant only has PL000013: PL000030 answers as if it did not exist.
    await assert.rejects(
      pricing.setActive(assistant, 'PL000030', false),
      (e: Refusal) => e.status === 404 && e.message === 'Price book not found.',
    );
  } finally {
    await db.$disconnect();
  }
});

test('the database keeps who and when together on a lock', async () => {
  const db = await freshDb();
  try {
    await assert.rejects(
      db.priceBook.update({ where: { id: 'PL000013' }, data: { lockedAt: new Date() } }),
      /price_books_lock_check/,
    );
    await assert.rejects(
      db.priceBook.update({ where: { id: 'PL000013' }, data: { lockedBy: 'Someone' } }),
      /price_books_lock_check/,
    );
  } finally {
    await db.$disconnect();
  }
});

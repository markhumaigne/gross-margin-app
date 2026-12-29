import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from '../../../shared/testing/harness';
import { freshDb } from '../../test/db-helpers';
import { AccountsRepository } from '../accounts/accounts.repository';
import { AccountsService } from '../accounts/accounts.service';
import { ActivityLogService } from '../activity/activity-log.service';
import type { PrismaService } from '../database/prisma.service';
import type { PrismaClient } from '../generated/prisma/client';
import { PricingRepository } from './pricing.repository';
import { PricingService } from './pricing.service';
import { draftFromBook, PriceBookDraft } from '../../../shared/price-books/price-books';

type Refusal = { status?: number; message?: string };

/** u-1 Admin, u-3 Product Head, u-4 Product Manager (type PL), u-5 Product Assistant (PL000013). */
async function setup() {
  const db = await freshDb();
  const prisma = db as unknown as PrismaService;
  const repository = new AccountsRepository(prisma);
  const activity = new ActivityLogService(prisma);
  const pricing = new PricingService(prisma, new PricingRepository(prisma), activity, repository);
  const accounts = new AccountsService(prisma, repository, activity);
  const user = async (id: string) => (await repository.findById(id))!;
  return {
    db,
    pricing,
    accounts,
    user,
    admin: await user('u-1'),
    head: await user('u-3'),
    manager: await user('u-4'),
    assistant: await user('u-5'),
  };
}

const ids = (books: readonly { id: string }[]) => books.map((b) => b.id);
const dbNow = async (db: PrismaClient): Promise<Date> =>
  (await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`)[0].now;
const draft = (values: Partial<PriceBookDraft> = {}): PriceBookDraft => ({
  autoId: true,
  id: '',
  name: 'Access check ' + Math.random().toString(36).slice(2, 8),
  description: '',
  effectiveDate: '2026-11-01',
  expirationDate: '',
  active: true,
  entries: [],
  ...values,
});

test('the snapshot shows each person only the books they may work on', async () => {
  const { db, pricing, admin, head, manager, assistant } = await setup();
  try {
    assert.deepEqual(ids((await pricing.snapshot(assistant)).books), ['PL000013']);
    assert.deepEqual(ids((await pricing.snapshot(manager)).books), [
      'PL000013',
      'PL000030',
      'PL000034',
    ]);
    assert.equal((await pricing.snapshot(head)).books.length, 3);
    assert.deepEqual((await pricing.snapshot(assistant)).access, {
      all: false,
      createTypes: [],
      canImport: false,
      canLock: false,
      canArchive: false,
    });
    assert.deepEqual((await pricing.snapshot(admin)).access, {
      all: true,
      createTypes: ['PS', 'PI', 'PL'],
      canImport: true,
      canLock: true,
      canArchive: true,
    });
  } finally {
    await db.$disconnect();
  }
});

test('out-of-access writes are refused as not found, change nothing and are logged', async () => {
  const { db, pricing, assistant } = await setup();
  try {
    const stored = await db.priceBook.findUniqueOrThrow({ where: { id: 'PL000030' } });
    const book = (await pricing.snapshot({ ...assistant, role: 'admin' })).books.find(
      (b) => b.id === 'PL000030',
    )!;
    const since = await dbNow(db);
    const notFound = (e: Refusal) => e.status === 404 && e.message === 'Price book not found.';
    await assert.rejects(
      pricing.update(assistant, 'PL000030', { ...draftFromBook(book), name: 'Taken over' }),
      notFound,
    );
    await assert.rejects(pricing.duplicate(assistant, 'PL000030'), notFound);
    await assert.rejects(pricing.setActive(assistant, 'PL000030', false), notFound);
    // Deleting is only for the Product Head and Admins, whatever the book (issue #14).
    await assert.rejects(
      pricing.remove(assistant, 'PL000030'),
      (e: Refusal) =>
        e.status === 403 &&
        e.message ===
          'Only the Product Head or an Admin can archive, restore or delete price books.',
    );
    const after = await db.priceBook.findUniqueOrThrow({ where: { id: 'PL000030' } });
    assert.deepEqual(after, stored);
    assert.equal(await db.priceBook.count(), 3);
    const refused = await db.activityLog.findMany({
      where: { occurredAt: { gte: since } },
      orderBy: { id: 'asc' },
    });
    assert.deepEqual(
      refused.map((e) => [e.action, e.result, e.actorId, e.targets.includes('PL000030')]),
      [
        ['price-book.not-found', 'refused', 'u-5', true],
        ['price-book.not-found', 'refused', 'u-5', true],
        ['price-book.not-found', 'refused', 'u-5', true],
        ['price-book.deleted', 'refused', 'u-5', true],
      ],
    );
    assert.deepEqual(
      refused.slice(0, 3).map((e) => e.summary),
      [
        'Edit price book PL000030',
        'Duplicate price book PL000030',
        'Deactivate price book PL000030',
      ],
    );
  } finally {
    await db.$disconnect();
  }
});

test('write responses only carry visible books', async () => {
  const { db, pricing, assistant } = await setup();
  try {
    const { book, pricing: snapshot } = await pricing.setActive(assistant, 'PL000013', false);
    assert.equal(book.active, false);
    assert.deepEqual(ids(snapshot.books), ['PL000013']);
    assert.equal(snapshot.access?.all, false);
  } finally {
    await db.$disconnect();
  }
});

test('creating a book needs a type grant', async () => {
  const { db, pricing, manager, assistant } = await setup();
  try {
    await assert.rejects(
      pricing.create(assistant, draft()),
      (e: Refusal) =>
        e.status === 403 &&
        e.message === "You can't create PL price books. Ask your Product Head for access.",
    );
    await assert.rejects(
      pricing.create(manager, draft({ autoPrefix: 'PS' })),
      (e: Refusal) => e.status === 403 && /create PS price books/.test(e.message ?? ''),
    );
    await assert.rejects(
      pricing.create(manager, draft({ autoId: false, id: 'PI000007' })),
      (e: Refusal) => e.status === 403,
    );
    assert.equal(await db.priceBook.count(), 3);
  } finally {
    await db.$disconnect();
  }
});

test('a created or duplicated book joins the creator’s access', async () => {
  const { db, pricing, manager, assistant, user } = await setup();
  try {
    const since = await dbNow(db);
    const { book: created } = await pricing.create(manager, draft());
    assert.equal(created.id, 'PL000035');
    assert.ok(
      await db.priceBookGrant.findUnique({
        where: { userId_priceBookId: { userId: 'u-4', priceBookId: 'PL000035' } },
      }),
    );
    const { book: copy, pricing: snapshot } = await pricing.duplicate(assistant, 'PL000013');
    assert.equal(copy.id, 'PL000036');
    assert.deepEqual(ids(snapshot.books), ['PL000013', 'PL000036']);
    assert.deepEqual((await user('u-5')).access, {
      types: [],
      priceIds: ['PL000013', 'PL000036'],
    });
    const grants = await db.activityLog.findMany({
      where: { occurredAt: { gte: since }, action: 'account.access-changed' },
      orderBy: { id: 'asc' },
    });
    assert.deepEqual(
      grants.map((e) => [e.actorId, e.targets]),
      [
        ['u-4', ['productmanager', 'PL000035']],
        ['u-5', ['productassistant', 'PL000036']],
      ],
    );
  } finally {
    await db.$disconnect();
  }
});

test('a reused Price ID does not inherit grants', async () => {
  const { db, pricing, admin, user } = await setup();
  try {
    await db.priceBookGrant.create({ data: { userId: 'u-5', priceBookId: 'PL000034' } });
    // Read the account again each time: its access is what the database holds now.
    assert.deepEqual(ids((await pricing.snapshot(await user('u-5'))).books), [
      'PL000013',
      'PL000034',
    ]);
    await pricing.setArchived(admin, 'PL000034', true);
    await pricing.remove(admin, 'PL000034');
    await pricing.create(admin, draft({ autoId: false, id: 'PL000034' }));
    assert.equal(await db.priceBookGrant.count({ where: { priceBookId: 'PL000034' } }), 0);
    assert.deepEqual(ids((await pricing.snapshot(await user('u-5'))).books), ['PL000013']);
  } finally {
    await db.$disconnect();
  }
});

test('a Price ID is looked up in any case, with whether its book is archived', async () => {
  const { db, pricing, admin } = await setup();
  try {
    const books = new PricingRepository(db as unknown as PrismaService);
    assert.deepEqual(await books.findArchive(' pl000030 '), { archivedAt: null });
    await pricing.setArchived(admin, 'PL000030', true);
    assert.ok((await books.findArchive('PL000030'))?.archivedAt instanceof Date);
    assert.equal(await books.findArchive('PL999999'), null);
    // Not a Price ID, and not something Postgres accepts as text.
    assert.equal(await books.findArchive('PL\x0000030'), null);
  } finally {
    await db.$disconnect();
  }
});

test('one price book is read on its own, with everything the list has of it', async () => {
  const { db, pricing, admin, assistant } = await setup();
  try {
    const books = new PricingRepository(db as unknown as PrismaService);
    const listed = (await books.load()).books.find((b) => b.id === 'PL000013')!;
    assert.ok(listed.entries.length > 1);
    assert.deepEqual(await books.find(' pl000013 '), listed);
    for (const id of ['PL999999', 'PL\x0000013', '']) assert.equal(await books.find(id), null);

    const notFound = (e: Refusal) => e.status === 404 && e.message === 'Price book not found.';
    assert.deepEqual(await pricing.open(assistant, 'PL000013'), listed);
    await assert.rejects(pricing.open(assistant, 'PL000030'), notFound);
    await assert.rejects(pricing.open(admin, 'PL999999'), notFound);
    await pricing.setArchived(admin, 'PL000013', true);
    await assert.rejects(pricing.open(assistant, 'PL000013'), notFound);
    assert.ok((await pricing.open(admin, 'PL000013')).archivedAt);
  } finally {
    await db.$disconnect();
  }
});

test('revoked access applies to the next request, even one already authorized', async () => {
  const { db, pricing, accounts, head, manager } = await setup();
  try {
    await accounts.setAccess(head, 'u-4', { types: [], priceIds: [] });
    const since = await dbNow(db);
    // `manager` still carries the PL grant it had when the request was authorized.
    await assert.rejects(
      pricing.setActive(manager, 'PL000030', false, '198.51.100.7'),
      (e: Refusal) => e.status === 404,
    );
    const [attempt] = await db.activityLog.findMany({ where: { occurredAt: { gte: since } } });
    assert.deepEqual(
      [attempt.action, attempt.summary, attempt.hiddenReason, attempt.ipAddress],
      [
        'price-book.not-found',
        'Deactivate price book PL000030',
        'The price book exists, but it is outside their access.',
        '198.51.100.7',
      ],
    );
    assert.equal(
      (await db.priceBook.findUniqueOrThrow({ where: { id: 'PL000030' } })).active,
      true,
    );
  } finally {
    await db.$disconnect();
  }
});

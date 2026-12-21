import 'reflect-metadata';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { test } from '../../../shared/testing/harness';
import type { PrismaClient } from '../generated/prisma/client';
import { emptyDb, freshDb } from '../../test/db-helpers';
import { ActivityLogService } from '../activity/activity-log.service';
import type { PrismaService } from '../database/prisma.service';
import { seedIfEmpty } from '../database/seed';
import { AccountsRepository } from './accounts.repository';
import { AccountsService } from './accounts.service';
import { createFirstAdmin, SETUP_ACTOR } from './first-admin';

const DRAFT = {
  username: 'jane.cruz',
  displayName: 'Jane Cruz',
  password: 'first-admin-passphrase',
};

/** Every stored account (hashes included), permission and price book, to compare before and after. */
async function snapshot(db: PrismaClient): Promise<unknown> {
  return {
    users: await db.user.findMany({ orderBy: { id: 'asc' } }),
    typeGrants: await db.priceTypeGrant.findMany({
      orderBy: [{ userId: 'asc' }, { priceType: 'asc' }],
    }),
    bookGrants: await db.priceBookGrant.findMany({
      orderBy: [{ userId: 'asc' }, { priceBookId: 'asc' }],
    }),
    books: await db.priceBook.findMany({ orderBy: { id: 'asc' } }),
    entries: await db.priceBookEntry.findMany({
      orderBy: [{ priceBookId: 'asc' }, { position: 'asc' }],
    }),
  };
}

const lastLogId = async (db: PrismaClient): Promise<bigint> =>
  (await db.activityLog.aggregate({ _max: { id: true } }))._max.id ?? 0n;

test('first-time setup creates one active Admin and nothing else', async () => {
  const db = await emptyDb();
  try {
    const since = await lastLogId(db);
    assert.deepEqual(await createFirstAdmin(db, DRAFT), { outcome: 'created' });

    const users = await db.user.findMany();
    assert.equal(users.length, 1);
    const [admin] = users;
    assert.equal(admin.id, 'u-1');
    assert.equal(admin.username, 'jane.cruz');
    assert.equal(admin.displayName, 'Jane Cruz');
    assert.equal(admin.role, 'admin');
    assert.equal(admin.active, true);
    assert.equal(admin.resignedAt, null);
    assert.ok(admin.passwordHash.startsWith('$2'));
    assert.ok(await bcrypt.compare(DRAFT.password, admin.passwordHash));
    assert.equal(await db.priceBook.count(), 0);
    assert.equal(await db.priceTypeGrant.count(), 0);
    assert.equal(await db.priceBookGrant.count(), 0);

    const entries = await db.activityLog.findMany({ where: { id: { gt: since } } });
    assert.equal(entries.length, 1);
    const [entry] = entries;
    assert.equal(entry.action, 'account.created');
    assert.equal(entry.result, 'succeeded');
    assert.equal(entry.actorId, null);
    assert.equal(entry.actorUsername, SETUP_ACTOR.username);
    assert.deepEqual(entry.targets, ['jane.cruz']);
    assert.match(entry.summary, /jane\.cruz \(Jane Cruz\), Admin/);
    const stored = JSON.stringify(entry, (_key, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    );
    assert.ok(!stored.includes(DRAFT.password), 'the log entry never holds the password');
    assert.ok(!stored.includes(admin.passwordHash), 'the log entry never holds the hash');
  } finally {
    await db.$disconnect();
  }
});

test('a second setup run leaves accounts, permissions, price books and the log unchanged', async () => {
  const db = await emptyDb();
  try {
    await createFirstAdmin(db, DRAFT);
    const before = await snapshot(db);
    const since = await lastLogId(db);

    const again = await createFirstAdmin(db, {
      username: 'someone.else',
      displayName: 'Someone Else',
      password: 'another-passphrase',
    });

    assert.deepEqual(again, { outcome: 'skipped', accounts: 1, demoAccounts: 0 });
    assert.deepEqual(await snapshot(db), before);
    assert.equal(await lastLogId(db), since);
  } finally {
    await db.$disconnect();
  }
});

test('setup leaves a database with demo accounts unchanged and counts them', async () => {
  const db = await freshDb();
  try {
    const before = await snapshot(db);
    const since = await lastLogId(db);

    assert.deepEqual(await createFirstAdmin(db, DRAFT), {
      outcome: 'skipped',
      accounts: 5,
      demoAccounts: 5,
    });
    assert.deepEqual(await snapshot(db), before);
    assert.equal(await lastLogId(db), since);
  } finally {
    await db.$disconnect();
  }
});

test('setup refuses a published demo password before touching the database', async () => {
  const db = await emptyDb();
  try {
    await assert.rejects(
      createFirstAdmin(db, { ...DRAFT, password: 'Admin123!' }),
      /published for the demo accounts/,
    );
    assert.equal(await db.user.count(), 0);
  } finally {
    await db.$disconnect();
  }
});

test('development seeding adds demo accounts to an empty database, never to a set-up one', async () => {
  const db = await emptyDb();
  try {
    assert.equal(await seedIfEmpty(db), 'seeded');
    assert.equal(await db.user.count(), 5);
    assert.equal(await db.priceBook.count(), 3);
  } finally {
    await db.$disconnect();
  }

  const installed = await emptyDb();
  try {
    await createFirstAdmin(installed, DRAFT);
    const before = await snapshot(installed);
    assert.equal(await seedIfEmpty(installed), 'skipped');
    assert.deepEqual(await snapshot(installed), before);
  } finally {
    await installed.$disconnect();
  }
});

test('after setup, the first Admin adds a person and gives them the Accounting Head role', async () => {
  const db = await emptyDb();
  try {
    await createFirstAdmin(db, DRAFT);
    const prisma = db as unknown as PrismaService;
    const repository = new AccountsRepository(prisma);
    const accounts = new AccountsService(prisma, repository, new ActivityLogService(prisma));
    const admin = (await repository.findById('u-1'))!;
    await accounts.add(admin, {
      username: 'ana.reyes',
      displayName: 'Ana Reyes',
      password: 'ana-reyes-passphrase',
      role: 'product-manager',
    });
    const since = await lastLogId(db);

    const users = await accounts.transferAccountingHead(admin, 'u-2', 'product-manager');

    assert.deepEqual(
      users.map((u) => [u.username, u.role]),
      [
        ['jane.cruz', 'admin'],
        ['ana.reyes', 'accounting-head'],
      ],
    );
    const [entry] = await db.activityLog.findMany({ where: { id: { gt: since } } });
    assert.equal(entry.summary, 'Account ana.reyes (Ana Reyes) becomes Accounting Head');
  } finally {
    await db.$disconnect();
  }
});

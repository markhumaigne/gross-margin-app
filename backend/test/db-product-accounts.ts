import 'reflect-metadata';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { test } from '../../shared/testing/harness';
import { freshDb } from './db-helpers';
import { AccountsRepository } from '../src/accounts/accounts.repository';
import { AccountsService } from '../src/accounts/accounts.service';
import { ActivityLogService } from '../src/activity/activity-log.service';
import type { PrismaService } from '../src/database/prisma.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { SEED_USERS } from '../../shared/seed/users';

type Refusal = { status?: number; message?: string };

const service = (db: PrismaClient) => {
  const prisma = db as unknown as PrismaService;
  const repository = new AccountsRepository(prisma);
  const accounts = new AccountsService(prisma, repository, new ActivityLogService(prisma));
  return { accounts, repository };
};
const dbNow = async (db: PrismaClient): Promise<Date> =>
  (await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`)[0].now;
const entriesSince = (db: PrismaClient, since: Date) =>
  db.activityLog.findMany({ where: { occurredAt: { gte: since } }, orderBy: { id: 'asc' } });
const seedAccounts = () => SEED_USERS.map(({ password: _password, ...u }) => u);

test('the Product Head cannot reach Admin accounts', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const head = (await repository.findById('u-3'))!;
    const admin = (await repository.findById('u-1'))!;
    assert.deepEqual(
      (await accounts.list(head)).map((u) => u.username),
      ['productmanager', 'productassistant'],
    );
    await assert.rejects(
      accounts.setActive(head, 'u-1', false),
      (e: Refusal) => e.status === 404 && e.message === 'Account not found.',
    );
    await assert.rejects(
      accounts.resetPassword(head, 'u-2', 'Password123!'),
      (e: Refusal) => e.status === 404,
    );
    await assert.rejects(
      accounts.transferProductHead(head, 'u-4', 'admin'),
      (e: Refusal) => e.status === 400,
    );
    assert.deepEqual(await accounts.list(admin), seedAccounts());
  } finally {
    await db.$disconnect();
  }
});

test('creating a Product Manager with access logs created and access-changed', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const head = (await repository.findById('u-3'))!;
    const since = await dbNow(db);
    const users = await accounts.add(head, {
      username: 'pm2',
      displayName: 'Pat Manager',
      password: 'Password123!',
      role: 'product-manager',
      access: { types: ['PS'], priceIds: ['PL000030'] },
    });
    assert.deepEqual(users.find((u) => u.username === 'pm2')?.access, {
      types: ['PS'],
      priceIds: ['PL000030'],
    });
    assert.deepEqual(
      await db.priceBookGrant.findMany({ where: { userId: 'u-6' }, select: { priceBookId: true } }),
      [{ priceBookId: 'PL000030' }],
    );
    const [created, access] = await entriesSince(db, since);
    assert.equal(created.action, 'account.created');
    assert.deepEqual(created.targets, ['pm2']);
    assert.ok(!(created.changes as { field: string }[]).some((c) => c.field.startsWith('Price')));
    assert.equal(access.action, 'account.access-changed');
    assert.deepEqual(access.targets, ['pm2', 'PL000030']);
    assert.deepEqual(access.changes, [
      { field: 'Price ID types', item: 'pm2', before: null, after: 'PS' },
      { field: 'Price ID', item: 'pm2', before: null, after: 'PL000030' },
    ]);
    await assert.rejects(
      accounts.add(head, {
        username: 'boss',
        displayName: 'Boss',
        password: 'Password123!',
        role: 'admin',
      }),
      (e: Refusal) => e.status === 400 && e.message === 'You cannot create Admin accounts.',
    );
  } finally {
    await db.$disconnect();
  }
});

test('access changes name the Price IDs; an unchanged save writes nothing', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const head = (await repository.findById('u-3'))!;
    const since = await dbNow(db);
    await accounts.setAccess(head, 'u-5', { types: ['PI'], priceIds: ['PL000030'] });
    const users = await accounts.setAccess(head, 'u-5', { types: ['PI'], priceIds: ['PL000030'] });
    assert.deepEqual(users.find((u) => u.id === 'u-5')?.access, {
      types: ['PI'],
      priceIds: ['PL000030'],
    });
    const entries = await entriesSince(db, since);
    assert.deepEqual(
      entries.map((e) => e.action),
      ['account.access-changed'],
    );
    assert.deepEqual(entries[0].targets, ['productassistant', 'PL000013', 'PL000030']);
    assert.deepEqual(entries[0].changes, [
      { field: 'Price ID types', item: 'productassistant', before: null, after: 'PI' },
      { field: 'Price ID', item: 'productassistant', before: 'PL000013', after: null },
      { field: 'Price ID', item: 'productassistant', before: null, after: 'PL000030' },
    ]);
  } finally {
    await db.$disconnect();
  }
});

test('resigning keeps the account and its name but removes its grants', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const head = (await repository.findById('u-3'))!;
    const since = await dbNow(db);
    await accounts.resign(head, 'u-4');
    const row = await db.user.findUniqueOrThrow({ where: { id: 'u-4' } });
    assert.deepEqual(
      [row.active, !!row.resignedAt, row.displayName],
      [false, true, 'Demo Product Manager'],
    );
    assert.equal(await db.priceTypeGrant.count({ where: { userId: 'u-4' } }), 0);
    await assert.rejects(
      accounts.setActive(head, 'u-4', true),
      (e: Refusal) => e.status === 400 && /cannot be reactivated/.test(e.message ?? ''),
    );
    const [resigned] = await entriesSince(db, since);
    assert.equal(resigned.action, 'account.resigned');
    assert.deepEqual(resigned.changes, [
      { field: 'Status', item: 'productmanager', before: 'Active', after: 'Resigned' },
      { field: 'Price ID types', item: 'productmanager', before: 'PL', after: null },
    ]);
  } finally {
    await db.$disconnect();
  }
});

test('Transfer Product Head keeps one holder and clears the new holder’s grants', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const admin = (await repository.findById('u-1'))!;
    const since = await dbNow(db);
    const users = await accounts.transferProductHead(admin, 'u-4', 'product-assistant');
    assert.equal(users.find((u) => u.id === 'u-4')?.role, 'product-head');
    assert.equal(users.find((u) => u.id === 'u-3')?.role, 'product-assistant');
    assert.equal(await db.priceTypeGrant.count({ where: { userId: 'u-4' } }), 0);
    const [entry] = await entriesSince(db, since);
    assert.equal(entry.action, 'account.product-head-transferred');
    assert.deepEqual(entry.targets, ['productmanager', 'productteam']);
  } finally {
    await db.$disconnect();
  }
});

test('a password reset stores a new hash and the time, and logs no secret', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const head = (await repository.findById('u-3'))!;
    const since = await dbNow(db);
    await accounts.resetPassword(head, 'u-4', 'BrandNew123!');
    const row = await db.user.findUniqueOrThrow({ where: { id: 'u-4' } });
    assert.ok(bcrypt.compareSync('BrandNew123!', row.passwordHash));
    assert.ok(row.passwordChangedAt);
    const [entry] = await entriesSince(db, since);
    assert.equal(entry.action, 'account.password-reset');
    assert.deepEqual(entry.changes, [
      { field: 'Password', item: 'productmanager', before: null, after: 'Reset' },
    ]);
    const text = JSON.stringify(entry, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
    assert.ok(!text.includes('BrandNew123!') && !text.includes(row.passwordHash));
  } finally {
    await db.$disconnect();
  }
});

test('renaming is logged with the old and new name', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const admin = (await repository.findById('u-1'))!;
    const since = await dbNow(db);
    await accounts.rename(admin, 'u-3', 'Maria Santos');
    assert.equal((await repository.findById('u-3'))?.displayName, 'Maria Santos');
    const [entry] = await entriesSince(db, since);
    assert.equal(entry.action, 'account.renamed');
    assert.deepEqual(entry.changes, [
      { field: 'Name', item: 'productteam', before: 'Demo Product Head', after: 'Maria Santos' },
    ]);
  } finally {
    await db.$disconnect();
  }
});

test('an access save from a stale page is refused and keeps newer grants', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const head = (await repository.findById('u-3'))!;
    const opened = (await repository.findById('u-4'))!.access!;
    // Meanwhile the Product Manager gains a Price ID grant, as creating a book does.
    await db.priceBookGrant.create({ data: { userId: 'u-4', priceBookId: 'PL000030' } });
    await assert.rejects(
      accounts.setAccess(head, 'u-4', { types: [], priceIds: [] }, opened),
      (e: Refusal) => e.status === 409 && /changed after you opened it/.test(e.message ?? ''),
    );
    assert.equal(await db.priceBookGrant.count({ where: { userId: 'u-4' } }), 1);
    assert.equal(await db.priceTypeGrant.count({ where: { userId: 'u-4' } }), 1);
    const current = (await repository.findById('u-4'))!.access!;
    await accounts.setAccess(head, 'u-4', { types: [], priceIds: ['PL000030'] }, current);
    assert.deepEqual((await repository.findById('u-4'))!.access, {
      types: [],
      priceIds: ['PL000030'],
    });
  } finally {
    await db.$disconnect();
  }
});

test('a refused transfer by the Product Head names no account they cannot manage', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const head = (await repository.findById('u-3'))!;
    const since = await dbNow(db);
    await assert.rejects(
      accounts.transferAccountingHead(head, 'u-4', 'admin'),
      (e: Refusal) => e.status === 400,
    );
    const [entry] = await entriesSince(db, since);
    assert.equal(entry.result, 'refused');
    assert.deepEqual(entry.targets, ['productmanager', 'u-2']);
    assert.ok(!JSON.stringify(entry.summary).includes('accounting'));
  } finally {
    await db.$disconnect();
  }
});

test('renaming to the same name writes no entry', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const admin = (await repository.findById('u-1'))!;
    const since = await dbNow(db);
    await accounts.rename(admin, 'u-3', ' Demo Product Head ');
    assert.deepEqual(await entriesSince(db, since), []);
  } finally {
    await db.$disconnect();
  }
});

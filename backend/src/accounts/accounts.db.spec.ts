import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from '../../../shared/testing/harness';
import { freshDb } from '../../test/db-helpers';
import { AccountsRepository } from './accounts.repository';
import { AccountsService } from './accounts.service';
import { ActivityLogService } from '../activity/activity-log.service';
import { AuthService } from '../auth/auth.service';
import { SignInLimiter } from '../auth/sign-in-limiter';
import { TokenService } from '../auth/token.service';
import type { PrismaService } from '../database/prisma.service';
import { SEED_USERS } from '../../../shared/accounts/seed';

const service = (db: unknown) => {
  const prisma = db as PrismaService;
  const repository = new AccountsRepository(prisma);
  const activity = new ActivityLogService(prisma);
  return { accounts: new AccountsService(prisma, repository, activity), repository, activity };
};

const seedAccounts = () => SEED_USERS.map(({ password: _password, ...u }) => u);

test('transfer survives the one-holder index', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const admin = (await repository.findById('u-1'))!;
    await accounts.transferAccountingHead(admin, 'u-4', 'product-manager');
    const users = await accounts.list(admin);
    assert.equal(users.find((u) => u.id === 'u-4')?.role, 'accounting-head');
    assert.equal(users.find((u) => u.id === 'u-2')?.role, 'product-manager');
  } finally {
    await db.$disconnect();
  }
});

test('an added account signs in and only its hash is stored', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const admin = (await repository.findById('u-1'))!;
    await accounts.add(admin, {
      username: 'cashier',
      displayName: 'Cashier',
      password: 'Cashier123!',
      role: 'product-manager',
    });
    const auth = new AuthService(
      repository,
      new TokenService(),
      new ActivityLogService(db as unknown as PrismaService),
      new SignInLimiter(),
    );
    assert.equal((await auth.signIn('cashier', 'Cashier123!')).user.username, 'cashier');
    const row = await db.user.findFirstOrThrow({ where: { username: 'cashier' } });
    assert.notEqual(row.passwordHash, 'Cashier123!');
  } finally {
    await db.$disconnect();
  }
});

test('domain refusals come back verbatim and change nothing', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const admin = (await repository.findById('u-1'))!;
    await assert.rejects(
      accounts.setActive(admin, 'u-1', false),
      (e: { status?: number; message?: string }) =>
        e.status === 400 && e.message === 'You cannot deactivate your own account.',
    );
    await assert.rejects(
      accounts.changeRole(admin, 'u-2', 'product-manager'),
      (e: { status?: number; message?: string }) =>
        e.status === 400 &&
        e.message ===
          'Transfer the Accounting Head role to another account before changing this role.',
    );
    assert.deepEqual(await accounts.list(admin), seedAccounts());
  } finally {
    await db.$disconnect();
  }
});

test('simultaneous adds both persist with distinct ids', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const admin = (await repository.findById('u-1'))!;
    const draft = (username: string) => ({
      username,
      displayName: username,
      password: 'Password123!',
      role: 'product-manager' as const,
    });
    await Promise.all([accounts.add(admin, draft('first')), accounts.add(admin, draft('second'))]);
    const users = await accounts.list(admin);
    assert.equal(users.length, 7);
    assert.deepEqual(
      users.slice(5).map((u) => u.id),
      ['u-6', 'u-7'],
    );
  } finally {
    await db.$disconnect();
  }
});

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
import { NOT_A_USERNAME } from '../../../shared/accounts/user-accounts';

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

const authService = (db: unknown) => {
  const prisma = db as PrismaService;
  return new AuthService(
    new AccountsRepository(prisma),
    new TokenService(),
    new ActivityLogService(prisma),
    new SignInLimiter(),
  );
};

test('a changed username signs in, the old one does not, and the session survives', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const admin = (await repository.findById('u-1'))!;
    const users = await accounts.changeUsername(admin, 'u-2', 'karen');
    assert.equal(users.find((u) => u.id === 'u-2')?.username, 'karen');
    const auth = authService(db);
    assert.equal((await auth.signIn('karen', 'Accounting123!')).user.id, 'u-2');
    await assert.rejects(
      auth.signIn('accounting', 'Accounting123!'),
      (e: { status?: number; message?: string }) =>
        e.status === 401 && e.message === 'Invalid username or password.',
    );
    assert.equal((await repository.findForSession('u-2'))?.account.username, 'karen');
    const entry = await db.activityLog.findFirstOrThrow({
      where: { action: 'account.username-changed' },
      orderBy: { id: 'desc' },
    });
    assert.equal(entry.result, 'succeeded');
    assert.deepEqual(entry.targets, ['accounting', 'karen']);
    assert.equal(
      entry.summary,
      'Account accounting (Demo Accountant): username accounting → karen',
    );
    assert.deepEqual(entry.changes, [
      { field: 'Username', item: 'accounting', before: 'accounting', after: 'karen' },
    ]);
  } finally {
    await db.$disconnect();
  }
});

test('two accounts changed to the same username at once: one is refused', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const admin = (await repository.findById('u-1'))!;
    const results = await Promise.allSettled([
      accounts.changeUsername(admin, 'u-4', 'maria'),
      accounts.changeUsername(admin, 'u-5', 'maria'),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert.equal((refused.reason as Error).message, 'Username "maria" is already taken.');
    const named = await db.user.count({ where: { username: 'maria' } });
    assert.equal(named, 1);
  } finally {
    await db.$disconnect();
  }
});

test('a password typed as a username on Accounts is refused and stays out of the activity log', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const admin = (await repository.findById('u-1'))!;
    const typed = 'S3cret! phrase';
    const refused = (e: { status?: number }) => e.status === 400;
    const draft = { displayName: 'Maria', password: 'Maria12345!', role: 'admin' as const };
    await assert.rejects(accounts.add(admin, { ...draft, username: typed }), refused);
    await assert.rejects(accounts.changeUsername(admin, 'u-2', typed), refused);
    // A username that is only taken is still named.
    await assert.rejects(accounts.add(admin, { ...draft, username: 'accounting' }), refused);

    const entries = await db.activityLog.findMany({
      where: { result: 'refused' },
      orderBy: { id: 'desc' },
      take: 3,
    });
    assert.deepEqual(
      entries.reverse().map((e) => [e.targets, e.summary]),
      [
        [[NOT_A_USERNAME], `Account ${NOT_A_USERNAME} (Maria), Admin`],
        [
          ['accounting', NOT_A_USERNAME],
          `Account accounting (Demo Accountant): username accounting → ${NOT_A_USERNAME}`,
        ],
        [['accounting'], 'Account accounting (Maria), Admin'],
      ],
    );
    const everything = JSON.stringify(entries, (_, v) => (typeof v === 'bigint' ? `${v}` : v));
    assert.ok(!everything.includes(typed));
  } finally {
    await db.$disconnect();
  }
});

test('the Product Head changes their team’s usernames only', async () => {
  const db = await freshDb();
  try {
    const { accounts, repository } = service(db);
    const head = (await repository.findById('u-3'))!;
    const team = await accounts.changeUsername(head, 'u-4', 'maria');
    assert.equal(team.find((u) => u.id === 'u-4')?.username, 'maria');
    await assert.rejects(
      accounts.changeUsername(head, 'u-1', 'boss'),
      (e: { status?: number; message?: string }) =>
        e.status === 404 && e.message === 'Account not found.',
    );
    assert.equal((await repository.findById('u-1'))?.username, 'admin');
    const refused = await db.activityLog.findFirstOrThrow({
      where: { action: 'account.username-changed', result: 'refused' },
      orderBy: { id: 'desc' },
    });
    assert.equal(refused.reason, 'Account not found.');
  } finally {
    await db.$disconnect();
  }
});

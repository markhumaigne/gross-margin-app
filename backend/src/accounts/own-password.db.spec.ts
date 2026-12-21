import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from '../../../shared/testing/harness';
import { freshDb } from '../../test/db-helpers';
import { ActivityLogService } from '../activity/activity-log.service';
import { AuthService } from '../auth/auth.service';
import { SignInLimiter } from '../auth/sign-in-limiter';
import { TokenService } from '../auth/token.service';
import type { PrismaService } from '../database/prisma.service';
import { AccountsRepository } from './accounts.repository';
import { AccountsService } from './accounts.service';
import { OwnPasswordService } from './own-password.service';

process.env['AUTH_SECRET'] ||= 'test-secret-test-secret-test-secret-123';

const setup = (db: unknown) => {
  const prisma = db as PrismaService;
  const repository = new AccountsRepository(prisma);
  const activity = new ActivityLogService(prisma);
  const limiter = new SignInLimiter();
  const tokens = new TokenService();
  const accounts = new AccountsService(prisma, repository, activity);
  return {
    repository,
    accounts,
    tokens,
    limiter,
    own: new OwnPasswordService(accounts, repository, activity, limiter, tokens),
    auth: new AuthService(repository, tokens, activity, new SignInLimiter()),
  };
};

/** The newest activity id: the log is append-only, so rows from earlier tests remain. */
const lastId = async (db: Awaited<ReturnType<typeof freshDb>>): Promise<bigint> =>
  (await db.activityLog.aggregate({ _max: { id: true } }))._max.id ?? 0n;

const status = (code: number, message: string) => (e: { status?: number; message?: string }) =>
  e.status === code && e.message === message;

test('an Admin changes their own password and gets a token newer than the change', async () => {
  const db = await freshDb();
  try {
    const since = await lastId(db);
    const { repository, tokens, own, auth } = setup(db);
    const admin = (await repository.findById('u-1'))!;
    const before = tokens.verify(tokens.sign('u-1'))!;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const { token, accounts } = await own.change(admin, 'Admin123!', 'NewPass123!');
    assert.equal(accounts.find((u) => u.id === 'u-1')?.username, 'admin');
    const changedAt = (await repository.findForSession('u-1'))!.passwordChangedAt!.getTime();
    assert.ok(tokens.verify(token)!.issuedAt >= changedAt, 'the new token outlives the change');
    assert.ok(before.issuedAt < changedAt, 'a token from before the change is refused');
    await assert.rejects(
      auth.signIn('admin', 'Admin123!'),
      status(401, 'Invalid username or password.'),
    );
    assert.equal((await auth.signIn('admin', 'NewPass123!')).user.id, 'u-1');
    const entry = await db.activityLog.findFirstOrThrow({
      where: { action: 'account.password-changed', id: { gt: since } },
    });
    assert.equal(entry.result, 'succeeded');
    assert.deepEqual(entry.targets, ['admin']);
    assert.deepEqual(entry.changes, [
      { field: 'Password', item: 'admin', before: null, after: 'Changed' },
    ]);
    const rows = JSON.stringify(
      await db.activityLog.findMany({ where: { id: { gt: since } } }),
      (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value),
    );
    for (const secret of ['Admin123!', 'NewPass123!', '$2']) assert.ok(!rows.includes(secret));
  } finally {
    await db.$disconnect();
  }
});

test('a wrong current password is refused, logged and counted', async () => {
  const db = await freshDb();
  try {
    const since = await lastId(db);
    const { repository, limiter, own, auth } = setup(db);
    const admin = (await repository.findById('u-1'))!;
    await assert.rejects(
      own.change(admin, 'nope', 'NewPass123!'),
      status(400, 'The current password is not correct.'),
    );
    const refused = await db.activityLog.findFirstOrThrow({
      where: { action: 'account.password-changed', result: 'refused', id: { gt: since } },
    });
    assert.equal(refused.reason, 'The current password is not correct.');
    assert.equal((await auth.signIn('admin', 'Admin123!')).user.id, 'u-1');
    for (let i = 0; i < 4; i++)
      await assert.rejects(own.change(admin, 'nope', 'NewPass123!'), (e: { status?: number }) =>
        [400, 429].includes(e.status ?? 0),
      );
    assert.ok(limiter.retryAfter('admin') > 0);
    await assert.rejects(
      own.change(admin, 'Admin123!', 'NewPass123!'),
      (e: { status?: number }) => e.status === 429,
    );
  } finally {
    await db.$disconnect();
  }
});

test('changing the username does not reset the count of wrong current passwords', async () => {
  const db = await freshDb();
  try {
    const { repository, accounts, own } = setup(db);
    const admin = (await repository.findById('u-1'))!;
    for (let i = 0; i < 5; i++)
      await assert.rejects(own.change(admin, 'nope', 'NewPass123!'), (e: { status?: number }) =>
        [400, 429].includes(e.status ?? 0),
      );
    await accounts.changeUsername(admin, 'u-1', 'chief');
    const renamed = (await repository.findById('u-1'))!;
    assert.equal(renamed.username, 'chief');
    await assert.rejects(
      own.change(renamed, 'Admin123!', 'NewPass123!'),
      (e: { status?: number }) => e.status === 429,
    );
  } finally {
    await db.$disconnect();
  }
});

test('only an Admin may change their own password', async () => {
  const db = await freshDb();
  try {
    const since = await lastId(db);
    const { repository, own } = setup(db);
    const head = (await repository.findById('u-3'))!;
    await assert.rejects(
      own.change(head, 'Product123!', 'NewPass123!'),
      status(403, 'Only an Admin can change their own password here.'),
    );
    const refused = await db.activityLog.findFirstOrThrow({
      where: { action: 'account.password-changed', result: 'refused', id: { gt: since } },
    });
    assert.equal(refused.reason, 'Only an Admin can change their own password here.');
    const admin = (await repository.findById('u-1'))!;
    await assert.rejects(
      own.change(admin, 'Admin123!', 'short'),
      status(400, 'Password must be at least 8 characters.'),
    );
  } finally {
    await db.$disconnect();
  }
});

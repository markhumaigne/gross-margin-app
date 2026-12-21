import 'reflect-metadata';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { test } from '../../../shared/testing/harness';
import { freshDb } from '../../test/db-helpers';
import request from 'supertest';
import { AccountsRepository } from '../accounts/accounts.repository';
import { AccountsService } from '../accounts/accounts.service';
import { createApplication } from '../create-app';
import { ActivityLogService } from '../activity/activity-log.service';
import { AuthService } from './auth.service';
import { SignInLimiter } from './sign-in-limiter';
import { TokenService } from './token.service';
import type { PrismaService } from '../database/prisma.service';
import { SIGN_IN_MESSAGES } from '../../../shared/accounts/user-accounts';

test('sign-in matches the exact username, not a pattern', async () => {
  const db = await freshDb();
  try {
    for (const [id, username, password] of [
      ['x-1', 'a_b', 'Password-ab1'],
      ['x-2', 'axb', 'Password-axb2'],
    ])
      await db.user.create({
        data: {
          id,
          username,
          displayName: username,
          passwordHash: await bcrypt.hash(password, 4),
          role: 'product-manager',
        },
      });
    const auth = new AuthService(
      new AccountsRepository(db as unknown as PrismaService),
      new TokenService(),
      new ActivityLogService(db as unknown as PrismaService),
      new SignInLimiter(),
    );
    assert.equal((await auth.signIn('A_B', 'Password-ab1')).user.id, 'x-1');
    assert.equal((await auth.signIn(' AXB ', 'Password-axb2')).user.id, 'x-2');
    await assert.rejects(
      auth.signIn('a\\', 'whatever1'),
      (e: { status?: number; message?: string }) =>
        e.status === 401 && e.message === SIGN_IN_MESSAGES.invalid,
    );
    await assert.rejects(
      auth.signIn('%', 'whatever1'),
      (e: { status?: number }) => e.status === 401,
    );
  } finally {
    await db.$disconnect();
  }
});

test('a resigned account cannot sign in, and the attempt is logged', async () => {
  const db = await freshDb();
  try {
    await db.priceTypeGrant.deleteMany({ where: { userId: 'u-4' } });
    await db.user.update({
      where: { id: 'u-4' },
      data: { active: false, resignedAt: new Date() },
    });
    const activity = new ActivityLogService(db as unknown as PrismaService);
    const auth = new AuthService(
      new AccountsRepository(db as unknown as PrismaService),
      new TokenService(),
      activity,
      new SignInLimiter(),
    );
    const [{ now }] = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    await assert.rejects(
      auth.signIn('productmanager', 'ProductManager123!'),
      (e: { status?: number; message?: string }) =>
        e.status === 403 && e.message === SIGN_IN_MESSAGES.resigned,
    );
    const [entry] = await db.activityLog.findMany({ where: { occurredAt: { gte: now } } });
    assert.deepEqual(
      [entry.action, entry.actorId, entry.reason],
      ['auth.sign-in-failed', 'u-4', SIGN_IN_MESSAGES.resigned],
    );
  } finally {
    await db.$disconnect();
  }
});

test('a password reset ends existing sessions', async () => {
  const db = await freshDb();
  const app = await createApplication(true);
  await app.init();
  try {
    const server = app.getHttpServer();
    const signIn = async (password: string) =>
      (
        await request(server)
          .post('/api/auth/login')
          .send({ username: 'productmanager', password })
          .expect(200)
      ).body.token as string;
    const before = await signIn('ProductManager123!');
    await request(server).get('/api/auth/me').set('Authorization', `Bearer ${before}`).expect(200);
    const head = (await app.get(AccountsRepository).findById('u-3'))!;
    await app.get(AccountsService).resetPassword(head, 'u-4', 'BrandNew123!');
    await request(server).get('/api/auth/me').set('Authorization', `Bearer ${before}`).expect(401);
    const after = await signIn('BrandNew123!');
    await request(server).get('/api/auth/me').set('Authorization', `Bearer ${after}`).expect(200);
  } finally {
    await app.close();
    await db.$disconnect();
  }
});

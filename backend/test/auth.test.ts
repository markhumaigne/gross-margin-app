import 'reflect-metadata';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { test } from '../../shared/testing/harness';
import { authorize, captureActivity } from './helpers';
import { createApplication } from '../src/create-app';
import { AccountsRepository, escapeLike } from '../src/accounts/accounts.repository';
import { TokenService } from '../src/auth/token.service';
import { ActivityLogService } from '../src/activity/activity-log.service';
import { SIGN_IN_MESSAGES, UserAccount } from '../../shared/domain/user-accounts';

const admin: UserAccount = {
  id: 'u-1',
  username: 'admin',
  displayName: 'Demo Admin',
  role: 'admin',
  active: true,
  resignedAt: null,
  access: null,
};
const productHead: UserAccount = {
  id: 'u-3',
  username: 'productteam',
  displayName: 'Demo Product Head',
  role: 'product-head',
  active: true,
  resignedAt: null,
  access: null,
};

async function withApp(run: (app: Awaited<ReturnType<typeof createApplication>>) => Promise<void>) {
  process.env['AUTH_SECRET'] ||= 'test-secret-test-secret-test-secret-123';
  const app = await createApplication(true);
  await app.init();
  captureActivity(app);
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

/** Sign-in lookup patched to one account whose password is `Admin123!` (cheap hash for speed). */
function knowAccount(
  app: { get: (t: typeof AccountsRepository) => AccountsRepository },
  account: UserAccount,
) {
  const passwordHash = bcrypt.hashSync('Admin123!', 4);
  app.get(AccountsRepository).findForSignIn = async (username) =>
    username.trim().toLowerCase() === account.username ? { account, passwordHash } : null;
}

test('API routes need a signed-in user', () =>
  withApp(async (app) => {
    const response = await request(app.getHttpServer()).get('/api/config/defaults').expect(401);
    assert.equal(response.body.message, 'Sign in again to continue.');
  }));

test('health is public', () =>
  withApp(async (app) => {
    const response = await request(app.getHttpServer()).get('/api/health').expect(200);
    assert.deepEqual(response.body, { status: 'ok' });
  }));

test('the Product Head cannot use the calculator API, and the refusal is logged', () =>
  withApp(async (app) => {
    const header = authorize(app, productHead);
    const logged = captureActivity(app);
    const response = await request(app.getHttpServer())
      .get('/api/config/defaults?x=1')
      .set('Authorization', header)
      .expect(403);
    assert.equal(
      response.body.message,
      'You do not have permission to use the bank rate calculator.',
    );
    assert.equal(logged.length, 1);
    assert.equal(logged[0].action, 'auth.access-denied');
    assert.equal(logged[0].result, 'refused');
    assert.equal(logged[0].reason, response.body.message);
    assert.deepEqual(logged[0].actor, {
      id: 'u-3',
      username: 'productteam',
      name: 'Demo Product Head',
      role: 'product-head',
    });
    assert.deepEqual(logged[0].targets, ['GET /api/config/defaults']);
  }));

test('a refused request names the Price ID it was aimed at', () =>
  withApp(async (app) => {
    const header = authorize(app, { ...admin, id: 'u-2', role: 'accounting-head' });
    const logged = captureActivity(app);
    await request(app.getHttpServer())
      .patch('/api/price-books/ps000015/active')
      .set('Authorization', header)
      .send({ active: false })
      .expect(403);
    assert.deepEqual(logged[0].targets, ['PATCH /api/price-books/ps000015/active', 'PS000015']);
  }));

test('requests without a valid token are refused without a log entry', () =>
  withApp(async (app) => {
    const logged = captureActivity(app);
    await request(app.getHttpServer()).get('/api/activity').expect(401);
    await request(app.getHttpServer())
      .get('/api/activity')
      .set('Authorization', 'Bearer forged')
      .expect(401);
    assert.equal(logged.length, 0);
  }));

test('the API has no route that writes, edits or deletes log entries', () =>
  withApp(async (app) => {
    const header = authorize(app, admin);
    const server = app.getHttpServer();
    await request(server).post('/api/activity').set('Authorization', header).send({}).expect(404);
    await request(server).put('/api/activity/1').set('Authorization', header).send({}).expect(404);
    await request(server)
      .patch('/api/activity/1')
      .set('Authorization', header)
      .send({})
      .expect(404);
    await request(server).delete('/api/activity/1').set('Authorization', header).expect(404);
  }));

test('activity filters are checked before any query runs', () =>
  withApp(async (app) => {
    const header = authorize(app, admin);
    const server = app.getHttpServer();
    const bad = async (query: string, message: string) => {
      const response = await request(server)
        .get('/api/activity' + query)
        .set('Authorization', header)
        .expect(400);
      assert.equal(response.body.message, message);
    };
    await bad('?role=boss', 'Unknown role.');
    await bad('?action=deleted-log', 'Unknown action.');
    await bad('?from=2026-13-01', 'Dates must be written as YYYY-MM-DD.');
    await bad(
      '?from=2026-12-02&to=2026-12-01',
      'The start date must be on or before the end date.',
    );
    await bad('?page=0', 'The page number is not valid.');
  }));

test("an inactive account's token is refused", () =>
  withApp(async (app) => {
    const header = authorize(app);
    app.get(AccountsRepository).findForSession = async () => ({
      account: { ...admin, active: false },
      passwordChangedAt: null,
    });
    await request(app.getHttpServer())
      .get('/api/config/defaults')
      .set('Authorization', header)
      .expect(401);
  }));

test('a token signed with another secret is refused', () =>
  withApp(async (app) => {
    authorize(app);
    const forged = jwt.sign({}, 'another-secret-another-secret-123456', {
      algorithm: 'HS256',
      subject: 'u-2',
      expiresIn: '12h',
    });
    await request(app.getHttpServer())
      .get('/api/config/defaults')
      .set('Authorization', 'Bearer ' + forged)
      .expect(401);
  }));

test('sign-in accepts any case and surrounding spaces in the username', () =>
  withApp(async (app) => {
    knowAccount(app, admin);
    const response = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ username: ' ADMIN ', password: 'Admin123!' })
      .expect(200);
    assert.equal(app.get(TokenService).verify(response.body.token)?.userId, 'u-1');
    assert.deepEqual(response.body.user, admin);
    const text = JSON.stringify(response.body).toLowerCase();
    assert.ok(!text.includes('password'));
    assert.ok(!text.includes('passwordhash'));
  }));

test('sign-in messages match the old mock login', () =>
  withApp(async (app) => {
    knowAccount(app, admin);
    const logged = captureActivity(app);
    const login = (username: string, password: string) =>
      request(app.getHttpServer()).post('/api/auth/login').send({ username, password });
    assert.equal((await login('', '').expect(400)).body.message, SIGN_IN_MESSAGES.missing);
    assert.equal(
      (await login('admin', 'wrong').expect(401)).body.message,
      SIGN_IN_MESSAGES.invalid,
    );
    assert.equal(
      (await login('nobody', 'Admin123!').expect(401)).body.message,
      SIGN_IN_MESSAGES.invalid,
    );
    knowAccount(app, { ...admin, active: false });
    assert.equal(
      (await login('admin', 'Admin123!').expect(403)).body.message,
      SIGN_IN_MESSAGES.inactive,
    );
    assert.equal(
      (await login('admin', 'wrong').expect(401)).body.message,
      SIGN_IN_MESSAGES.invalid,
    );
    // Each failed attempt that names a username is logged as refused, with the username tried;
    // a username that matches an account is logged against that account.
    assert.deepEqual(
      logged.map((e) => [e.action, e.result, e.actor.username, e.actor.id, e.reason]),
      [
        ['auth.sign-in-failed', 'refused', 'admin', 'u-1', SIGN_IN_MESSAGES.invalid],
        ['auth.sign-in-failed', 'refused', 'nobody', null, SIGN_IN_MESSAGES.invalid],
        ['auth.sign-in-failed', 'refused', 'admin', 'u-1', SIGN_IN_MESSAGES.inactive],
        ['auth.sign-in-failed', 'refused', 'admin', 'u-1', SIGN_IN_MESSAGES.invalid],
      ],
    );
  }));

test('sign-in and sign-out are logged with the account as it is now', () =>
  withApp(async (app) => {
    knowAccount(app, admin);
    const logged = captureActivity(app);
    const response = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ username: 'Admin', password: 'Admin123!' })
      .expect(200);
    app.get(AccountsRepository).findForSession = async () => ({
      account: admin,
      passwordChangedAt: null,
    });
    await request(app.getHttpServer())
      .post('/api/auth/logout')
      .set('Authorization', 'Bearer ' + response.body.token)
      .expect(204);
    const who = { id: 'u-1', username: 'admin', name: 'Demo Admin', role: 'admin' };
    assert.deepEqual(
      logged.map((e) => [e.action, e.result ?? 'succeeded', e.actor]),
      [
        ['auth.signed-in', 'succeeded', who],
        ['auth.signed-out', 'succeeded', who],
      ],
    );
  }));

test('no token is handed out when the sign-in cannot be logged', () =>
  withApp(async (app) => {
    knowAccount(app, admin);
    app.get(ActivityLogService).record = async () => {
      throw new Error('database unavailable');
    };
    const response = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'Admin123!' })
      .expect(500);
    assert.equal(response.body.token, undefined);
  }));

test('escapeLike makes pattern characters literal and leaves plain names alone', () => {
  assert.equal(escapeLike('a_b%c\\'), 'a\\_b\\%c\\\\');
  assert.equal(escapeLike('pricing.lead-1'), 'pricing.lead-1');
});

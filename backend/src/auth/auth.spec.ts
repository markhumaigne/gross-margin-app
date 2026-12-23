import 'reflect-metadata';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { test } from '../../../shared/testing/harness';
import { authorize, captureActivity } from '../../test/helpers';
import { createApplication } from '../create-app';
import { AccountsRepository } from '../accounts/accounts.repository';
import { NOT_A_USERNAME } from './auth.service';
import { TokenService } from './token.service';
import { SignInLimiter } from './sign-in-limiter';
import { ActivityLogService } from '../activity/activity-log.service';
import { SIGN_IN_MESSAGES, UserAccount } from '../../../shared/accounts/user-accounts';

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

/** Sign-in lookup patched to these accounts, each with the password `Admin123!` (cheap hash for speed). */
function knowAccount(
  app: { get: (t: typeof AccountsRepository) => AccountsRepository },
  ...accounts: UserAccount[]
) {
  const passwordHash = bcrypt.hashSync('Admin123!', 4);
  app.get(AccountsRepository).findForSignIn = async (username) => {
    const account = accounts.find((a) => a.username === username.trim().toLowerCase());
    return account ? { account, passwordHash } : null;
  };
}

/** The sign-in limiter's clock, starting at 0; move it with `clock.at += ms`. */
function fakeClock(app: { get: (t: typeof SignInLimiter) => SignInLimiter }) {
  const clock = { at: 0 };
  app.get(SignInLimiter).now = () => clock.at;
  return clock;
}

const login = (
  app: Awaited<ReturnType<typeof createApplication>>,
  username: string,
  password: string,
) => request(app.getHttpServer()).post('/api/auth/login').send({ username, password });

const LIMITED_15 = 'Too many unsuccessful sign-ins. Try again in 15 minutes.';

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
    await request(app.getHttpServer()).post('/api/activity/search').expect(401);
    await request(app.getHttpServer())
      .post('/api/activity/search')
      .set('Authorization', 'Bearer forged')
      .expect(401);
    assert.equal(logged.length, 0);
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

test('the 5th failed sign-in starts a cooldown and says when to try again', () =>
  withApp(async (app) => {
    knowAccount(app, admin);
    fakeClock(app);
    for (let i = 0; i < 4; i++) {
      const response = await login(app, 'admin', 'wrong').expect(401);
      assert.equal(response.body.message, SIGN_IN_MESSAGES.invalid);
      assert.equal(response.headers['retry-after'], undefined);
    }
    const fifth = await login(app, 'admin', 'wrong').expect(429);
    assert.equal(fifth.body.message, LIMITED_15);
    assert.equal(fifth.headers['retry-after'], '900');
  }));

test('the right password is refused during the cooldown and works once it ends', () =>
  withApp(async (app) => {
    knowAccount(app, admin);
    const clock = fakeClock(app);
    for (let i = 0; i < 5; i++) await login(app, 'admin', 'wrong');
    clock.at += 60_000;
    const refused = await login(app, 'admin', 'Admin123!').expect(429);
    assert.equal(refused.body.message, 'Too many unsuccessful sign-ins. Try again in 14 minutes.');
    assert.equal(refused.headers['retry-after'], '840');
    assert.equal(refused.body.token, undefined);
    clock.at += 839_001;
    const lastSecond = await login(app, 'admin', 'Admin123!').expect(429);
    assert.equal(lastSecond.body.message, 'Too many unsuccessful sign-ins. Try again in 1 minute.');
    assert.equal(lastSecond.headers['retry-after'], '1');
    clock.at += 999;
    const response = await login(app, 'admin', 'Admin123!').expect(200);
    assert.equal(app.get(TokenService).verify(response.body.token)?.userId, 'u-1');
  }));

test('a successful sign-in clears the failed sign-in count', () =>
  withApp(async (app) => {
    knowAccount(app, admin);
    fakeClock(app);
    for (let i = 0; i < 4; i++) await login(app, 'admin', 'wrong').expect(401);
    await login(app, 'admin', 'Admin123!').expect(200);
    for (let i = 0; i < 4; i++) await login(app, 'admin', 'wrong').expect(401);
  }));

test('known and unknown usernames get the same sign-in refusals', () =>
  withApp(async (app) => {
    knowAccount(app, admin);
    fakeClock(app);
    const logged = captureActivity(app);
    const answers = async (username: string) => {
      const seen: unknown[] = [];
      for (let i = 0; i < 6; i++) {
        const response = await login(app, username, 'wrong');
        seen.push([response.status, response.body, response.headers['retry-after'] ?? null]);
      }
      return seen;
    };
    const known = await answers('admin');
    assert.deepEqual(await answers('nobody'), known);
    assert.deepEqual(
      known.map((answer) => (answer as unknown[])[0]),
      [401, 401, 401, 401, 429, 429],
    );
    // Each attempt is still logged, against the account when the username matches one.
    assert.deepEqual(
      logged.map((e) => [e.actor.username, e.actor.id]),
      [...Array(6).fill(['admin', 'u-1']), ...Array(6).fill(['nobody', null])],
    );
  }));

test('capitals and spaces in the username share one sign-in cooldown', () =>
  withApp(async (app) => {
    knowAccount(app, admin, productHead);
    fakeClock(app);
    for (const typed of ['admin', 'Admin', ' ADMIN ', 'admin ', 'ADMIN'])
      await login(app, typed, 'x');
    assert.equal((await login(app, '  aDmIn', 'Admin123!').expect(429)).body.message, LIMITED_15);
    // Another account on the same connection signs in as usual.
    await login(app, 'productteam', 'Admin123!').expect(200);
  }));

test('a missing password does not count toward the sign-in cooldown', () =>
  withApp(async (app) => {
    knowAccount(app, admin);
    fakeClock(app);
    for (let i = 0; i < 5; i++) await login(app, 'admin', '').expect(400);
    await login(app, 'admin', 'wrong').expect(401);
  }));

test('an inactive account with the right password is not counted toward the cooldown', () =>
  withApp(async (app) => {
    knowAccount(app, { ...admin, active: false });
    fakeClock(app);
    for (let i = 0; i < 6; i++) {
      const response = await login(app, 'admin', 'Admin123!').expect(403);
      assert.equal(response.body.message, SIGN_IN_MESSAGES.inactive);
    }
  }));

test('a sign-in whose account lookup fails does not count toward the cooldown', () =>
  withApp(async (app) => {
    fakeClock(app);
    app.get(AccountsRepository).findForSignIn = async () => {
      throw new Error('database unavailable');
    };
    for (let i = 0; i < 5; i++) await login(app, 'admin', 'Admin123!').expect(500);
    knowAccount(app, admin);
    await login(app, 'admin', 'Admin123!').expect(200);
  }));

test('an oversized sign-in request is refused before it is counted', () =>
  withApp(async (app) => {
    knowAccount(app, admin);
    fakeClock(app);
    await login(app, 'a'.repeat(20_000), 'wrong').expect(413);
    await login(app, 'admin', 'x'.repeat(20_000)).expect(413);
    assert.equal(app.get(SignInLimiter).size, 0);
    // An ordinary sign-in still fits.
    await login(app, 'admin', 'Admin123!').expect(200);
  }));

test('a tried username is logged only when it could be one, so not a password typed there', () =>
  withApp(async (app) => {
    knowAccount(app, admin);
    fakeClock(app);
    const logged = captureActivity(app);
    for (const typed of ['ghost', 'S3cret! phrase', 'x'.repeat(33)])
      await login(app, typed, 'wrong').expect(401);
    await login(app, 'S3cret! phrase', '').expect(400);
    assert.deepEqual(
      logged.map((e) => [e.actor.username, e.targets, e.summary]),
      ['ghost', NOT_A_USERNAME, NOT_A_USERNAME, NOT_A_USERNAME].map((name) => [
        name,
        [name],
        `Sign-in attempt as ${name}`,
      ]),
    );
  }));

test('refused sign-ins are logged without passwords or tokens', () =>
  withApp(async (app) => {
    knowAccount(app, admin);
    const clock = fakeClock(app);
    const logged = captureActivity(app);
    for (let i = 0; i < 5; i++) await login(app, 'admin', 'Guess-Pw-1');
    await login(app, 'Admin', 'Admin123!').expect(429);
    clock.at += 900_000;
    const response = await login(app, 'admin', 'Admin123!').expect(200);
    const refused = ['auth.sign-in-failed', 'refused', 'u-1'];
    assert.deepEqual(
      logged.map((e) => [e.action, e.result ?? 'succeeded', e.actor.id, e.reason ?? null]),
      [
        ...Array(4).fill([...refused, SIGN_IN_MESSAGES.invalid]),
        [...refused, LIMITED_15],
        [...refused, LIMITED_15],
        ['auth.signed-in', 'succeeded', 'u-1', null],
      ],
    );
    const text = JSON.stringify(logged);
    for (const secret of ['Guess-Pw-1', 'Admin123!', response.body.token])
      assert.ok(!text.includes(secret), 'the activity log holds ' + secret);
  }));

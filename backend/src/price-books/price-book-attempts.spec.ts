import 'reflect-metadata';
import assert from 'node:assert/strict';
import request from 'supertest';
import { test } from '../../../shared/testing/harness';
import { authorize, captureActivity, storeBooks } from '../../test/helpers';
import { createApplication } from '../create-app';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import { PricingRepository } from './pricing.repository';

type App = Awaited<ReturnType<typeof createApplication>>;

const manager: UserAccount = {
  id: 'u-4',
  username: 'productmanager',
  displayName: 'Demo Product Manager',
  role: 'product-manager',
  active: true,
  resignedAt: null,
  access: { types: [], priceIds: ['PL000013', 'PL000014'] },
};
const as = (role: UserAccount['role']): UserAccount => ({ ...manager, role, access: null });

const OUTSIDE = 'The price book exists, but it is outside their access.';
const MISSING = 'No price book has this Price ID.';
const NOT_FOUND = { message: 'Price book not found.', error: 'Not Found', statusCode: 404 };

/** The app with PL000013 (theirs), PL000014 (theirs, but archived) and PL000030 (not theirs). */
async function withApp(run: (app: App) => Promise<void>, proxies?: string) {
  process.env['AUTH_SECRET'] ||= 'test-secret-test-secret-test-secret-123';
  const before = process.env['TRUSTED_PROXIES'];
  if (proxies === undefined) delete process.env['TRUSTED_PROXIES'];
  else process.env['TRUSTED_PROXIES'] = proxies;
  const app = await createApplication(true);
  await app.init();
  storeBooks(app, { PL000013: {}, PL000014: { archived: true }, PL000030: {} });
  try {
    await run(app);
  } finally {
    await app.close();
    if (before === undefined) delete process.env['TRUSTED_PROXIES'];
    else process.env['TRUSTED_PROXIES'] = before;
  }
}

/** Every route aimed at one Price ID: what it is logged as, and the permission staff lack for it. */
const ROUTES = [
  ['get', '', 'Open', null],
  ['put', '', 'Edit', null],
  ['post', '/duplicate', 'Duplicate', null],
  ['patch', '/active', 'Activate or deactivate', null],
  ['patch', '/lock', 'Lock or unlock', 'price-book-lock'],
  ['patch', '/archive', 'Archive or restore', 'price-book-archive'],
  ['delete', '', 'Delete', 'price-book-archive'],
] as const;

test('every route aimed at one Price ID logs an attempt outside someone’s access', () =>
  withApp(async (app) => {
    for (const role of ['product-manager', 'product-assistant'] as const) {
      const header = authorize(app, { ...manager, role });
      for (const [method, path, tried, needed] of ROUTES) {
        for (const [id, reason] of [
          ['PL000030', OUTSIDE],
          ['PL999999', MISSING],
        ]) {
          const recorded = captureActivity(app);
          const url = `/api/price-books/${id}${path}`;
          // No body at all, as someone trying from the browser's console might send it.
          const response = await request(app.getHttpServer())
            [method](url)
            .set('Authorization', header);
          const route = `${method.toUpperCase()} ${url}`;
          assert.equal(response.status, needed ? 403 : 404, route);
          if (!needed) assert.deepEqual(response.body, NOT_FOUND, route);
          assert.deepEqual(
            recorded,
            [
              {
                actor: {
                  id: 'u-4',
                  username: 'productmanager',
                  name: 'Demo Product Manager',
                  role,
                },
                action: 'price-book.not-found',
                targets: [id],
                summary: `${tried} price book ${id}`,
                result: 'refused',
                reason: 'Price book not found.',
                hiddenReason: reason,
                details: needed ? { route, needed } : { route },
                ipAddress: '127.0.0.1',
              },
            ],
            route,
          );
        }
      }
    }
  }));

test('the answer never says whether a Price ID outside someone’s access exists', () =>
  withApp(async (app) => {
    const header = authorize(app, manager);
    const server = app.getHttpServer();
    for (const [method, path] of ROUTES) {
      const answers = [];
      for (const id of ['PL000030', 'PL999999', 'PL000014']) {
        const { status, body } = await request(server)
          [method](`/api/price-books/${id}${path}`)
          .set('Authorization', header)
          .send(method === 'get' ? undefined : { active: 'not valid' });
        answers.push({ status, body });
      }
      assert.deepEqual(answers[0], answers[1], `${method} ${path}`);
      assert.deepEqual(answers[0], answers[2], `${method} ${path}`);
    }
  }));

test('an attempt at an archived price book, or with a mistyped Price ID, says so in the log', () =>
  withApp(async (app) => {
    const header = authorize(app, manager);
    const recorded = captureActivity(app);
    const open = (id: string) =>
      request(app.getHttpServer())
        .get('/api/price-books/' + id)
        .set('Authorization', header)
        .expect(404);
    await open('PL000014');
    await open('pl000030');
    await open('PL00030');
    assert.deepEqual(
      recorded.map((e) => [e.targets, e.hiddenReason]),
      [
        [
          ['PL000014'],
          'The price book is archived, so only the Product Head and Admins can open it.',
        ],
        [['PL000030'], OUTSIDE],
        [['PL00030'], MISSING],
      ],
    );
  }));

test('opening a price book within one’s access adds no entry, and nobody else’s 404 is an attempt', () =>
  withApp(async (app) => {
    const open = async (user: UserAccount, id: string, status: number) => {
      const header = authorize(app, user);
      const recorded = captureActivity(app);
      const response = await request(app.getHttpServer())
        .get('/api/price-books/' + id)
        .set('Authorization', header)
        .expect(status);
      assert.deepEqual(recorded, []);
      return response.body as { id?: string };
    };
    assert.equal((await open(manager, 'PL000013', 200)).id, 'PL000013');
    for (const role of ['admin', 'product-head'] as const) {
      assert.equal((await open(as(role), 'PL000030', 200)).id, 'PL000030');
      assert.equal((await open(as(role), 'PL000014', 200)).id, 'PL000014');
      assert.deepEqual(await open(as(role), 'PL999999', 404), NOT_FOUND);
    }
  }));

test('opening one price book reads only that one from the database', () =>
  withApp(async (app) => {
    let loadedAll = 0;
    app.get(PricingRepository).load = async () => {
      loadedAll++;
      return { books: [] };
    };
    for (const user of [manager, as('product-head')]) {
      const response = await request(app.getHttpServer())
        .get('/api/price-books/pl000013')
        .set('Authorization', authorize(app, user));
      assert.deepEqual([response.status, response.body.id], [200, 'PL000013'], user.role);
    }
    assert.equal(loadedAll, 0);
  }));

test('a price book request refused for lack of permission is logged with the IP address', () =>
  withApp(async (app) => {
    const refused = async (user: UserAccount, method: 'post' | 'patch' | 'get', url: string) => {
      const header = authorize(app, user);
      const recorded = captureActivity(app);
      await request(app.getHttpServer())[method](url).set('Authorization', header).expect(403);
      return recorded.map((e) => [e.action, e.ipAddress ?? null]);
    };
    const denied = [['auth.access-denied', '127.0.0.1']];
    assert.deepEqual(await refused(manager, 'patch', '/api/price-books/PL000013/lock'), denied);
    assert.deepEqual(await refused(manager, 'post', '/api/price-books/import'), denied);
    const accounting = as('accounting-head');
    assert.deepEqual(await refused(accounting, 'get', '/api/price-books/PL000013'), denied);
    // Only price book requests: anything else keeps no address.
    assert.deepEqual(await refused(manager, 'get', '/api/config/defaults'), [
      ['auth.access-denied', null],
    ]);
  }));

/** The address logged for an attempt sent with this X-Forwarded-For. */
async function loggedAddress(app: App, forwardedFor?: string) {
  const header = authorize(app, manager);
  const recorded = captureActivity(app);
  const attempt = request(app.getHttpServer())
    .get('/api/price-books/PL000030')
    .set('Authorization', header);
  if (forwardedFor !== undefined) attempt.set('X-Forwarded-For', forwardedFor);
  await attempt.expect(404);
  return recorded[0].ipAddress;
}

test('without a proxy, an X-Forwarded-For from the browser is ignored', () =>
  withApp(async (app) => {
    assert.equal(await loggedAddress(app), '127.0.0.1');
    assert.equal(await loggedAddress(app, '203.0.113.9'), '127.0.0.1');
  }));

test('behind nginx, the address is the one nginx added last, whatever the browser sent', () =>
  withApp(async (app) => {
    assert.equal(await loggedAddress(app, '198.51.100.7'), '198.51.100.7');
    assert.equal(await loggedAddress(app, '203.0.113.9, 198.51.100.7'), '198.51.100.7');
    assert.equal(await loggedAddress(app, '1.1.1.1, 10.0.0.1, 2001:db8::7'), '2001:db8::7');
    assert.equal(await loggedAddress(app, '203.0.113.9, not-an-address'), null);
  }, '1'));

import 'reflect-metadata';
import assert from 'node:assert/strict';
import request from 'supertest';
import { test } from '../../../shared/testing/harness';
import { authorize, captureActivity, storeBooks } from '../../test/helpers';
import { createApplication } from '../create-app';
import type { UserAccount } from '../../../shared/accounts/user-accounts';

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
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

test('Accounting cannot change price books', () =>
  withApp(async (app) => {
    const response = await request(app.getHttpServer())
      .post('/api/price-books')
      .set('Authorization', authorize(app))
      .send({})
      .expect(403);
    assert.equal(response.body.message, 'You do not have permission to manage price books.');
  }));

test('an import with a malformed Price ID is rejected before saving', () =>
  withApp(async (app) => {
    await request(app.getHttpServer())
      .post('/api/price-books/import')
      .set('Authorization', authorize(app, productHead))
      .send({
        fileName: 'book.xlsx',
        book: {
          priceId: 'XX000001',
          name: 'Bad',
          active: true,
          memo: '',
          period: null,
          products: [],
          skippedRows: 0,
        },
      })
      .expect(400);
  }));

test('Product Managers and Product Assistants cannot import price books', () =>
  withApp(async (app) => {
    for (const role of ['product-manager', 'product-assistant'] as const) {
      const response = await request(app.getHttpServer())
        .post('/api/price-books/import')
        .set('Authorization', authorize(app, { ...productHead, id: 'u-4', role }))
        .send({})
        .expect(403);
      assert.equal(
        response.body.message,
        'Only the Product Head or an Admin can import price books.',
      );
    }
  }));

test('Product Managers and Product Assistants are refused lock and unlock, and it is logged', () =>
  withApp(async (app) => {
    storeBooks(app, { PS000015: {} });
    for (const role of ['product-manager', 'product-assistant'] as const) {
      for (const locked of [true, false]) {
        const header = authorize(app, {
          ...productHead,
          id: 'u-4',
          role,
          access: { types: ['PS', 'PI', 'PL'], priceIds: [] },
        });
        const recorded = captureActivity(app);
        const response = await request(app.getHttpServer())
          .patch('/api/price-books/PS000015/lock')
          .set('Authorization', header)
          .send({ locked })
          .expect(403);
        assert.equal(
          response.body.message,
          'Only the Product Head or an Admin can lock or unlock price books.',
        );
        assert.deepEqual(
          recorded.map((e) => [e.action, e.result, e.targets]),
          [['auth.access-denied', 'refused', ['PATCH /api/price-books/PS000015/lock', 'PS000015']]],
        );
      }
    }
  }));

test('a lock request must say locked true or false', () =>
  withApp(async (app) => {
    for (const body of [{}, { locked: 'yes' }, { locked: true, extra: 1 }])
      await request(app.getHttpServer())
        .patch('/api/price-books/PS000015/lock')
        .set('Authorization', authorize(app, productHead))
        .send(body)
        .expect(400);
  }));

test('Product Managers and Product Assistants are refused archive, restore and delete, and it is logged', () =>
  withApp(async (app) => {
    storeBooks(app, { PS000015: {} });
    const message = 'Only the Product Head or an Admin can archive, restore or delete price books.';
    for (const role of ['product-manager', 'product-assistant'] as const) {
      const header = authorize(app, {
        ...productHead,
        id: 'u-4',
        role,
        access: { types: ['PS', 'PI', 'PL'], priceIds: [] },
      });
      for (const archived of [true, false]) {
        const recorded = captureActivity(app);
        const response = await request(app.getHttpServer())
          .patch('/api/price-books/PS000015/archive')
          .set('Authorization', header)
          .send({ archived })
          .expect(403);
        assert.equal(response.body.message, message);
        assert.deepEqual(
          recorded.map((e) => [e.action, e.result, e.targets]),
          [
            [
              'auth.access-denied',
              'refused',
              ['PATCH /api/price-books/PS000015/archive', 'PS000015'],
            ],
          ],
        );
      }
      const recorded = captureActivity(app);
      const response = await request(app.getHttpServer())
        .delete('/api/price-books/PS000015')
        .set('Authorization', header)
        .expect(403);
      assert.equal(response.body.message, message);
      assert.deepEqual(
        recorded.map((e) => [e.action, e.result, e.targets]),
        [['auth.access-denied', 'refused', ['DELETE /api/price-books/PS000015', 'PS000015']]],
      );
    }
  }));

test('an archive request must say archived true or false', () =>
  withApp(async (app) => {
    for (const body of [{}, { archived: 'yes' }, { archived: true, extra: 1 }])
      await request(app.getHttpServer())
        .patch('/api/price-books/PS000015/archive')
        .set('Authorization', authorize(app, productHead))
        .send(body)
        .expect(400);
  }));

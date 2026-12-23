import 'reflect-metadata';
import assert from 'node:assert/strict';
import request from 'supertest';
import { test } from '../../../shared/testing/harness';
import { authorize, captureActivity } from '../../test/helpers';
import { createApplication } from '../create-app';
import { ActivityLogService } from './activity-log.service';
import type { UserAccount } from '../../../shared/accounts/user-accounts';

const admin: UserAccount = {
  id: 'u-1',
  username: 'admin',
  displayName: 'Demo Admin',
  role: 'admin',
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
    const bad = async (filter: Record<string, unknown>, message: string) => {
      const response = await request(server)
        .post('/api/activity/search')
        .set('Authorization', header)
        .send(filter)
        .expect(400);
      assert.equal(response.body.message, message);
    };
    await bad({ role: 'boss' }, 'Unknown role.');
    await bad({ action: 'deleted-log' }, 'Unknown action.');
    await bad({ from: '2026-13-01' }, 'Dates must be written as YYYY-MM-DD.');
    await bad(
      { from: '2026-12-02', to: '2026-12-01' },
      'The start date must be on or before the end date.',
    );
    await bad({ page: '0' }, 'The page number is not valid.');
  }));

test('filters travel in the body, never in the address, which proxies write to their logs', () =>
  withApp(async (app) => {
    const header = authorize(app, admin);
    const server = app.getHttpServer();
    const seen: unknown[] = [];
    const activity = app.get(ActivityLogService);
    activity.list = async (_viewer, filter, page = 1) => {
      seen.push([filter, page]);
      return { entries: [], total: 0, page, pageSize: 50, retentionDays: 60 };
    };
    activity.entriesForExport = async (_viewer, filter) => {
      seen.push([filter]);
      return [];
    };
    const filter = { person: 'karen', record: 'Sales December.xlsx' };
    // A filter in the address does nothing.
    const post = (path: string) =>
      request(server).post(path).query({ role: 'admin' }).set('Authorization', header);
    await post('/api/activity/search')
      .send({ ...filter, page: '2' })
      .expect(200);
    await post('/api/activity/search').expect(200);
    await post('/api/activity/export').send(filter).expect(200);
    assert.deepEqual(seen, [[filter, 2], [{}, 1], [filter]]);
    // The list's old address, which had the filters in it.
    await request(server).get('/api/activity').set('Authorization', header).expect(404);
  }));

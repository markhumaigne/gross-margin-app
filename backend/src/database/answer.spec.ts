import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { ServiceUnavailableException } from '@nestjs/common';
import { test } from '../../../shared/testing/harness';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import { ActivityLogService, actorOf } from '../activity/activity-log.service';
import { answered, DATABASE_ANSWER_MS, LARGE_READ_MS } from './answer';
import type { PrismaService } from './prisma.service';

const viewer = { id: 'u-1', username: 'a', displayName: 'A', role: 'admin' } as UserAccount;

test('An answer in time is passed on, and so is an error', async () => {
  assert.equal(await answered(Promise.resolve(7)), 7);
  await assert.rejects(answered(Promise.reject(new Error('refused by the database'))), {
    message: 'refused by the database',
  });
});

test('What a workbook job asks of the activity log ends when the database stops answering', async () => {
  const silent = () => new Promise<never>(() => undefined);
  const activity = new ActivityLogService({
    activityLog: { createMany: silent, count: silent, groupBy: silent },
  } as unknown as PrismaService);
  const entry = { actor: actorOf(viewer), action: 'activity.exported', targets: [], summary: '' };
  const asks = {
    record: () => activity.record(entry as never),
    entriesForExport: () => activity.entriesForExport(viewer, {}),
    people: () => activity.people(viewer),
  };
  for (const [name, ask] of Object.entries(asks)) {
    mock.timers.enable({ apis: ['setTimeout'] });
    const errors: unknown[] = [];
    ask().catch((error) => errors.push(error));
    mock.timers.tick(DATABASE_ANSWER_MS - 1);
    await new Promise(setImmediate);
    assert.equal(errors.length, 0, `${name} still waits`);
    mock.timers.tick(1);
    await new Promise(setImmediate);
    mock.timers.reset();
    assert.ok(errors[0] instanceof ServiceUnavailableException, name);
  }
});

test('Reading the entries of a large export may take longer, but not forever', async () => {
  const activity = new ActivityLogService({
    activityLog: { count: async () => 90_000, findMany: () => new Promise<never>(() => undefined) },
  } as unknown as PrismaService);
  const errors: unknown[] = [];
  mock.timers.enable({ apis: ['setTimeout'] });
  activity.entriesForExport(viewer, {}).catch((error) => errors.push(error));
  await new Promise(setImmediate); // counted; now reading
  mock.timers.tick(LARGE_READ_MS - 1);
  await new Promise(setImmediate);
  assert.equal(errors.length, 0);
  mock.timers.tick(1);
  await new Promise(setImmediate);
  mock.timers.reset();
  assert.ok(errors[0] instanceof ServiceUnavailableException);
});

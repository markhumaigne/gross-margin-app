import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Logger } from '@nestjs/common';
import request from 'supertest';
import { test } from '../../../shared/testing/harness';
import { captureActivity } from '../../test/helpers';
import { AccountsRepository } from '../accounts/accounts.repository';
import { ActivityCleanupService } from '../activity/activity-cleanup.service';
import type { ActivityLogService } from '../activity/activity-log.service';
import { createApplication } from '../create-app';
import { createPrismaClient } from '../database/prisma.service';
import { describeError, SafeLogger } from './safe-logger';

/** Everything `run` writes to the process's output, where Docker reads the API's log. */
async function written(run: () => unknown): Promise<string> {
  const streams = [process.stdout, process.stderr];
  const originals = streams.map((stream) => stream.write);
  let text = '';
  for (const stream of streams)
    stream.write = ((chunk: string | Uint8Array) => {
      text += chunk.toString();
      return true;
    }) as typeof stream.write;
  try {
    await run();
  } finally {
    streams.forEach((stream, i) => (stream.write = originals[i]));
  }
  return text;
}

/** What Prisma throws for a query it refuses: its message repeats every value of the query. */
async function refusedQuery(): Promise<Error> {
  // Never connects: Prisma checks the values first.
  const db = createPrismaClient('postgresql://nobody@127.0.0.1:1/none');
  const error = await db.user
    .create({
      data: {
        id: 'x',
        username: 'canary-username',
        displayName: 'Canary Name',
        passwordHash: '$2b$12$canary-hash',
        role: 5 as never,
      },
    })
    .then(
      () => assert.fail('Prisma accepted a wrong value'),
      (e: Error) => e,
    );
  await db.$disconnect();
  assert.match(error.message, /canary-hash/, 'the message this check is about');
  return error;
}

test('the API log names an unexpected error and where it happened, not the values in it', async () => {
  const text = await written(async () => {
    const app = await createApplication();
    await app.init();
    captureActivity(app);
    const error = await refusedQuery();
    app.get(AccountsRepository).findForSignIn = async () => {
      throw error;
    };
    await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ username: 'canary-username', password: 'canary-password' })
      .expect(500);
    await app.close();
  });
  assert.match(text, /ExceptionsHandler.*PrismaClientValidationError/);
  assert.match(text, /safe-logger\.spec\.ts:\d+:\d+/, 'where it happened');
  assert.doesNotMatch(text, /canary/i);
});

test('an error is described by its codes, with its causes', () => {
  const cause = Object.assign(new Error('connect to canary-host'), { code: 'ECONNREFUSED' });
  const error = Object.assign(new Error('canary\n    at canary-value\nmore canary', { cause }), {
    code: 'P2039',
    meta: { modelName: 'User', driverAdapterError: { cause: { originalCode: '22021' } } },
  });
  const text = describeError(error);
  assert.match(text, /^Error P2039 User 22021 \(/);
  assert.match(text, /\nCaused by: Error ECONNREFUSED \(/);
  assert.doesNotMatch(text, /canary/);
  // A code that isn't one could be anything.
  const odd = Object.assign(new Error('x'), { code: 'canary value!' });
  assert.doesNotMatch(describeError(odd), /canary/);
  assert.equal(describeError('canary'), 'Something other than an error was thrown (string).');
});

test('ordinary log messages are written as they are', async () => {
  const text = await written(() =>
    new SafeLogger('Database').error('No answer within 60 seconds.'),
  );
  assert.match(text, /Database.*No answer within 60 seconds\./);
});

test('a failed activity log clean-up is logged without the values in the error', async () => {
  const failing = {
    purgeExpired: () => Promise.reject(Object.assign(new Error('canary'), { code: 'P1001' })),
  } as unknown as ActivityLogService;
  const text = await written(() => {
    Logger.overrideLogger(new SafeLogger());
    return new ActivityCleanupService(failing).runOnce();
  });
  assert.match(text, /Could not delete expired activity log entries: Error P1001/);
  assert.doesNotMatch(text, /canary/);
});

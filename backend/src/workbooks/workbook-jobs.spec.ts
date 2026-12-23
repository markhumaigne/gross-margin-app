import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Agent, request as httpRequest } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { mock } from 'node:test';
import { HttpException } from '@nestjs/common';
import request from 'supertest';
import { test } from '../../../shared/testing/harness';
import type { Sale } from '../../../shared/calculator/models';
import { authorize, captureActivity, reportFixture, sale, workbook } from '../../test/helpers';
import { AccountsRepository } from '../accounts/accounts.repository';
import { ActivityLogService } from '../activity/activity-log.service';
import { CalculationService } from '../calculator/calculation/calculation.service';
import { ConfigService } from '../calculator/config/config.service';
import { ExcelExportService } from '../calculator/excel/excel-export.service';
import { ExcelService } from '../calculator/excel/excel.service';
import { createApplication } from '../create-app';
import { DATABASE_ANSWER_MS, NO_DATABASE_ANSWER } from '../database/answer';
import type { PrismaService } from '../database/prisma.service';
import { DEFAULT_REQUEST_LIMITS } from '../requests/request-limits';
import { SERVER_BUSY, WorkbookJobs } from './workbook-jobs';
import {
  MEMORY_COST,
  tooMuchDataMessage,
  WorkbookLimits,
  workbookLimitsFor,
} from './workbook-limits';

type App = Awaited<ReturnType<typeof createApplication>>;

const MB = 1024 * 1024;
const LIMITS = workbookLimitsFor(1024 * MB);
const never = new AbortController().signal;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A promise and the function that settles it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

async function withApp(limits: Partial<WorkbookLimits>, run: (app: App) => Promise<void>) {
  process.env['AUTH_SECRET'] ||= 'test-secret-test-secret-test-secret-123';
  const app = await createApplication(true, DEFAULT_REQUEST_LIMITS, { ...LIMITS, ...limits });
  await app.listen(0, '127.0.0.1');
  try {
    await run(app);
  } finally {
    app.getHttpServer().closeAllConnections();
    await app.close();
  }
}

const preview = (app: App, auth: string, file = reportFixture()) =>
  request(app.getHttpServer())
    .post('/api/excel/preview')
    .set('Authorization', auth)
    .attach('file', file, 'sales.xlsx');

const isBusy = (error: unknown) =>
  error instanceof HttpException && error.getStatus() === 503 && error.message === SERVER_BUSY;

/** Reads a binary (xlsx) response into a Buffer. */
const binary = (res: request.Response, done: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

test('Workbook jobs: one runs at a time, and the next in line gets the place', async () => {
  const jobs = new WorkbookJobs({ ...LIMITS, jobs: 1, waitingJobs: 2 });
  const order: string[] = [];
  const first = await jobs.enter(never);
  const second = jobs.enter(never).then((leave) => (order.push('second'), leave));
  const third = jobs.enter(never).then((leave) => (order.push('third'), leave));
  await pause(5);
  assert.deepEqual(order, []);
  first();
  first(); // leaving twice frees one place, not two
  const leaveSecond = await second;
  await pause(5);
  assert.deepEqual(order, ['second']);
  leaveSecond();
  (await third)();
  (await jobs.enter(never))();
});

test('Workbook jobs: a full line and a long wait are refused, and free their place in line', async () => {
  const jobs = new WorkbookJobs({ ...LIMITS, jobs: 1, waitingJobs: 1, waitMs: 20 });
  const leave = await jobs.enter(never);
  const waiting = assert.rejects(jobs.enter(never), isBusy, 'waited too long');
  await assert.rejects(jobs.enter(never), isBusy, 'the line is full');
  await waiting;
  const next = jobs.enter(never);
  leave();
  (await next)();
});

test('Workbook jobs: someone who leaves while waiting frees their place in line', async () => {
  const jobs = new WorkbookJobs({ ...LIMITS, jobs: 1, waitingJobs: 1 });
  const leave = await jobs.enter(never);
  const client = new AbortController();
  const cancelled = assert.rejects(jobs.enter(client.signal));
  client.abort();
  await cancelled;
  const next = jobs.enter(never);
  leave();
  (await next)();
  await assert.rejects(jobs.enter(client.signal), 'already gone');
  (await jobs.enter(never))();
});

test('A second workbook waits, unread, until the first is done; past the line it is told to retry', () =>
  withApp({ jobs: 1, waitingJobs: 1 }, async (app) => {
    const auth = authorize(app);
    const exporter = app.get(ExcelExportService);
    const build = exporter.configuration.bind(exporter);
    const started = gate();
    const finish = gate();
    exporter.configuration = async (settings) => {
      started.open();
      await finish.opened;
      return build(settings);
    };
    const settings = new ConfigService().defaults();
    const exporting = request(app.getHttpServer())
      .post('/api/config/export')
      .set('Authorization', auth)
      .send(settings)
      .then((r) => r);
    await started.opened;
    let answered = false;
    const waiting = preview(app, auth).then((r) => ((answered = true), r));
    await pause(50);
    assert.equal(answered, false);
    const refused = await preview(app, auth);
    assert.equal(refused.status, 503);
    assert.equal(refused.body.message, SERVER_BUSY);
    // Requests that are not workbook jobs are not held up.
    await request(app.getHttpServer())
      .get('/api/config/defaults')
      .set('Authorization', auth)
      .expect(200);
    finish.open();
    assert.equal((await exporting).status, 201);
    assert.equal((await waiting).status, 201);
  }));

test('A request without a session is refused without taking a place', () =>
  withApp({ jobs: 1, waitingJobs: 0 }, async (app) => {
    for (let i = 0; i < 3; i++) await preview(app, '').expect(401);
    await preview(app, authorize(app)).expect(201);
  }));

/** Starts an upload that sends `sent` bytes and never finishes; destroy it to cancel. */
function unfinishedUpload(app: App, auth: string, sent = 0) {
  const { port } = app.getHttpServer().address() as AddressInfo;
  const upload = httpRequest({
    port,
    host: '127.0.0.1',
    method: 'POST',
    path: '/api/excel/preview',
    headers: {
      Authorization: auth,
      'Content-Type': 'multipart/form-data; boundary=b',
      'Content-Length': 1_000_000,
    },
  });
  upload.on('error', () => undefined);
  upload.write('--b\r\nContent-Disposition: form-data; name="file"; filename="a.xlsx"\r\n\r\nPK');
  if (sent) upload.write(Buffer.alloc(sent));
  return upload;
}

test('An upload cancelled during the sign-in check never takes a place', () =>
  withApp({ jobs: 1, waitingJobs: 0 }, async (app) => {
    const auth = authorize(app);
    const accounts = app.get(AccountsRepository);
    const find = accounts.findForSession;
    const checking = gate();
    const checked = gate();
    accounts.findForSession = async (id) => {
      checking.open();
      await checked.opened;
      return find(id);
    };
    const upload = unfinishedUpload(app, auth);
    await checking.opened;
    upload.destroy();
    await pause(50);
    checked.open();
    accounts.findForSession = find;
    await pause(50);
    await preview(app, auth).expect(201);
  }));

test('A cancelled upload gives its place back', () =>
  withApp({ jobs: 1, waitingJobs: 0 }, async (app) => {
    const auth = authorize(app);
    const upload = unfinishedUpload(app, auth);
    await pause(50);
    assert.equal((await preview(app, auth)).status, 503, 'the unfinished upload holds the place');
    upload.destroy();
    await pause(50);
    await preview(app, auth).expect(201);
  }));

test('An upload cancelled while waiting frees its place in line, however much of it was sent', () =>
  withApp({ jobs: 1, waitingJobs: 1 }, async (app) => {
    const auth = authorize(app);
    const holder = unfinishedUpload(app, auth);
    await pause(50);
    const waiting = unfinishedUpload(app, auth, 500_000);
    await pause(100);
    waiting.destroy();
    await pause(100);
    const next = preview(app, auth).then((r) => r);
    await pause(50);
    holder.destroy();
    assert.equal((await next).status, 201);
  }));

test('What was sent while waiting reaches the job unchanged', () =>
  withApp({ jobs: 1, waitingJobs: 2 }, async (app) => {
    const auth = authorize(app);
    const file = workbook({
      Sales: [
        ['Product ID', 'Qty', 'Price', 'Payment'],
        ...Array.from({ length: 5000 }, (_, i) => ['SKU ' + i, i, i * 2, 'Cash ' + i]),
      ],
    });
    assert.ok(file.length > 300_000, `${file.length} bytes is more than Node reads by itself`);
    const settings = new ConfigService().defaults();
    const exportSettings = () =>
      request(app.getHttpServer())
        .post('/api/config/export')
        .set('Authorization', auth)
        .set('Content-Type', 'application/json')
        .send(' '.repeat(300_000) + JSON.stringify(settings))
        .then((r) => r);
    const direct = await preview(app, auth, file).expect(201);

    const holder = unfinishedUpload(app, auth);
    await pause(50);
    const waiting = preview(app, auth, file).then((r) => r);
    const exporting = exportSettings();
    await pause(200);
    holder.destroy();
    assert.deepEqual((await waiting).body, direct.body);
    assert.equal((await exporting).status, 201);
  }));

test('Waiting uploads are read ahead only within the memory they share', () =>
  withApp({ jobs: 1, waitingJobs: 3, waitingBytes: 1_500_000 }, async (app) => {
    const auth = authorize(app);
    const sockets: Socket[] = [];
    app.getHttpServer().on('request', (r: { socket: Socket }) => sockets.push(r.socket));
    const uploads = [unfinishedUpload(app, auth)];
    const wait = async () => {
      uploads.push(unfinishedUpload(app, auth, 900_000));
      await pause(150);
      return sockets.at(-1)!.bytesRead > 900_000;
    };
    try {
      await pause(50);
      // Each declares 1,000,000 bytes, so only one at a time fits.
      assert.equal(await wait(), true, 'the first is read');
      assert.equal(await wait(), false, 'the second would not fit');
      uploads[1].destroy();
      await pause(50);
      assert.equal(await wait(), true, 'there is room again once the first has left');
    } finally {
      uploads.forEach((upload) => upload.destroy());
    }
  }));

test('A database that stops answering ends the job, and the next workbook gets its place', () =>
  withApp({ jobs: 1, waitingJobs: 0 }, async (app) => {
    const auth = authorize(app);
    const activity = app.get(ActivityLogService);
    const { record } = activity;
    const asked = gate();
    const createMany = () => (asked.open(), new Promise(() => undefined));
    const silent = new ActivityLogService({
      activityLog: { createMany },
    } as unknown as PrismaService);
    activity.record = (drafts) => silent.record(drafts);
    mock.timers.enable({ apis: ['setTimeout'] });
    const stuck = preview(app, auth).then((r) => r);
    await asked.opened;
    mock.timers.tick(DATABASE_ANSWER_MS);
    mock.timers.reset();
    activity.record = record;
    const answer = await Promise.race([stuck, pause(2000).then(() => undefined)]);
    assert.deepEqual([answer?.status, answer?.body.message], [503, NO_DATABASE_ANSWER]);
    await preview(app, auth).expect(201);
  }));

test('A body that no route reads does not hold up the next request on its connection', () =>
  withApp({ jobs: 1, waitingJobs: 0 }, async (app) => {
    const { port } = app.getHttpServer().address() as AddressInfo;
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const send = (method: string, path: string, length: number) => {
      const headers = {
        Authorization: authorize(app),
        'Content-Type': 'text/plain',
        'Content-Length': length,
      };
      const call = httpRequest({ port, host: '127.0.0.1', agent, method, path, headers });
      const status = new Promise<number | undefined>((resolve) => {
        call.on('response', (response) => resolve(response.resume().statusCode));
        call.on('error', () => resolve(undefined));
      });
      call.flushHeaders();
      return { call, status };
    };
    try {
      // Text is not an upload, so the answer comes before the body does.
      const refused = send('POST', '/api/excel/preview', 3_000_000);
      assert.equal(await refused.status, 400);
      refused.call.end(Buffer.alloc(3_000_000));
      const next = send('GET', '/api/config/defaults', 0);
      next.call.end();
      assert.equal(await Promise.race([next.status, pause(2000)]), 200);
    } finally {
      agent.destroy();
    }
  }));

test('After a refusal, a small workbook still previews, calculates, downloads and imports', () =>
  withApp({ jobs: 1, waitingJobs: 0, expandedBytes: 200_000 }, async (app) => {
    const auth = authorize(app);
    const logged = captureActivity(app);
    const server = app.getHttpServer();
    const large = workbook({
      Sales: Array.from({ length: 4000 }, (_, i) => ['SKU ' + i, i, i * 2, 'Cash']),
    });
    for (const [route, purpose] of [
      ['/api/excel/preview', 'sales'],
      ['/api/config/import', 'settings'],
    ] as const) {
      const refused = await request(server)
        .post(route)
        .set('Authorization', auth)
        .attach('file', large, 'large.xlsx')
        .expect(413);
      assert.equal(refused.body.message, tooMuchDataMessage(purpose), route);
    }
    assert.deepEqual(
      logged.map((e) => [e.action, e.result, e.reason]),
      [
        ['calculator.file-uploaded', 'refused', tooMuchDataMessage('sales')],
        ['calculator.config-imported', 'refused', tooMuchDataMessage('settings')],
      ],
    );

    const file = reportFixture();
    const sheet = (await preview(app, auth, file).expect(201)).body.sheets[0];
    assert.equal(sheet.recordCount, 2);
    const configuration = new ConfigService().defaults();
    const calculated = await request(server)
      .post('/api/excel/calculate')
      .set('Authorization', auth)
      .field(
        'options',
        JSON.stringify({
          sales: { sheet: sheet.name, headerRow: 1, mapping: sheet.suggestedMapping },
          configuration,
        }),
      )
      .attach('sales', file, 'sales.xlsx')
      .expect(201);
    assert.equal(calculated.body.result.summary.processedItems, 2);
    const report = await request(server)
      .post('/api/excel/export')
      .set('Authorization', auth)
      .send(calculated.body)
      .buffer(true)
      .parse(binary)
      .expect(201);
    const imported = await request(server)
      .post('/api/config/import')
      .set('Authorization', auth)
      .attach('file', report.body, 'report.xlsx')
      .expect(201);
    assert.deepEqual(imported.body, calculated.body.result.configuration);
  }));

test('Calculate refuses a report the download could not build, and says into how many to split it', () =>
  withApp({}, async (app) => {
    const auth = authorize(app);
    const file = reportFixture();
    const sheet = (await preview(app, auth, file).expect(201)).body.sheets[0];
    const calculate = () =>
      request(app.getHttpServer())
        .post('/api/excel/calculate')
        .set('Authorization', auth)
        .field(
          'options',
          JSON.stringify({
            sales: { sheet: sheet.name, headerRow: 1, mapping: sheet.suggestedMapping },
            configuration: new ConfigService().defaults(),
          }),
        )
        .attach('sales', file, 'sales.xlsx');
    const exporter = app.get(ExcelExportService);
    const sizes: number[] = [];
    exporter.reportMemory = (_result, resultBytes) => (sizes.push(resultBytes), LIMITS.memory);
    const { body } = await calculate().expect(201);
    assert.deepEqual(sizes, [0, Buffer.byteLength(JSON.stringify(body))]);
    // Refused by its cells alone, before the result is written out as JSON: that takes memory too.
    exporter.reportMemory = (_result, resultBytes) => (resultBytes ? 0 : LIMITS.memory * 1.5);
    const refused = await calculate().expect(413);
    assert.equal(
      refused.body.message,
      'This Sales Report has 2 rows, and its Excel report would need more memory than the server has. Split the Sales Report into 2 shorter date ranges (about 1 rows each), then upload and calculate each one.',
    );
  }));

test('The memory a report needs follows its cells, or its result when few rows are in it', () => {
  const exporter = new ExcelExportService(new ConfigService(), new ExcelService());
  const calculate = (rows: Sale[]) =>
    new CalculationService().calculate(rows, new ConfigService().defaults());
  // Matched and complete: 21 cells on Item Bank Deductions, nothing to review.
  const matched = calculate([sale()]);
  assert.deepEqual([matched.items.length, matched.reviews.length], [1, 0]);
  assert.equal(exporter.reportMemory(matched, 0), 21 * MEMORY_COST.reportCell);
  // Matched without a Product ID: also 10 cells on Needs Review.
  const review = calculate([sale({ productId: '', warnings: ['Missing Product ID'] })]);
  assert.equal(review.reviews.length, 1);
  assert.equal(exporter.reportMemory(review, 0), 31 * MEMORY_COST.reportCell);
  // Cash only: no report cells, but the result is still sent and signed.
  const cash = calculate([sale({ payment: 'Cash' })]);
  assert.equal(exporter.reportMemory(cash, 5000), 5000 * MEMORY_COST.resultByte);
});

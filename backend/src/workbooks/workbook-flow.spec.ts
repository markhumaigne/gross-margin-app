import 'reflect-metadata';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import request from 'supertest';
import * as XLSX from 'xlsx';
import { test } from '../../../shared/testing/harness';
import type { CalculationResponse, Configuration } from '../../../shared/calculator/models';
import { authorize, captureActivity } from '../../test/helpers';
import { REDUCED_REQUEST_LIMITS, REDUCED_WORKBOOK_LIMITS } from '../../test/reduced-limits';
import { ActivityLogService } from '../activity/activity-log.service';
import { ConfigService } from '../calculator/config/config.service';
import { createApplication } from '../create-app';
import { tooLargeMessage } from '../requests/request-limits';
import { SERVER_BUSY, WorkbookJobs } from './workbook-jobs';
import { reportTooLargeMessage, tooMuchDataMessage } from './workbook-limits';

// The whole workbook flow over HTTP, for every import path: a Sales Report (preview, then
// calculate) and a settings workbook, as .xlsx and .xls. The limits are small, and no job may
// wait, so a job that kept its place would make the next workbook fail.

type App = Awaited<ReturnType<typeof createApplication>>;
type Format = 'xlsx' | 'xls';

const REQUESTS = REDUCED_REQUEST_LIMITS;
const WORKBOOKS = { ...REDUCED_WORKBOOK_LIMITS, waitingJobs: 0 };

async function withApp(run: (app: App, auth: string) => Promise<void>) {
  process.env['AUTH_SECRET'] ||= 'test-secret-test-secret-test-secret-123';
  const app = await createApplication(true, REQUESTS, WORKBOOKS);
  await app.listen(0, '127.0.0.1');
  try {
    await run(app, authorize(app));
  } finally {
    await app.close();
  }
}

const HEADERS = [
  'Product ID',
  'Date',
  'Branch',
  'TM-INV#',
  'Product Name',
  'Qty',
  'Price',
  'Unit Cost',
  'Discount',
  'Net Total',
  'Payment',
];

const write = (book: XLSX.WorkBook, format: Format): Buffer =>
  XLSX.write(book, {
    type: 'buffer',
    bookType: format === 'xls' ? 'biff8' : 'xlsx',
    compression: true,
  });

/** Identifiers that a spreadsheet easily damages, and one row for each kind of payment. */
function salesReport(format: Format): Buffer {
  const sheet = XLSX.utils.aoa_to_sheet([
    HEADERS,
    ['000123', 46296, 'ASUS', '0001', 'Laptop', 1, 30000, 25000, 0, 30000, 'BDO 3 MOS'],
    [456, 46296, 'ASUS', 2, 'Mouse', 2, 500, 300, 0, 1000, 'Counter terminal'],
    ['=SKU-3', 46296, 'ASUS', 'A-0003', 'Keyboard', 1, 1000, 800, 0, 1000, 'PARTNER STORE'],
    ['4711387123456', 46296, 'ASUS', '0004', 'Cable', 1, 500, 400, 0, 500, 'Cash'],
    ['000789', 46296, 'ASUS', '0005', 'Case', 1, 700, 500, 0, 700, 'Unknown Wallet'],
  ]);
  // Numbers shown with leading zeros, as the POS stores some identifiers.
  sheet['A3'].z = '000000';
  sheet['D3'].z = '0000';
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Sales Report');
  return write(book, format);
}

/** A valid Sales Report with `rows` card sales. */
function longReport(rows: number, format: Format = 'xlsx'): Buffer {
  const book = XLSX.utils.book_new();
  const sales = Array.from({ length: rows }, (_, i) => {
    const id = String(i).padStart(6, '0');
    return [id, 46296, 'ASUS', id, 'Item', 1, 1000, 800, 0, 1000, 'BDO 3 MOS'];
  });
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([HEADERS, ...sales]), 'Sales Report');
  return write(book, format);
}

/** Every kind of setting, changed from the defaults. */
function customSettings(): Configuration {
  const settings = new ConfigService().defaults();
  settings.paymentMethods.find((m) => m.cardName === 'BDO 3 MOS')!.rate = '4.00';
  settings.banks.push('TEST BANK');
  settings.branches.push('TEST BRANCH');
  settings.paymentMethods.push(
    { bank: 'TEST BANK', cardName: 'TEST TERMINAL', rate: '1.75' },
    { bank: 'TEST BANK', cardName: 'TEST SUBSIDY', rate: '-2.00' },
  );
  settings.aliases.push({ alias: 'Counter terminal', cardName: 'TEST TERMINAL' });
  settings.patterns.push({ pattern: 'PARTNER *', cardName: 'TEST SUBSIDY' });
  settings.nonCardMethods.push('TEST VOUCHER');
  return settings;
}

/** The API as the calculator page uses it. Nothing here expects a status. */
const client = (app: App, auth: string) => {
  const post = (path: string) => request(app.getHttpServer()).post(path).set('Authorization', auth);
  return {
    preview: (file: Buffer, name = 'sales.xlsx') =>
      post('/api/excel/preview').attach('file', file, name),
    calculate: (file: Buffer, options: string, name = 'sales.xlsx') =>
      post('/api/excel/calculate').field('options', options).attach('sales', file, name),
    download: (calculated: unknown) => post('/api/excel/export').send(calculated as object),
    exportSettings: (settings: unknown) => post('/api/config/export').send(settings as object),
    importSettings: (file: Buffer, name = 'settings.xlsx') =>
      post('/api/config/import').attach('file', file, name),
  };
};

const optionsFor = (
  sheet: { name: string; headerRow: number; suggestedMapping: Record<string, string> },
  configuration: Configuration,
) =>
  JSON.stringify({
    sales: { sheet: sheet.name, headerRow: sheet.headerRow, mapping: sheet.suggestedMapping },
    configuration,
  });

/** A downloaded workbook. Its declared size lets a browser discard a download that is cut off. */
async function downloaded(call: request.Test): Promise<Buffer> {
  const response = await call.responseType('blob');
  assert.equal(response.status, 201, String(response.body));
  assert.match(response.headers['content-disposition'], /^attachment; filename="[^"]+\.xlsx"$/);
  assert.equal(Number(response.headers['content-length']), response.body.length);
  return response.body;
}

/** Previews, calculates and downloads a report, then imports its settings back. */
async function wholeFlow(app: App, auth: string, format: Format, settings: Configuration) {
  const api = client(app, auth);
  const file = salesReport(format);
  const name = 'sales.' + format;
  const preview = await api.preview(file, name);
  assert.equal(preview.status, 201, preview.text);
  const sheet = preview.body.sheets[0];
  const calculated = await api.calculate(file, optionsFor(sheet, settings), name);
  assert.equal(calculated.status, 201, calculated.text);
  const report = await downloaded(api.download(calculated.body));
  const imported = await api.importSettings(report, 'report.xlsx');
  assert.equal(imported.status, 201, imported.text);
  assert.deepEqual(imported.body, settings);
  return { sheet, file, name, report, calculated: calculated.body as CalculationResponse };
}

const withoutTime = ({ result }: CalculationResponse) => ({ ...result, calculatedAt: '' });

for (const format of ['xlsx', 'xls'] as const)
  test(`Round trip, .${format} Sales Report: identifiers, totals and settings survive`, () =>
    withApp(async (app, auth) => {
      const settings = customSettings();
      const flow = await wholeFlow(app, auth, format, settings);
      assert.deepEqual(
        flow.sheet.preview.map(({ cells }: { cells: string[] }) => [cells[0], cells[3]]),
        [
          ['000123', '0001'],
          ['000456', '0002'],
          ['=SKU-3', 'A-0003'],
          ['4711387123456', '0004'],
          ['000789', '0005'],
        ],
      );
      // Worked out by hand: 30,000 at 4%, 1,000 at 1.75% and 1,000 at a 2% subsidy.
      const { summary } = flow.calculated.result;
      assert.deepEqual(
        [summary.sales, summary.charges, summary.subsidies, summary.grossMargin],
        ['32000.00', '1217.50', '20.00', '4402.50'],
      );
      assert.deepEqual([summary.processedItems, summary.reviewCount], [5, 1]);

      const book = new ExcelJS.Workbook();
      await book.xlsx.load(flow.report as never);
      const [items, byBranch] = book.worksheets;
      const cells = (sheet: ExcelJS.Worksheet, row: number, columns: string[]) =>
        columns.map((column) => sheet.getCell(column + row).value);
      assert.equal(items.rowCount, 4, 'the header and the three card sales');
      assert.deepEqual(
        [2, 3, 4].map((row) => cells(items, row, ['A', 'D', 'L', 'Q', 'R', 'T'])),
        [
          ['000123', '0001', 30000, 1200, 3800, 'BDO 3 MOS'],
          ['000456', '0002', 1000, 17.5, 382.5, 'TEST TERMINAL'],
          ['=SKU-3', 'A-0003', 1000, -20, 220, 'TEST SUBSIDY'],
        ],
      );
      assert.deepEqual(
        cells(byBranch, byBranch.rowCount, ['C', 'D', 'E', 'F']),
        [32000, 26400, 1197.5, 4402.5],
        'the totals row',
      );
      const review = book.getWorksheet('Needs Review')!;
      assert.equal(review.rowCount, 2);
      assert.deepEqual(cells(review, 2, ['A', 'D']), ['000789', '0005']);

      // Export settings, imported back as each format, gives the same settings and results.
      const api = client(app, auth);
      const exported = await downloaded(api.exportSettings(settings));
      const asXls = write(XLSX.read(exported, { type: 'buffer', cellNF: true }), 'xls');
      for (const [file, name] of [
        [exported, 'settings.xlsx'],
        [asXls, 'settings.xls'],
      ] as const) {
        const imported = await api.importSettings(file, name);
        assert.equal(imported.status, 201, imported.text);
        assert.deepEqual(imported.body, settings, name);
        const again = await api.calculate(
          flow.file,
          optionsFor(flow.sheet, imported.body),
          flow.name,
        );
        assert.deepEqual(withoutTime(again.body), withoutTime(flow.calculated), name);
      }
    }));

test('Over a limit, each import and export says what to do, sends no file, and the next workbook works', () =>
  withApp(async (app, auth) => {
    const settings = customSettings();
    const api = client(app, auth);
    const { sheet, file, calculated } = await wholeFlow(app, auth, 'xlsx', settings);
    const options = optionsFor(sheet, settings);
    const padding = ' '.repeat(REQUESTS.reportDownload);

    const oversized = Buffer.concat([file, Buffer.alloc(REQUESTS.workbook)]);
    const dense = longReport(700); // a small file that holds too much once read
    const denseXls = longReport(200, 'xls');
    const undownloadable = longReport(100); // fits when read, but not as a calculated report
    for (const small of [dense, denseXls, undownloadable])
      assert.ok(small.length < REQUESTS.workbook, `${small.length} bytes, under the file limit`);

    const tooLarge = (kind: Parameters<typeof tooLargeMessage>[0]) =>
      tooLargeMessage(kind, REQUESTS);
    const settingsTooLarge = tooLargeMessage('workbook', REQUESTS, 'settings');
    const refusals: [string, () => request.Test, string][] = [
      ['preview: file size', () => api.preview(oversized), tooLarge('workbook')],
      ['preview: contents', () => api.preview(dense), tooMuchDataMessage('sales')],
      [
        'preview: .xls contents',
        () => api.preview(denseXls, 'sales.xls'),
        tooMuchDataMessage('sales', 'xls'),
      ],
      ['calculate: file size', () => api.calculate(oversized, options), tooLarge('workbook')],
      ['calculate: contents', () => api.calculate(dense, options), tooMuchDataMessage('sales')],
      [
        'calculate: options',
        () => api.calculate(file, options + padding),
        tooLarge('calculateOptions'),
      ],
      [
        'calculate: report to download',
        () => api.calculate(undownloadable, options),
        reportTooLargeMessage(100, 2, 1),
      ],
      ['settings import: file size', () => api.importSettings(oversized), settingsTooLarge],
      [
        'settings import: contents',
        () => api.importSettings(dense),
        tooMuchDataMessage('settings'),
      ],
      [
        'settings import: .xls contents',
        () => api.importSettings(denseXls, 'settings.xls'),
        tooMuchDataMessage('settings'),
      ],
      [
        'settings export: size',
        () => api.exportSettings({ ...settings, padding }),
        tooLarge('settingsExport'),
      ],
      [
        'report download: size',
        () => api.download({ ...calculated, padding }),
        tooLarge('reportDownload'),
      ],
    ];
    for (const [name, send, message] of refusals) {
      const refused = await send();
      assert.equal(refused.status, 413, `${name}: ${refused.text}`);
      assert.equal(refused.body.message, message, name);
      assert.match(refused.headers['content-type'], /^application\/json/, name);
      assert.equal(refused.headers['content-disposition'], undefined, name);
      await wholeFlow(app, auth, 'xlsx', settings);
    }
  }));

/** A promise and the function that settles it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

/** Follows the next workbook job: it gets its place, its client leaves, it gives the place back. */
function followJob(app: App) {
  const jobs = app.get(WorkbookJobs);
  const enter = jobs.enter;
  const [started, clientLeft, released] = [gate(), gate(), gate()];
  jobs.enter = async (signal) => {
    jobs.enter = enter;
    const leave = await enter.call(jobs, signal);
    signal.addEventListener('abort', clientLeft.open);
    started.open();
    return () => {
      leave();
      released.open();
    };
  };
  return { started: started.opened, clientLeft: clientLeft.opened, released: released.opened };
}

/** Fails instead of hanging when `event` never comes. */
function soon(event: Promise<void>, what: string): Promise<void> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Never happened: ' + what)), 5000);
  });
  return Promise.race([event, late]).finally(() => clearTimeout(timer));
}

/** The parts of a multipart upload, as a browser sends them. */
function multipart(field: string, file: Buffer, options?: string): Buffer {
  const text = options
    ? `--b\r\nContent-Disposition: form-data; name="options"\r\n\r\n${options}\r\n`
    : '';
  return Buffer.concat([
    Buffer.from(
      `${text}--b\r\nContent-Disposition: form-data; name="${field}"; filename="cancelled.xlsx"\r\n\r\n`,
    ),
    file,
    Buffer.from('\r\n--b--\r\n'),
  ]);
}

test('Cancelled while uploading or while being processed, each import and export frees its place and sends nothing', () =>
  withApp(async (app, auth) => {
    const settings = customSettings();
    const { sheet, file, report, calculated } = await wholeFlow(app, auth, 'xlsx', settings);
    const { port } = app.getHttpServer().address() as AddressInfo;
    const upload = 'multipart/form-data; boundary=b';
    const json = 'application/json';
    const operations: [string, string, Buffer][] = [
      ['/api/excel/preview', upload, multipart('file', file)],
      ['/api/excel/calculate', upload, multipart('sales', file, optionsFor(sheet, settings))],
      ['/api/config/import', upload, multipart('file', report)],
      ['/api/config/export', json, Buffer.from(JSON.stringify(settings))],
      ['/api/excel/export', json, Buffer.from(JSON.stringify(calculated))],
    ];
    /** Sends the first `bytes` of a request, and counts what comes back. */
    const start = (path: string, type: string, body: Buffer, bytes: number) => {
      const call = httpRequest({
        port,
        path,
        host: '127.0.0.1',
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': type, 'Content-Length': body.length },
      });
      const received = { responses: 0 };
      call.on('response', () => received.responses++);
      call.on('error', () => undefined);
      call.write(body.subarray(0, bytes));
      return { received, cancel: () => call.destroy() };
    };
    const assertBusy = async (why: string) => {
      const other = await client(app, auth).preview(file);
      assert.deepEqual([other.status, other.body.message], [503, SERVER_BUSY], why);
    };

    for (const [path, type, body] of operations) {
      const uploading = followJob(app);
      const half = start(path, type, body, body.length / 2);
      await soon(uploading.started, `${path} starts`);
      await assertBusy(`${path} holds the place while it uploads`);
      half.cancel();
      await soon(uploading.released, `${path}, cancelled while uploading, frees its place`);
      await wholeFlow(app, auth, 'xlsx', settings);

      // Every operation is logged once its work is done, before its response: hold it there.
      const [logging, finish] = [gate(), gate()];
      app.get(ActivityLogService).record = () => (logging.open(), finish.opened);
      const processing = followJob(app);
      const whole = start(path, type, body, body.length);
      await soon(logging.opened, `${path} is processed`);
      captureActivity(app);
      whole.cancel();
      await soon(processing.clientLeft, `the API notices that ${path} was cancelled`);
      await assertBusy(`${path} holds the place until its work has ended`);
      finish.open();
      await soon(processing.released, `${path}, cancelled while processed, frees its place`);
      assert.deepEqual([half.received.responses, whole.received.responses], [0, 0], path);
      await wholeFlow(app, auth, 'xlsx', settings);
    }
  }));

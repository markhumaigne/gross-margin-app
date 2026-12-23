import 'reflect-metadata';
import assert from 'node:assert/strict';
import request from 'supertest';
import { test } from '../../../shared/testing/harness';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import type { PriceBookWriteResponse } from '../../../shared/price-books/api';
import { authorize, reportFixture } from '../../test/helpers';
import { ConfigService } from '../calculator/config/config.service';
import { createApplication } from '../create-app';
import { PricingService } from '../price-books/pricing.service';
import {
  DEFAULT_REQUEST_LIMITS,
  formatBytes,
  RequestLimits,
  tooLargeMessage,
} from './request-limits';

type App = Awaited<ReturnType<typeof createApplication>>;

const KB = 1024;
const MB = 1024 * KB;

/** Small limits, so no test sends megabytes. Each still fits the normal requests below. */
const SMALL: RequestLimits = {
  json: 1 * KB,
  priceBook: 8 * KB,
  settingsExport: 8 * KB,
  reportDownload: 16 * KB,
  workbook: 24 * KB,
  calculateOptions: 8 * KB,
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

const settings = () => new ConfigService().defaults();

/** `body` as JSON, padded with trailing spaces to exactly `bytes` bytes: still the same JSON. */
function padded(body: unknown, bytes: number): string {
  const text = JSON.stringify(body);
  const size = Buffer.byteLength(text);
  assert.ok(size <= bytes, `the body is already ${size} bytes, over ${bytes}`);
  return text + ' '.repeat(bytes - size);
}

async function withApp(limits: RequestLimits, run: (app: App) => Promise<void>) {
  process.env['AUTH_SECRET'] ||= 'test-secret-test-secret-test-secret-123';
  const app = await createApplication(true, limits);
  await app.init();
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

/** Sends `text` as a JSON body. */
const sendJson = (call: request.Test, text: string, authorization?: string): request.Test => {
  const withType = call.set('Content-Type', 'application/json');
  return (authorization ? withType.set('Authorization', authorization) : withType).send(text);
};

/** The price book routes answer with this; its content doesn't matter to these checks. */
const written = {
  book: { id: 'PS000001' },
  pricing: { books: [] },
} as unknown as PriceBookWriteResponse;

const draft = {
  autoId: false,
  id: 'PS000001',
  name: 'December Promo',
  description: '',
  effectiveDate: '2026-12-01',
  expirationDate: '',
  active: true,
  entries: [
    {
      manual: {
        name: '',
        qty: '',
        toQty: '',
        unit: '',
        masterListPrice: '',
        unitPrice: '',
        discountPercent: '',
        discount: '',
        netPrice: '',
        cost: '',
      },
      productId: '000123',
      updatedPrice: '',
      promoPrice: '',
      effectiveStart: '',
      effectiveEnd: '',
      memo: '',
      support: '500',
    },
  ],
};

const zenposImport = {
  fileName: 'Price Book.xlsx',
  book: {
    priceId: 'PS000001',
    name: 'December Promo',
    active: true,
    memo: '',
    period: null,
    products: [
      {
        productId: '000123',
        name: 'Laptop',
        qty: 1,
        toQty: null,
        unit: 'PC',
        unitPrice: 30000,
        discount: 0,
        discountPercent: 0,
        netPrice: 30000,
        cost: 25000,
      },
    ],
    skippedRows: 0,
  },
};

/** Previews and calculates the two-row fixture; answers the calculate response body. */
async function calculateFixture(
  app: App,
  authorization: string,
  options?: (text: string) => string,
) {
  const server = app.getHttpServer();
  const file = reportFixture();
  const preview = await request(server)
    .post('/api/excel/preview')
    .set('Authorization', authorization)
    .attach('file', file, 'sales.xlsx');
  assert.equal(preview.status, 201, JSON.stringify(preview.body));
  const sheet = preview.body.sheets[0];
  const text = JSON.stringify({
    sales: { sheet: sheet.name, headerRow: sheet.headerRow, mapping: sheet.suggestedMapping },
    configuration: settings(),
  });
  return request(server)
    .post('/api/excel/calculate')
    .set('Authorization', authorization)
    .field('options', options ? options(text) : text)
    .attach('sales', file, 'sales.xlsx');
}

/** Reads a binary (xlsx) response into a Buffer. */
const binary = (res: request.Response, done: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

test('Request limits: a small default, and larger allowances only where the data needs them', () => {
  assert.deepEqual(DEFAULT_REQUEST_LIMITS, {
    json: 100 * KB,
    priceBook: 10 * MB,
    settingsExport: 1 * MB,
    reportDownload: 100 * MB,
    workbook: 10 * MB,
    calculateOptions: 8 * MB,
  });
});

test('Request limits: the default fits the largest ordinary request, a full Price ID access list', () => {
  // PUT /api/users/:id/access at its caps: 2,000 Price IDs of the longest allowed length, twice.
  const priceIds = Array.from({ length: 2000 }, (_, i) => 'PS' + String(i).padStart(18, '0'));
  const access = { types: ['PL', 'PS', 'PI'], priceIds };
  const size = Buffer.byteLength(JSON.stringify({ ...access, expected: access }));
  assert.ok(size < DEFAULT_REQUEST_LIMITS.json, `${size} bytes`);
});

test('Request limits: a price book at its 20,000-product cap, every field filled, fits', () => {
  const entry = {
    manual: {
      name: 'ASUS VivoBook 15 X1504VA-NJ1234W Intel Core i5 16GB 512GB SSD Win 11 Silver',
      qty: '1',
      toQty: '999',
      unit: 'PCS',
      masterListPrice: '45999.00',
      unitPrice: '42999.00',
      discountPercent: '10',
      discount: '4299.90',
      netPrice: '38699.10',
      cost: '35000.00',
    },
    productId: '4711387123456',
    updatedPrice: '41999.00',
    promoPrice: '38699.10',
    effectiveStart: '2026-12-01',
    effectiveEnd: '2026-12-31',
    memo: 'Supplier promo, see memo from the brand',
    support: '1500.00',
  };
  const book = { ...draft, entries: Array.from({ length: 20_000 }, () => entry) };
  const size = Buffer.byteLength(
    JSON.stringify({ draft: book, expectedUpdatedAt: new Date().toISOString() }),
  );
  assert.ok(size < DEFAULT_REQUEST_LIMITS.priceBook, `${formatBytes(size)}`);
});

test('Request limits: Calculate options with 100,000 PS Support entries and the settings fit', () => {
  const priceSupport = Array.from({ length: 100_000 }, (_, i) => ({
    priceId: 'PS' + String(i % 1000).padStart(6, '0'),
    productId: String(4711387000000 + i),
    support: '1500.00',
  }));
  const options = {
    sales: { sheet: 'Sales Report by Product', headerRow: 5, mapping: {} },
    configuration: settings(),
    priceSupport,
  };
  const size = Buffer.byteLength(JSON.stringify(options));
  assert.ok(size < DEFAULT_REQUEST_LIMITS.calculateOptions, `${formatBytes(size)}`);
});

test('Request limits: sizes read as KB and MB', () => {
  assert.equal(formatBytes(512), '512 bytes');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(100 * KB), '100 KB');
  assert.equal(formatBytes(10 * MB), '10 MB');
});

test('Request limits: each message says what was too large and what to do next', () => {
  const message = (kind: keyof RequestLimits) => tooLargeMessage(kind, DEFAULT_REQUEST_LIMITS);
  assert.equal(
    message('json'),
    'This request is too large (over 100 KB). Reload the page and try again.',
  );
  assert.equal(
    message('priceBook'),
    "This price book is too large to send (over 10 MB). Remove products it doesn't need, or move some to another price book, and try again.",
  );
  assert.equal(
    message('settingsExport'),
    "These settings are too large to export (over 1 MB). Remove payment methods, aliases or patterns you don't use, and export again.",
  );
  assert.equal(
    message('reportDownload'),
    'This report is too large to download (over 100 MB). Split the Sales Report into shorter date ranges and calculate each one.',
  );
  assert.equal(
    message('workbook'),
    'This workbook is larger than 10 MB. Save it as .xlsx, or split the Sales Report into shorter date ranges, and upload each part.',
  );
  assert.equal(
    tooLargeMessage('workbook', DEFAULT_REQUEST_LIMITS, 'settings'),
    'This workbook is larger than 10 MB. Import the file from Export settings, or a workbook with only the Configuration Settings worksheet.',
  );
  assert.equal(
    message('calculateOptions'),
    "The settings and PS Support sent with Calculate are too large (over 8 MB). Archive PS price books that are over, or remove settings you don't use, and calculate again.",
  );
});

test('Ordinary JSON: a body of exactly the default limit is read; one byte more is refused with 413', () =>
  withApp(SMALL, async (app) => {
    const auth = authorize(app, productHead);
    const calls: boolean[] = [];
    app.get(PricingService).setActive = async (_actor, _id, active) => {
      calls.push(active);
      return written;
    };
    const send = (bytes: number) =>
      sendJson(
        request(app.getHttpServer()).patch('/api/price-books/PS000001/active'),
        padded({ active: true }, bytes),
        auth,
      );
    await send(SMALL.json).expect(200);
    assert.deepEqual(calls, [true]);
    const refused = await send(SMALL.json + 1).expect(413);
    assert.equal(refused.body.message, tooLargeMessage('json', SMALL));
    assert.deepEqual(calls, [true], 'the refused request never reaches the service');
  }));

test('Price books: create, save and import each accept up to their own limit, above the default', () =>
  withApp(SMALL, async (app) => {
    const auth = authorize(app, productHead);
    const pricing = app.get(PricingService);
    const received: unknown[] = [];
    pricing.create = async (_actor, body) => (received.push(body), written);
    pricing.update = async (_actor, _id, body) => (received.push(body), written);
    pricing.importBook = async (_actor, fileName, book) => {
      received.push({ fileName, book });
      return { summary: {} as never, pricing: { books: [] } };
    };
    const server = app.getHttpServer();
    const routes: [string, () => request.Test, unknown, unknown][] = [
      ['create', () => request(server).post('/api/price-books'), draft, draft],
      ['save', () => request(server).put('/api/price-books/PS000001'), { draft }, draft],
      ['import', () => request(server).post('/api/price-books/import'), zenposImport, zenposImport],
    ];
    for (const [name, call, body, delivered] of routes) {
      received.length = 0;
      const ok = await sendJson(call(), padded(body, SMALL.priceBook), auth);
      assert.ok(ok.status === 200 || ok.status === 201, `${name}: ${ok.status} ${ok.text}`);
      assert.deepEqual(received, [delivered], `${name} receives the body`);
      const refused = await sendJson(call(), padded(body, SMALL.priceBook + 1), auth);
      assert.equal(refused.status, 413, name);
      assert.equal(refused.body.message, tooLargeMessage('priceBook', SMALL), name);
      assert.equal(received.length, 1, `${name}: the refused request never reaches the service`);
    }
  }));

test('Settings export accepts up to its own limit and still downloads the workbook', () =>
  withApp(SMALL, async (app) => {
    const auth = authorize(app);
    const send = (bytes: number) =>
      sendJson(
        request(app.getHttpServer()).post('/api/config/export'),
        padded(settings(), bytes),
        auth,
      )
        .buffer(true)
        .parse(binary);
    const ok = await send(SMALL.settingsExport).expect(201);
    assert.equal(ok.body.subarray(0, 2).toString(), 'PK', 'an xlsx file');
    const refused = await sendJson(
      request(app.getHttpServer()).post('/api/config/export'),
      padded(settings(), SMALL.settingsExport + 1),
      auth,
    ).expect(413);
    assert.equal(refused.body.message, tooLargeMessage('settingsExport', SMALL));
  }));

test('Report download: the normal flow works; exactly the limit is read, one byte more is 413', () =>
  withApp(SMALL, async (app) => {
    const auth = authorize(app);
    const calculated = await calculateFixture(app, auth);
    assert.equal(calculated.status, 201, JSON.stringify(calculated.body));
    const download = (text: string) =>
      sendJson(request(app.getHttpServer()).post('/api/excel/export'), text, auth)
        .buffer(true)
        .parse(binary);
    const normal = await download(JSON.stringify(calculated.body)).expect(201);
    assert.match(normal.headers['content-disposition'], /Sales_Bank_Rate_Deductions_/);
    await download(padded(calculated.body, SMALL.reportDownload)).expect(201);
    const refused = await sendJson(
      request(app.getHttpServer()).post('/api/excel/export'),
      padded(calculated.body, SMALL.reportDownload + 1),
      auth,
    ).expect(413);
    assert.equal(refused.body.message, tooLargeMessage('reportDownload', SMALL));
  }));

test('Calculate refuses a result that the download could not carry back', async () => {
  // The response that Calculate returns is exactly what the browser posts back to download.
  let size = 0;
  await withApp(SMALL, async (app) => {
    const calculated = await calculateFixture(app, authorize(app));
    size = Buffer.byteLength(JSON.stringify(calculated.body));
  });
  await withApp({ ...SMALL, reportDownload: size }, async (app) => {
    const calculated = await calculateFixture(app, authorize(app));
    assert.equal(calculated.status, 201, 'a result of exactly the limit is returned');
  });
  const smaller = { ...SMALL, reportDownload: size - 1 };
  await withApp(smaller, async (app) => {
    const calculated = await calculateFixture(app, authorize(app));
    assert.equal(calculated.status, 400);
    assert.equal(calculated.body.message, tooLargeMessage('reportDownload', smaller));
  });
});

test('Workbook uploads have their own limit, separate from the JSON limits', () => {
  const file = reportFixture();
  // The fixture is larger than every JSON limit in SMALL, so only the workbook limit can admit it.
  assert.ok(file.length > SMALL.json && file.length > SMALL.calculateOptions);
  const limits = { ...SMALL, workbook: file.length };
  return withApp(limits, async (app) => {
    const auth = authorize(app);
    const server = app.getHttpServer();
    await request(server)
      .post('/api/excel/preview')
      .set('Authorization', auth)
      .attach('file', file, 'sales.xlsx')
      .expect(201);
    const oneMore = Buffer.concat([file, Buffer.from([0])]);
    for (const [route, field, purpose] of [
      ['/api/excel/preview', 'file', 'sales'],
      ['/api/excel/calculate', 'sales', 'sales'],
      ['/api/config/import', 'file', 'settings'],
    ] as const) {
      const refused = await request(server)
        .post(route)
        .set('Authorization', auth)
        .attach(field, oneMore, 'sales.xlsx')
        .expect(413);
      assert.equal(refused.body.message, tooLargeMessage('workbook', limits, purpose), route);
    }
  });
});

test('Calculate options have their own limit: exactly the limit is read, one byte more is 413', () =>
  withApp(SMALL, async (app) => {
    const auth = authorize(app);
    const pad = (bytes: number) => (text: string) =>
      text + ' '.repeat(bytes - Buffer.byteLength(text));
    const ok = await calculateFixture(app, auth, pad(SMALL.calculateOptions));
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const refused = await calculateFixture(app, auth, pad(SMALL.calculateOptions + 1));
    assert.equal(refused.status, 413);
    assert.equal(refused.body.message, tooLargeMessage('calculateOptions', SMALL));
  }));

test('Calculate without settings says that the configuration is missing', () =>
  withApp(SMALL, async (app) => {
    const response = await calculateFixture(app, authorize(app), (text) =>
      JSON.stringify({ sales: JSON.parse(text).sales }),
    );
    assert.equal(response.status, 400);
    assert.match(response.body.message, /^Invalid configuration: /);
  }));

test('A request that is not allowed is refused before its body is read', () =>
  withApp(SMALL, async (app) => {
    const server = app.getHttpServer();
    const oversized = '{"result":"' + 'x'.repeat(SMALL.reportDownload) + '"}';
    // No session: refused as unauthenticated, not as too large or as invalid JSON.
    const anonymous = await sendJson(request(server).post('/api/excel/export'), oversized).expect(
      401,
    );
    assert.equal(anonymous.body.message, 'Sign in again to continue.');
    await sendJson(request(server).post('/api/excel/export'), '{"result":').expect(401);
    await request(server)
      .post('/api/excel/preview')
      .attach('file', Buffer.alloc(SMALL.workbook + 1), 'sales.xlsx')
      .expect(401);
    // Signed in without the permission: refused as forbidden.
    const forbidden = await sendJson(
      request(server).post('/api/excel/export'),
      oversized,
      authorize(app, productHead),
    ).expect(403);
    assert.equal(
      forbidden.body.message,
      'You do not have permission to use the bank rate calculator.',
    );
    await sendJson(
      request(server).put('/api/price-books/PS000001'),
      '{"draft":"' + 'x'.repeat(SMALL.priceBook) + '"}',
      authorize(app),
    ).expect(403);
  }));

test('Invalid JSON from a signed-in user is refused with a readable 400', () =>
  withApp(SMALL, async (app) => {
    const response = await sendJson(
      request(app.getHttpServer()).post('/api/config/export'),
      '{"paymentMethods":',
      authorize(app),
    ).expect(400);
    assert.match(String(response.headers['content-type']), /application\/json/);
    assert.equal(response.body.message, 'The request is not valid JSON.');
  }));

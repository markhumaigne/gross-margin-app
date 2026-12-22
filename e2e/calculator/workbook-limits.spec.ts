import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { test, expect, Download, Page } from '../fixtures';
import { signIn } from '../helpers';
import { REDUCED_REQUEST_LIMITS } from '../../backend/test/reduced-limits';
import { tooLargeMessage } from '../../backend/src/requests/request-limits';
import { tooMuchDataMessage } from '../../backend/src/workbooks/workbook-limits';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** A valid Sales Report with `rows` card sales of ₱1,000 at a cost of ₱800. */
function salesReport(name: string, rows: number) {
  const book = XLSX.utils.book_new();
  const sales = Array.from({ length: rows }, (_, i) => {
    const id = String(i + 1).padStart(6, '0');
    return [id, '2026-10-01', 'ASUS', id, 'Item', 1, 1000, 800, 0, 1000, 'BDO 3 MOS'];
  });
  const headers = [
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
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([headers, ...sales]), 'Sales Report');
  const buffer: Buffer = XLSX.write(book, { type: 'buffer', compression: true });
  return { name, mimeType: XLSX_TYPE, buffer };
}

/** Sends the calculator's requests to the API with the reduced limits (playwright.config.ts). */
const useReducedLimits = (page: Page) =>
  page.route(/\/api\/(excel|config)\//, (route) =>
    route.continue({ url: route.request().url().replace(':4300/', ':3101/') }),
  );

/** The names of the files the page saves from now on. */
function savedFiles(page: Page): string[] {
  const names: string[] = [];
  page.on('download', (download) => names.push(download.suggestedFilename()));
  return names;
}

async function contents(download: Download): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

const calculator = (page: Page) => ({
  upload: page.getByLabel('Upload Sales Report', { exact: true }),
  records: page.locator('.records-badge'),
  calculate: page.getByRole('button', { name: 'Calculate Bank Rate Deductions' }),
  download: page.getByRole('button', { name: /Download Calculated Excel Report/ }),
  importSettings: page.getByLabel('Import configuration workbook'),
  exportSettings: page.getByRole('button', { name: /Export settings/ }),
  imported: page.getByText('Configuration imported. Review the settings before calculating.'),
  alert: page.getByRole('alert'),
});

test('A Sales Report over a limit is refused with what to do; a shorter one then works to the end', async ({
  page,
}) => {
  await useReducedLimits(page);
  await signIn(page);
  const on = calculator(page);
  const saved = savedFiles(page);

  await on.upload.setInputFiles(salesReport('month.xlsx', 700));
  await expect(on.alert).toHaveText(tooMuchDataMessage('sales'));
  await expect(on.calculate).toBeDisabled();

  // Small enough to read, but its Excel report would not fit: refused before there is a download.
  await on.upload.setInputFiles(salesReport('week.xlsx', 100));
  await expect(on.records).toHaveText('100 records');
  await expect(on.alert).toHaveCount(0);
  await on.calculate.click();
  await expect(on.alert).toContainText(
    'Split the Sales Report into 2 shorter date ranges (about 50 rows each), then upload and calculate each one.',
  );
  await expect(on.download).toHaveCount(0);
  expect(saved).toEqual([]);

  await on.upload.setInputFiles(salesReport('day.xlsx', 5));
  await expect(on.records).toHaveText('5 records');
  await on.calculate.click();
  await expect(on.download).toBeEnabled();
  await expect(on.alert).toHaveCount(0);
  const downloaded = page.waitForEvent('download');
  await on.download.click();
  const report = await contents(await downloaded);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(report as never);
  expect(book.worksheets[0].rowCount).toBe(6);
  expect(book.worksheets[0].getCell('A2').value).toBe('000001');
  expect(book.worksheets[1].lastRow!.getCell('C').value).toBe(5000);
  await on.importSettings.setInputFiles({
    name: 'report.xlsx',
    mimeType: XLSX_TYPE,
    buffer: report,
  });
  await expect(on.imported).toBeVisible();
});

test('A settings workbook over a limit keeps the settings on screen; the exported one then imports', async ({
  page,
}) => {
  await useReducedLimits(page);
  await signIn(page);
  const on = calculator(page);
  await page.getByLabel('Search payment methods').fill('BDO 3 MOS');
  const rate = page.getByLabel('Rate percentage', { exact: true });
  await rate.fill('4.25');

  const large = salesReport('settings.xlsx', 5);
  large.buffer = Buffer.concat([large.buffer, Buffer.alloc(REDUCED_REQUEST_LIMITS.workbook)]);
  for (const [file, message] of [
    [large, tooLargeMessage('workbook', REDUCED_REQUEST_LIMITS, 'settings')],
    [salesReport('settings.xlsx', 700), tooMuchDataMessage('settings')],
  ] as const) {
    await on.importSettings.setInputFiles(file);
    await expect(on.alert).toContainText(message);
    await expect(rate).toHaveValue('4.25');
  }

  const downloaded = page.waitForEvent('download');
  await on.exportSettings.click();
  const exported = await contents(await downloaded);
  await rate.fill('9.00');
  await on.importSettings.setInputFiles({
    name: 'settings.xlsx',
    mimeType: XLSX_TYPE,
    buffer: exported,
  });
  await expect(on.imported).toBeVisible();
  await expect(on.alert).toHaveCount(0);
  await expect(rate).toHaveValue('4.25');
});

test('A download that is cut off saves no file, and works when tried again', async ({ page }) => {
  // Answers with the first part of a workbook, then drops the connection.
  const broken = createServer((request, response) => {
    request.resume().on('end', () => {
      response.writeHead(201, {
        'Content-Type': XLSX_TYPE,
        'Content-Disposition': 'attachment; filename="partial.xlsx"',
        'Content-Length': 20_000,
      });
      response.write(Buffer.alloc(5000), () => response.destroy());
    });
  });
  await new Promise<void>((resolve) => broken.listen(0, '127.0.0.1', resolve));
  const { port } = broken.address() as AddressInfo;
  try {
    await signIn(page);
    const on = calculator(page);
    const saved = savedFiles(page);
    await on.upload.setInputFiles(salesReport('day.xlsx', 5));
    await on.calculate.click();
    for (const [button, path, name] of [
      [on.download, '**/api/excel/export', /^Sales_Bank_Rate_Deductions_.*\.xlsx$/],
      [on.exportSettings, '**/api/config/export', /^Bank_Rate_Configuration\.xlsx$/],
    ] as const) {
      saved.length = 0;
      // From here on the page's events carry the stand-in's address.
      const standIn = `http://127.0.0.1:${port}${path.slice(2)}`;
      await page.route(path, (route) => route.continue({ url: standIn }));
      const answered = page.waitForResponse(standIn);
      const cutOff = page.waitForEvent('requestfailed', (r) => r.url() === standIn);
      await button.click();
      expect((await answered).status(), 'the start of the file arrives').toBe(201);
      await cutOff;
      await expect(on.alert).toBeVisible();
      await expect(button).toBeEnabled();
      expect(saved).toEqual([]);

      await page.unroute(path);
      const downloaded = page.waitForEvent('download');
      await button.click();
      const file = await contents(await downloaded);
      await new ExcelJS.Workbook().xlsx.load(file as never);
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatch(name);
      await expect(on.alert).toHaveCount(0);
    }
  } finally {
    broken.close();
  }
});

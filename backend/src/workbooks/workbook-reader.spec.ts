import assert from 'node:assert/strict';
import { PayloadTooLargeException } from '@nestjs/common';
import * as XLSX from 'xlsx';
import { strToU8, zipSync } from 'fflate';
import { test } from '../../../shared/testing/harness';
import { reportFixture, upload, workbook } from '../../test/helpers';
import { ConfigService } from '../calculator/config/config.service';
import { ExcelExportService } from '../calculator/excel/excel-export.service';
import { ExcelService } from '../calculator/excel/excel.service';
import {
  MEMORY_COST,
  tooMuchDataMessage,
  WorkbookLimits,
  workbookLimitsFor,
  WorkbookTooLargeError,
} from './workbook-limits';
import { readParts, readXlsx, WorkbookPart } from './workbook-reader';

const MB = 1024 * 1024;
const ROOMY = workbookLimitsFor(1024 * MB);
const limits = (values: Partial<WorkbookLimits>): WorkbookLimits => ({ ...ROOMY, ...values });

/** A workbook part that yields `chunks` and records how far it was read and whether it was released. */
function mockPart(name: string, chunks: Uint8Array[]) {
  const seen = { opened: 0, chunks: 0, released: 0 };
  const part: WorkbookPart = {
    name,
    *read() {
      seen.opened++;
      try {
        for (const chunk of chunks) {
          seen.chunks++;
          yield chunk;
        }
      } finally {
        seen.released++;
      }
    },
  };
  return { part, seen };
}
const hundredBytes = (count: number) => Array.from({ length: count }, () => new Uint8Array(100));

/** The same .xlsx with every declared expanded size replaced, as a damaged or crafted file has. */
function declaring(file: Uint8Array, size: number): Buffer {
  const b = Buffer.from(file);
  for (let i = 0; i < b.length - 4; i++) {
    if (b.readUInt32LE(i) === 0x04034b50) b.writeUInt32LE(size, i + 22);
    if (b.readUInt32LE(i) === 0x02014b50) b.writeUInt32LE(size, i + 24);
  }
  return b;
}

/** The refusal of `run`, checked to be a 413. */
function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof PayloadTooLargeException, String(error));
    return error.message;
  }
  return assert.fail('Expected a refusal.');
}

test('Workbook budget: reading stops at the byte limit and releases the part being read', () => {
  const first = mockPart('first.xml', hundredBytes(10));
  const second = mockPart('second.xml', hundredBytes(10));
  assert.throws(
    () => readParts([first.part, second.part], limits({ expandedBytes: 250 })),
    WorkbookTooLargeError,
  );
  assert.deepEqual(
    first.seen,
    { opened: 1, chunks: 3, released: 1 },
    'the third chunk is over 250',
  );
  assert.deepEqual(second.seen, { opened: 0, chunks: 0, released: 0 }, 'never opened');
});

test('Workbook budget: the limit covers all parts together, and exactly the limit is read', () => {
  const read = (expandedBytes: number) => {
    const parts = [mockPart('a.xml', hundredBytes(2)), mockPart('b.xml', hundredBytes(1))];
    const result = () =>
      readParts(
        parts.map((p) => p.part),
        limits({ expandedBytes }),
      );
    return { result, parts };
  };
  const fits = read(300);
  assert.deepEqual(
    Object.entries(fits.result()).map(([name, bytes]) => [name, bytes.length]),
    [
      ['a.xml', 200],
      ['b.xml', 100],
    ],
  );
  assert.deepEqual(
    fits.parts.map((p) => p.seen.released),
    [1, 1],
  );
  const over = read(299);
  assert.throws(over.result, WorkbookTooLargeError);
  assert.deepEqual(
    over.parts.map((p) => p.seen.released),
    [1, 1],
  );
});

test('Workbook budget: many small elements reach the memory limit long before the byte limit', () => {
  const chunk = strToU8('<c r="A1"><v>1</v></c>'); // two elements; closing tags are not counted
  const cost = chunk.length + 2 * MEMORY_COST.xmlElement;
  const { part, seen } = mockPart('sheet.xml', Array(100).fill(chunk));
  assert.throws(() => readParts([part], limits({ memory: cost * 10 })), WorkbookTooLargeError);
  assert.deepEqual(seen, { opened: 1, chunks: 11, released: 1 });
});

test('Workbook budget: follows the heap the API has, with 100 MB expanded as the most', () => {
  assert.equal(workbookLimitsFor(402 * MB).memory, 338 * MB, 'the default 768 MB container');
  assert.equal(workbookLimitsFor(4288 * MB).memory, 4224 * MB, 'a developer machine');
  assert.equal(
    workbookLimitsFor(80 * MB).memory,
    64 * MB,
    'never less than a small workbook needs',
  );
  for (const heap of [80, 402, 4288])
    assert.equal(workbookLimitsFor(heap * MB).expandedBytes, 100 * MB);
});

test('Actual expanded bytes are counted, whatever sizes the ZIP headers declare', () => {
  const file = zipSync({ 'xl/padding.xml': new Uint8Array(3 * MB) });
  assert.ok(file.length < 10_000, 'a tiny upload');
  for (const declared of [0, 1, 3 * MB]) {
    const crafted = declaring(file, declared);
    assert.throws(
      () => readXlsx(crafted, limits({ expandedBytes: 3 * MB - 1 })),
      WorkbookTooLargeError,
      `declaring ${declared}`,
    );
    assert.ok(readXlsx(crafted, limits({ expandedBytes: 3 * MB })).length > 3 * MB);
  }
});

test('Entries are limited, and only the XML parts are expanded', () => {
  const file = Buffer.from(
    zipSync({
      'xl/workbook.xml': strToU8('<workbook/>'),
      'xl/media/photo.png': new Uint8Array(5 * MB),
      'xl/vbaProject.bin': new Uint8Array(5 * MB),
    }),
  );
  assert.ok(readXlsx(file, limits({ expandedBytes: 100 })).length < 1000);
  assert.throws(() => readXlsx(file, limits({ zipEntries: 2 })), WorkbookTooLargeError);
});

test('A damaged .xlsx is refused with what to do, not with a reader error', () => {
  const book = XLSX.read(reportFixture(), { type: 'buffer' });
  const good: Buffer = XLSX.write(book, { type: 'buffer', compression: true });
  assert.equal(new ExcelService().preview(upload(good)).sheets[0].recordCount, 2);
  const cut = good.subarray(0, good.length - 40);
  const scrambled = Buffer.from(good);
  scrambled[30 + scrambled.readUInt16LE(26)] = 0xff; // the first part starts with an impossible block
  for (const file of [cut, scrambled, Buffer.from('PK\x03\x04')])
    assert.throws(
      () => new ExcelService().preview(upload(file)),
      /Cannot read workbook: the file is damaged\. Open it in Excel, save it again/,
    );
});

test('SheetJS reads the same workbook from the counted parts as from the original file', async () => {
  const config = new ConfigService();
  const settings = await new ExcelExportService(config, new ExcelService()).configuration(
    config.defaults(),
  );
  const options = { type: 'buffer', cellText: true, cellNF: true, cellFormula: true } as const;
  for (const file of [reportFixture(), settings]) {
    const direct = XLSX.read(file, options);
    const counted = XLSX.read(readXlsx(file, ROOMY), options);
    assert.deepEqual(counted.SheetNames, direct.SheetNames);
    assert.deepEqual(counted.Sheets, direct.Sheets);
    assert.deepEqual(counted.Workbook, direct.Workbook);
  }
});

test('Another format renamed to .xlsx is not read', () => {
  const book = XLSX.read(reportFixture(), { type: 'buffer' });
  for (const bookType of ['xlsb', 'ods'] as const)
    assert.throws(
      () => new ExcelService().preview(upload(XLSX.write(book, { type: 'buffer', bookType }))),
      /Cannot read workbook/,
      bookType,
    );
});

test('Sales reports and settings workbooks have the same budget, each with its own guidance', () => {
  const excel = new ExcelService(limits({ expandedBytes: 1000 }));
  const settings = new ExcelExportService(new ConfigService(), excel);
  assert.equal(
    refusal(() => excel.preview(upload(reportFixture()))),
    "This workbook holds more data than the server can process at once. Split the Sales Report into shorter date ranges, for example half the dates in each file, remove worksheets and columns you don't need, and upload each part.",
  );
  assert.equal(
    refusal(() => settings.import(upload(reportFixture()))),
    'This workbook holds more data than the server can process at once. Import the file from Export settings, or a workbook with only the Configuration Settings worksheet.',
  );
});

test('An .xls is limited by its size, and the guidance is to save it as .xlsx', () => {
  const book = XLSX.read(reportFixture(), { type: 'buffer' });
  const xls: Buffer = XLSX.write(book, { type: 'buffer', bookType: 'biff8' });
  const memory = xls.length * MEMORY_COST.xlsByte;
  const read = (values: Partial<WorkbookLimits>) =>
    new ExcelService(limits(values)).preview(upload(xls, 'sales.xls'));
  assert.equal(read({ memory }).sheets[0].recordCount, 2);
  assert.equal(
    refusal(() => read({ memory: memory - 1 })),
    tooMuchDataMessage('sales', 'xls'),
  );
  assert.match(tooMuchDataMessage('sales', 'xls'), /Save it as \.xlsx, which needs less memory/);
});

test('Too many rows or columns says which worksheet and how to fix it', () => {
  const rows = workbook({ Sales: Array.from({ length: 50_002 }, (_, i) => [i]) });
  assert.equal(
    refusal(() => new ExcelService().preview(upload(rows))),
    'The worksheet "Sales" has more than 50,000 rows. Split the Sales Report into shorter date ranges and upload each part. If the rows after your data are empty, delete them and save the workbook again.',
  );
  const columns = workbook({ Sales: [Array.from({ length: 201 }, (_, i) => 'c' + i)] });
  assert.equal(
    refusal(() => new ExcelService().preview(upload(columns))),
    'The worksheet "Sales" has more than 200 columns. Delete the columns you don\'t need and upload it again.',
  );
});

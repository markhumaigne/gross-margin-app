import assert from 'node:assert/strict';
import { expectOk, test } from '../../../../../shared/testing/harness';
import { parseZenposPriceBook } from '../../../../../shared/price-books/zenpos-price-book';
import {
  buildSamplePriceBookWorkbook,
  SAMPLE_PRICE_BOOK_FILE_NAME,
} from './sample-price-book-file';
import { readSpreadsheet } from '../calculator/read-spreadsheet';

test('the sample price book file parses', async () => {
  const rows = await readSpreadsheet(
    new File([await buildSamplePriceBookWorkbook()], SAMPLE_PRICE_BOOK_FILE_NAME),
  );
  const book = expectOk(parseZenposPriceBook(rows));
  assert.equal(book.priceId, 'PS000015');
  assert.equal(book.name, 'Demo Headset Promo');
  assert.deepEqual(book.period, { start: '2026-11-01', end: '2026-11-30' });
  assert.deepEqual(
    book.products.map((p) => [p.productId, p.netPrice, p.cost]),
    [
      ['4800000600016', 2795, 1960],
      ['4800000600023', 1995, 1500],
      ['0480000060003', 1495, 1100],
    ],
  );
});

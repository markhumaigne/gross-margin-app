import assert from 'node:assert/strict';
import { test } from '../../../../../shared/testing/harness';
import { SEED_PRICE_BOOKS } from '../../../../../shared/price-books/seed';
import { archiveNotice } from './archive-notice';

const book = SEED_PRICE_BOOKS[1];
const archived = { ...book, archivedAt: '2026-12-07T02:00:00.000Z', archivedBy: 'Demo Head' };

test('archiving says where the book went and what stops', () => {
  assert.equal(
    archiveNotice(book, archived),
    'PL000030 archived. It is hidden from the list and the calculator ignores it. ' +
      'Choose Archived in the status filter to restore it.',
  );
});

test('restoring says when the name had to change', () => {
  assert.equal(archiveNotice(archived, book), 'PL000030 restored.');
  assert.equal(
    archiveNotice(archived, { ...book, name: 'November Monitor Sale (PL000030)' }),
    'PL000030 restored. Another price book has its old name, so it is now ' +
      '"November Monitor Sale (PL000030)".',
  );
});

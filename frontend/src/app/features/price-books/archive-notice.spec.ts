import assert from 'node:assert/strict';
import { test } from '../../../../../shared/testing/harness';
import { SEED_PRICE_BOOKS } from '../../../../../shared/price-books/seed';
import { archiveNotice, archiveQuestion } from './archive-notice';

const book = SEED_PRICE_BOOKS[1];
const archived = {
  ...book,
  active: false,
  archivedAt: '2026-12-07T02:00:00.000Z',
  archivedBy: 'Demo Head',
};
const restored = { ...book, active: false };

test('archiving says the book was deactivated, where it went and what stops', () => {
  assert.equal(
    archiveNotice(book, archived),
    'PL000030 archived and deactivated. It is hidden from the list and the calculator ignores ' +
      'it. Open Archive in the sidebar to restore it.',
  );
});

test('restoring says the book is back inactive, and when the name had to change', () => {
  assert.equal(archiveNotice(archived, restored), 'PL000030 restored as inactive.');
  assert.equal(
    archiveNotice(archived, { ...restored, name: 'November Monitor Sale (PL000030)' }),
    'PL000030 restored as inactive. Another price book has its old name, so it is now ' +
      '"November Monitor Sale (PL000030)".',
  );
  // A book archived before archiving deactivated it comes back active.
  assert.equal(archiveNotice(archived, book), 'PL000030 restored.');
});

test('the archive question says the book will be deactivated', () => {
  assert.equal(
    archiveQuestion(book),
    'Archive PL000030 (November Monitor Sale)? It will be deactivated and hidden from the list, ' +
      'and the calculator will ignore its prices and Support.',
  );
});

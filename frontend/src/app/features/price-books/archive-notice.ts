import { isArchived, PriceBook } from '../../../../../shared/price-books/price-books';

type Book = Pick<PriceBook, 'id' | 'name' | 'active' | 'archivedAt'>;

/**
 * What the price book screens say after the Product Head or an Admin archives or restores a book:
 * that archiving deactivated it and where it went, that a restored book is back inactive, and the
 * new name if a restore had to add its Price ID.
 */
export function archiveNotice(before: Book, after: Book): string {
  if (isArchived(after))
    return (
      `${after.id} archived and deactivated. It is hidden from the list and the calculator ` +
      'ignores it. Open Archive in the sidebar to restore it.'
    );
  // Books archived before archiving deactivated them come back active.
  const restored = `${after.id} restored${after.active ? '' : ' as inactive'}.`;
  if (before.name === after.name) return restored;
  return `${restored} Another price book has its old name, so it is now "${after.name}".`;
}

/** The question asked before archiving: the book is deactivated and leaves the list. */
export function archiveQuestion(book: Pick<PriceBook, 'id' | 'name'>): string {
  return (
    `Archive ${book.id} (${book.name})? It will be deactivated and hidden from the list, and ` +
    'the calculator will ignore its prices and Support.'
  );
}

import { isArchived, PriceBook } from '../../../../../shared/price-books/price-books';

type Book = Pick<PriceBook, 'id' | 'name' | 'archivedAt'>;

/**
 * What the price book screens say after the Product Head or an Admin archives or restores a book:
 * where an archived book went, and the new name if a restore had to add its Price ID.
 */
export function archiveNotice(before: Book, after: Book): string {
  if (isArchived(after))
    return (
      `${after.id} archived. It is hidden from the list and the calculator ignores it. ` +
      'Choose Archived in the status filter to restore it.'
    );
  if (before.name === after.name) return `${after.id} restored.`;
  return (
    `${after.id} restored. Another price book has its old name, so it is now ` + `"${after.name}".`
  );
}

/** The question asked before archiving: the book leaves the list and the calculator. */
export function archiveQuestion(book: Pick<PriceBook, 'id' | 'name'>): string {
  return (
    `Archive ${book.id} (${book.name})? It will be hidden from the list, and the calculator ` +
    'will ignore its prices and Support until it is restored.'
  );
}

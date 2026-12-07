import { isLocked, PriceBook } from '../../../../../shared/price-books/price-books';

/** What the price book screens say after the Product Head or an Admin locks or unlocks a book. */
export function lockNotice(book: Pick<PriceBook, 'id' | 'lockedAt'>): string {
  return isLocked(book)
    ? `${book.id} locked. Nobody can change it until it is unlocked.`
    : `${book.id} unlocked. It can be edited again.`;
}

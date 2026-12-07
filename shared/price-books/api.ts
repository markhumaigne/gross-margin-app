import type { BookImportSummary } from './price-book-import';
import type { PriceBook, PriceBookDraft, PricingSnapshot } from './price-books';
import type { ZenposPriceBook } from './zenpos-price-book';

export interface SavePriceBookRequest {
  draft: PriceBookDraft;
  /** The `updatedAt` of the book when it was opened; a different stored value refuses the save. */
  expectedUpdatedAt?: string;
}

/** PATCH /api/price-books/:id/lock: true locks the book, false unlocks it. */
export interface SetLockedRequest {
  locked: boolean;
}

/** PATCH /api/price-books/:id/archive: true archives the book, false restores it. */
export interface SetArchivedRequest {
  archived: boolean;
}

export interface PriceBookWriteResponse {
  book: PriceBook;
  pricing: PricingSnapshot;
}

export interface PriceBookImportRequest {
  fileName: string;
  book: ZenposPriceBook;
}

export interface PriceBookImportResponse {
  summary: BookImportSummary;
  pricing: PricingSnapshot;
}

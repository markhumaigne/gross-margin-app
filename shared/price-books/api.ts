import type { BookImportSummary } from './price-book-import';
import type { PriceBook, PriceBookDraft, PricingSnapshot } from './price-books';
import type { ZenposPriceBook } from './zenpos-price-book';

export interface SavePriceBookRequest {
  draft: PriceBookDraft;
  /** The `updatedAt` of the book when it was opened; a different stored value refuses the save. */
  expectedUpdatedAt?: string;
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

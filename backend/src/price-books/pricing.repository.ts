import { Injectable } from '@nestjs/common';
import {
  normalizePriceId,
  PRICE_ID_PATTERN,
  PriceBook,
  PricingSnapshot,
} from '../../../shared/price-books/price-books';
import { bookFromRow, bookToRows } from '../database/mappers';
import { Db, PrismaService } from '../database/prisma.service';

/** Every entry in its place, as a whole book is read. */
const WITH_ENTRIES = { entries: { orderBy: { position: 'asc' } } } as const;

/** The Price ID something from a request's address may name, or null when it can't be one. */
function priceIdOf(text: string): string | null {
  const id = normalizePriceId(text);
  return PRICE_ID_PATTERN.test(id) ? id : null;
}

@Injectable()
export class PricingRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Books by id, entries by position. */
  async load(db: Db = this.prisma): Promise<PricingSnapshot> {
    const books = await db.priceBook.findMany({ orderBy: { id: 'asc' }, include: WITH_ENTRIES });
    return { books: books.map(bookFromRow) };
  }

  /** One book, without reading the others; null when none has this Price ID. */
  async find(priceId: string): Promise<PriceBook | null> {
    const id = priceIdOf(priceId);
    if (!id) return null;
    const book = await this.prisma.priceBook.findUnique({ where: { id }, include: WITH_ENTRIES });
    return book && bookFromRow(book);
  }

  /** Whether a price book has this Price ID, and since when it is archived; null when none has. */
  async findArchive(priceId: string): Promise<{ archivedAt: unknown } | null> {
    const id = priceIdOf(priceId);
    if (!id) return null;
    return this.prisma.priceBook.findUnique({ where: { id }, select: { archivedAt: true } });
  }

  /** Rewrites only the given books (entries replaced wholesale) and removes the deleted ones. */
  async write(db: Db, changes: { upserts: PriceBook[]; deletes: string[] }): Promise<void> {
    if (changes.deletes.length > 0)
      await db.priceBook.deleteMany({ where: { id: { in: changes.deletes } } });
    for (const book of changes.upserts) {
      const rows = bookToRows(book);
      const { id, ...data } = rows.book;
      await db.priceBook.upsert({ where: { id }, create: rows.book, update: data });
      await db.priceBookEntry.deleteMany({ where: { priceBookId: id } });
      await db.priceBookEntry.createMany({ data: rows.entries });
    }
  }
}

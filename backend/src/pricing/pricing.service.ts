import { BadRequestException, ConflictException, HttpException, Injectable } from '@nestjs/common';
import type { PriceBookImportResponse, PriceBookWriteResponse } from '../../../shared/api';
import type { ActivityAction } from '../../../shared/domain/activity';
import { todayInManila } from '../../../shared/domain/dates';
import { applyZenposPriceBook } from '../../../shared/domain/price-book-import';
import {
  deletePriceBook,
  duplicatePriceBook,
  normalizePriceId,
  PriceBook,
  PriceBookDraft,
  PricingSnapshot,
  savePriceBook,
  setPriceBookActive,
} from '../../../shared/domain/price-books';
import type { Result } from '../../../shared/domain/result';
import type { UserAccount } from '../../../shared/domain/user-accounts';
import type { ZenposPriceBook } from '../../../shared/domain/zenpos-price-book';
import { ActivityDraft, ActivityLogService, actorOf } from '../activity/activity-log.service';
import {
  bookLabel,
  bookSnapshot,
  count,
  describeBookEdit,
  describeImport,
} from '../activity/describe';
import { diffBooks } from '../database/mappers';
import { lock, PRICING_LOCK, TX_OPTIONS } from '../database/locks';
import { PrismaService } from '../database/prisma.service';
import { PricingRepository } from './pricing.repository';

type Change = Result<{ books: PriceBook[]; book: PriceBook | null; extra: unknown }>;
type Entry = Omit<ActivityDraft, 'actor'>;

/** What the log says when a price book action is refused. */
interface Refused {
  action: ActivityAction;
  targets: string[];
  summary: string;
}

const products = (book: PriceBook): string => `${count(book.entries.length)} products`;

@Injectable()
export class PricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingRepository,
    private readonly activity: ActivityLogService,
  ) {}

  snapshot(): Promise<PricingSnapshot> {
    return this.pricing.load();
  }

  async create(actor: UserAccount, draft: PriceBookDraft): Promise<PriceBookWriteResponse> {
    const id = draft.autoId ? '' : normalizePriceId(draft.id);
    const { book, pricing } = await this.write(
      actor,
      {
        action: 'price-book.created',
        targets: id ? [id] : [],
        summary: [id, draft.name.trim()].filter(Boolean).join(' · ') || 'New price book',
      },
      ({ books }) => {
        const result = savePriceBook(books, draft, null, actor.displayName, new Date());
        return result.ok ? { ok: true, value: { ...result.value, extra: null } } : result;
      },
      (_before, created) => [
        {
          action: 'price-book.created',
          targets: [created!.id],
          summary: `${bookLabel(created!)} · ${products(created!)}`,
          changes: bookSnapshot(created!, 'after'),
          details: { products: created!.entries.length },
        },
      ],
    );
    return { book: book as PriceBook, pricing };
  }

  async update(
    actor: UserAccount,
    id: string,
    draft: PriceBookDraft,
    expectedUpdatedAt?: string,
  ): Promise<PriceBookWriteResponse> {
    const { book, pricing } = await this.write(
      actor,
      { action: 'price-book.edited', targets: [id], summary: `Price book ${id}` },
      ({ books }) => {
        const stored = books.find((b) => b.id === id);
        if (stored && expectedUpdatedAt !== undefined && stored.updatedAt !== expectedUpdatedAt)
          throw new ConflictException(
            `Price book ${id} was changed by ${stored.updatedBy} after you opened it. ` +
              'Your changes were not saved. Open the price book again to see the latest version.',
          );
        const result = savePriceBook(books, draft, id, actor.displayName, new Date());
        return result.ok ? { ok: true, value: { ...result.value, extra: null } } : result;
      },
      (before, saved) => {
        const old = before.find((b) => b.id === id)!;
        return describeBookEdit(old, saved!).map(({ action, changes }) => ({
          action,
          targets: [id],
          summary: bookLabel(saved!),
          changes,
        }));
      },
    );
    return { book: book as PriceBook, pricing };
  }

  async duplicate(actor: UserAccount, id: string): Promise<PriceBookWriteResponse> {
    const { book, pricing } = await this.write(
      actor,
      { action: 'price-book.duplicated', targets: [id], summary: `Price book ${id}` },
      ({ books }) => {
        const result = duplicatePriceBook(books, id, actor.displayName, new Date());
        return result.ok ? { ok: true, value: { ...result.value, extra: null } } : result;
      },
      (before, copy) => {
        const source = before.find((b) => b.id === id)!;
        return [
          {
            action: 'price-book.duplicated',
            targets: [source.id, copy!.id],
            summary: `${bookLabel(source)} → ${bookLabel(copy!)} (inactive copy)`,
            changes: [
              { field: 'Price ID', before: source.id, after: copy!.id },
              { field: 'Name', before: source.name, after: copy!.name },
              { field: 'Status', before: source.active ? 'Active' : 'Inactive', after: 'Inactive' },
            ],
            details: { products: copy!.entries.length },
          },
        ];
      },
    );
    return { book: book as PriceBook, pricing };
  }

  async setActive(
    actor: UserAccount,
    id: string,
    active: boolean,
  ): Promise<PriceBookWriteResponse> {
    const action = active ? 'price-book.activated' : 'price-book.deactivated';
    const { book, pricing } = await this.write(
      actor,
      { action, targets: [id], summary: `Price book ${id}` },
      ({ books }) => {
        const result = setPriceBookActive(books, id, active, actor.displayName, new Date());
        if (!result.ok) return result;
        const changed = result.value.find((b) => b.id === id) as PriceBook;
        return { ok: true, value: { books: result.value, book: changed, extra: null } };
      },
      (before, changed) => {
        const old = before.find((b) => b.id === id)!;
        const status = (on: boolean) => (on ? 'Active' : 'Inactive');
        return [
          {
            action,
            targets: [id],
            summary: bookLabel(changed!),
            changes: [{ field: 'Status', before: status(old.active), after: status(active) }],
          },
        ];
      },
    );
    return { book: book as PriceBook, pricing };
  }

  async remove(actor: UserAccount, id: string): Promise<PricingSnapshot> {
    const { pricing } = await this.write(
      actor,
      { action: 'price-book.deleted', targets: [id], summary: `Price book ${id}` },
      ({ books }) => {
        const result = deletePriceBook(books, id);
        return result.ok
          ? { ok: true, value: { books: result.value, book: null, extra: null } }
          : result;
      },
      (before) => {
        const old = before.find((b) => b.id === id)!;
        return [
          {
            action: 'price-book.deleted',
            targets: [id],
            summary: `${bookLabel(old)} · ${products(old)}`,
            changes: bookSnapshot(old, 'before'),
            details: { products: old.entries.length },
          },
        ];
      },
    );
    return pricing;
  }

  async importBook(
    actor: UserAccount,
    fileName: string,
    parsed: ZenposPriceBook,
  ): Promise<PriceBookImportResponse> {
    const now = new Date();
    const { extra, pricing } = await this.write(
      actor,
      {
        action: 'price-book.imported',
        targets: [parsed.priceId, fileName],
        summary: `${fileName} → ${parsed.priceId}`,
      },
      ({ books }) => {
        const applied = applyZenposPriceBook(
          books,
          parsed,
          fileName,
          todayInManila(now),
          now,
          actor.displayName,
        );
        return {
          ok: true,
          value: { books: applied.books, book: applied.book, extra: applied.summary },
        };
      },
      (before, book, extra) => {
        const summary = extra as PriceBookImportResponse['summary'];
        const old = before.find((b) => b.id === book!.id);
        return [
          {
            action: 'price-book.imported',
            targets: [book!.id, fileName],
            summary:
              `${fileName} → ${bookLabel(book!)} · ${summary.created ? 'created' : 'updated'}, ` +
              products(book!),
            changes: describeImport(old, book!),
            details: {
              fileName,
              created: summary.created,
              rows: summary.products,
              added: summary.added,
              removed: summary.removed,
              pricesChanged: summary.pricesChanged,
              supportKept: summary.supportKept,
              skippedRows: summary.skippedRows,
            },
          },
        ];
      },
    );
    return { summary: extra as PriceBookImportResponse['summary'], pricing };
  }

  /**
   * Applies a domain change to the stored books under the pricing lock and writes its log entries
   * in the same transaction: if they cannot be saved, neither is the change. A refusal (domain rule
   * or a stale save) changes nothing and is logged on its own.
   */
  private async write(
    actor: UserAccount,
    refused: Refused,
    change: (snapshot: PricingSnapshot) => Change,
    describe: (before: PriceBook[], book: PriceBook | null, extra: unknown) => Entry[],
  ): Promise<{ book: PriceBook | null; extra: unknown; pricing: PricingSnapshot }> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lock(tx, PRICING_LOCK);
        const before = await this.pricing.load(tx);
        const result = change(before);
        if (!result.ok) throw new BadRequestException(result.error);
        await this.pricing.write(tx, diffBooks(before.books, result.value.books));
        const entries = describe(before.books, result.value.book, result.value.extra);
        await this.activity.record(
          entries.map((e) => ({ ...e, actor: actorOf(actor) })),
          tx,
        );
        return {
          book: result.value.book,
          extra: result.value.extra,
          pricing: await this.pricing.load(tx),
        };
      }, TX_OPTIONS);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() < 500)
        await this.activity.record({
          ...refused,
          actor: actorOf(actor),
          result: 'refused',
          reason: error.message,
        });
      throw error;
    }
  }
}

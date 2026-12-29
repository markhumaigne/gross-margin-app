import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  PriceBookImportResponse,
  PriceBookWriteResponse,
} from '../../../shared/price-books/api';
import type { ActivityAction } from '../../../shared/activity/activity';
import { todayInManila } from '../../../shared/common/dates';
import {
  booksVisibleTo,
  creatableTypes,
  hiddenReason,
  priceBookAccess,
  pricingAccess,
} from '../../../shared/price-books/price-access';
import { applyZenposPriceBook } from '../../../shared/price-books/price-book-import';
import {
  archivedPriceIdMessage,
  archivedReason,
  archivePriceBook,
  deletePriceBook,
  duplicatePriceBook,
  isArchived,
  lockedReason,
  normalizePriceId,
  PRICE_ID_PATTERN,
  PriceBook,
  PriceBookDraft,
  priceIdPrefix,
  priceIdUsedMessage,
  PricingSnapshot,
  restorePriceBook,
  savePriceBook,
  setPriceBookActive,
  setPriceBookLocked,
} from '../../../shared/price-books/price-books';
import { hasPermission, isProductStaff } from '../../../shared/accounts/roles';
import type { Result } from '../../../shared/common/result';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import type { ZenposPriceBook } from '../../../shared/price-books/zenpos-price-book';
import { AccountsRepository } from '../accounts/accounts.repository';
import { ActivityDraft, ActivityLogService, actorOf } from '../activity/activity-log.service';
import {
  bookLabel,
  bookSnapshot,
  count,
  describeArchive,
  describeBookEdit,
  describeImport,
  describeLock,
} from '../activity/describe';
import { DENIED_MESSAGES } from '../auth/permissions';
import { diffBooks } from '../database/mappers';
import { lock, PRICING_LOCK, TX_OPTIONS } from '../database/locks';
import { PrismaService } from '../database/prisma.service';
import {
  attemptEntry,
  HiddenPriceBookException,
  PRICE_BOOK_NOT_FOUND,
} from './price-book-attempts';
import { PricingRepository } from './pricing.repository';

type Change = Result<{ books: PriceBook[]; book: PriceBook | null; extra: unknown }>;
type Entry = Omit<ActivityDraft, 'actor'>;
/**
 * Refuses (by throwing) a change the actor's access does not allow, before anything changes. It is
 * given the actor's account and the stored books as read inside the transaction.
 */
type AccessCheck = (actor: UserAccount, books: readonly PriceBook[]) => void;

/**
 * A book outside someone's access answers exactly like one that does not exist. The sign-in guard
 * has already refused those (see AimedAtPriceBook); this catches access that changed since.
 */
const mayOpen =
  (id: string): AccessCheck =>
  (actor, books) => {
    const reason = hiddenReason(actor, id, findBook(books, id));
    if (reason) throw new HiddenPriceBookException(reason);
  };

/** Creating needs a type grant for the new book's type (a malformed ID is refused later). */
const mayCreate =
  (draft: PriceBookDraft): AccessCheck =>
  (actor) => {
    const id = draft.autoId ? '' : normalizePriceId(draft.id);
    if (!draft.autoId && !PRICE_ID_PATTERN.test(id)) return;
    const prefix = draft.autoId ? (draft.autoPrefix ?? 'PL') : priceIdPrefix(id);
    if (!creatableTypes(priceBookAccess(actor)).includes(prefix))
      throw new ForbiddenException(
        `You can't create ${prefix} price books. Ask your Product Head for access.`,
      );
  };

/** Imports are for the Product Head and Admins (route permission); everyone else is refused. */
const mayImport: AccessCheck = (actor) => {
  if (priceBookAccess(actor).kind !== 'all')
    throw new ForbiddenException('Only the Product Head or an Admin can import price books.');
};

/**
 * Locking and unlocking are for the Product Head and Admins (route permission). Checked again
 * here so a role changed while the request was on its way still applies.
 */
const mayLock =
  (id: string): AccessCheck =>
  (actor, books) => {
    if (!hasPermission(actor.role, 'price-book-lock'))
      throw new ForbiddenException(DENIED_MESSAGES['price-book-lock']);
    mayOpen(id)(actor, books);
  };

/**
 * Archiving, restoring and deleting are for the Product Head and Admins (route permission).
 * Checked again here so a role changed while the request was on its way still applies.
 */
const mayArchive =
  (id: string): AccessCheck =>
  (actor, books) => {
    if (!mayArchiveBooks(actor))
      throw new ForbiddenException(DENIED_MESSAGES['price-book-archive']);
    mayOpen(id)(actor, books);
  };

const mayArchiveBooks = (actor: UserAccount): boolean =>
  hasPermission(actor.role, 'price-book-archive');

const findBook = (books: readonly PriceBook[], id: string): PriceBook | undefined =>
  books.find((b) => b.id.toUpperCase() === id.trim().toUpperCase());

/**
 * An archived book can't be edited, activated, deactivated, duplicated or locked until it is
 * restored (409). Product Managers and Product Assistants never get this far: `mayOpen` answers
 * "not found", like for a book that does not exist.
 */
function refuseIfArchived(books: readonly PriceBook[], id: string): void {
  const reason = archivedReason(findBook(books, id));
  if (reason) throw new ConflictException(reason);
}

/**
 * A new or imported book can't take an archived book's Price ID. The Product Head and Admins are
 * told it is archived; anyone else is told it is used, as for any Price ID they can't see.
 */
function refuseArchivedPriceId(books: readonly PriceBook[], id: string, actor: UserAccount): void {
  if (!isArchived(findBook(books, id))) return;
  if (!mayArchiveBooks(actor)) throw new BadRequestException(priceIdUsedMessage(id));
  throw new ConflictException(archivedPriceIdMessage(id));
}

/**
 * A locked book can't be edited, activated, deactivated, duplicated, deleted or re-imported by
 * anyone until it is unlocked (409). Checked after access, so a book outside someone's access
 * still answers "not found" whether it is locked or not.
 */
function refuseIfLocked(books: readonly PriceBook[], id: string): void {
  const reason = lockedReason(findBook(books, id));
  if (reason) throw new ConflictException(reason);
}

/** What the log says when a price book action is refused. */
interface Refused {
  action: ActivityAction;
  targets: string[];
  summary: string;
  /** For a change to one book: how the log puts an attempt outside the actor's access. */
  tried?: string;
}

const products = (book: PriceBook): string => `${count(book.entries.length)} products`;

@Injectable()
export class PricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingRepository,
    private readonly activity: ActivityLogService,
    private readonly accounts: AccountsRepository,
  ) {}

  /**
   * The books the viewer may see (all for the calculator's roles, archived ones only for the
   * Product Head and Admins), and what they may do.
   */
  async snapshot(viewer: UserAccount): Promise<PricingSnapshot> {
    return this.view(viewer, await this.pricing.load());
  }

  /**
   * One book, for a page opened by its address. The sign-in guard has already refused, and logged,
   * a Price ID outside the viewer's access; opening a book adds no entry.
   */
  async open(viewer: UserAccount, id: string): Promise<PriceBook> {
    const stored = await this.pricing.find(id);
    const [book] = booksVisibleTo(viewer, stored ? [stored] : []);
    if (!book) throw new NotFoundException(PRICE_BOOK_NOT_FOUND);
    return book;
  }

  private view(viewer: UserAccount, snapshot: PricingSnapshot): PricingSnapshot {
    return {
      books: booksVisibleTo(viewer, snapshot.books),
      access: pricingAccess(viewer),
    };
  }

  async create(
    actor: UserAccount,
    draft: PriceBookDraft,
    ipAddress: string | null = null,
  ): Promise<PriceBookWriteResponse> {
    const id = draft.autoId ? '' : normalizePriceId(draft.id);
    const { book, pricing } = await this.write(
      actor,
      ipAddress,
      {
        action: 'price-book.created',
        targets: id ? [id] : [],
        summary: [id, draft.name.trim()].filter(Boolean).join(' · ') || 'New price book',
      },
      mayCreate(draft),
      ({ books }, current) => {
        if (id) refuseArchivedPriceId(books, id, current);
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
      true,
    );
    return { book: book as PriceBook, pricing };
  }

  async update(
    actor: UserAccount,
    id: string,
    draft: PriceBookDraft,
    expectedUpdatedAt?: string,
    ipAddress: string | null = null,
  ): Promise<PriceBookWriteResponse> {
    const { book, pricing } = await this.write(
      actor,
      ipAddress,
      { action: 'price-book.edited', targets: [id], summary: `Price book ${id}`, tried: 'Edit' },
      mayOpen(id),
      ({ books }) => {
        refuseIfArchived(books, id);
        refuseIfLocked(books, id);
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

  async duplicate(
    actor: UserAccount,
    id: string,
    ipAddress: string | null = null,
  ): Promise<PriceBookWriteResponse> {
    const { book, pricing } = await this.write(
      actor,
      ipAddress,
      {
        action: 'price-book.duplicated',
        targets: [id],
        summary: `Price book ${id}`,
        tried: 'Duplicate',
      },
      mayOpen(id),
      ({ books }) => {
        refuseIfArchived(books, id);
        refuseIfLocked(books, id);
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
      true,
    );
    return { book: book as PriceBook, pricing };
  }

  async setActive(
    actor: UserAccount,
    id: string,
    active: boolean,
    ipAddress: string | null = null,
  ): Promise<PriceBookWriteResponse> {
    const action = active ? 'price-book.activated' : 'price-book.deactivated';
    const { book, pricing } = await this.write(
      actor,
      ipAddress,
      {
        action,
        targets: [id],
        summary: `Price book ${id}`,
        tried: active ? 'Activate' : 'Deactivate',
      },
      mayOpen(id),
      ({ books }) => {
        refuseIfArchived(books, id);
        refuseIfLocked(books, id);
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

  /**
   * Locks or unlocks a book. Only the lock changes: an active promo stays active, so the
   * calculator keeps applying its prices and Support.
   */
  async setLocked(
    actor: UserAccount,
    id: string,
    locked: boolean,
    ipAddress: string | null = null,
  ): Promise<PriceBookWriteResponse> {
    const action = locked ? 'price-book.locked' : 'price-book.unlocked';
    const { book, pricing } = await this.write(
      actor,
      ipAddress,
      {
        action,
        targets: [id],
        summary: `Price book ${id}`,
        tried: locked ? 'Lock' : 'Unlock',
      },
      mayLock(id),
      ({ books }) => {
        refuseIfArchived(books, id);
        const result = setPriceBookLocked(books, id, locked, actor.displayName, new Date());
        if (!result.ok) return result;
        const changed = result.value.find((b) => b.id === id) as PriceBook;
        return { ok: true, value: { books: result.value, book: changed, extra: null } };
      },
      (before, changed) => {
        const old = before.find((b) => b.id === id)!;
        return [
          {
            action,
            targets: [id],
            summary: bookLabel(changed!),
            changes: describeLock(old, changed!),
            details: { status: changed!.active ? 'Active' : 'Inactive' },
          },
        ];
      },
    );
    return { book: book as PriceBook, pricing };
  }

  /**
   * Archives a book (a soft delete, which also deactivates it) or restores it (it comes back
   * inactive). Only the archive and the status change, and on a restore the name if another book
   * took it. An archived book is hidden from everyone but the Product Head and Admins, and the
   * calculator ignores it, price and Support alike. A locked book can't be archived.
   */
  async setArchived(
    actor: UserAccount,
    id: string,
    archived: boolean,
    ipAddress: string | null = null,
  ): Promise<PriceBookWriteResponse> {
    const action = archived ? 'price-book.archived' : 'price-book.restored';
    const { book, pricing } = await this.write(
      actor,
      ipAddress,
      {
        action,
        targets: [id],
        summary: `Price book ${id}`,
        tried: archived ? 'Archive' : 'Restore',
      },
      mayArchive(id),
      ({ books }) => {
        if (archived) refuseIfLocked(books, id);
        const result = archived
          ? archivePriceBook(books, id, actor.displayName, new Date())
          : restorePriceBook(books, id);
        if (!result.ok) return result;
        const changed = result.value.find((b) => b.id === id) as PriceBook;
        return { ok: true, value: { books: result.value, book: changed, extra: null } };
      },
      (before, changed) => {
        const old = before.find((b) => b.id === id)!;
        return [
          {
            action,
            targets: [id],
            summary: bookLabel(changed!),
            changes: describeArchive(old, changed!),
            details: { status: changed!.active ? 'Active' : 'Inactive' },
          },
        ];
      },
    );
    return { book: book as PriceBook, pricing };
  }

  /**
   * Deletes an archived book for good (a book that isn't archived is refused: archive it first).
   * Only the Product Head and Admins.
   */
  async remove(
    actor: UserAccount,
    id: string,
    ipAddress: string | null = null,
  ): Promise<PricingSnapshot> {
    const { pricing } = await this.write(
      actor,
      ipAddress,
      {
        action: 'price-book.deleted',
        targets: [id],
        summary: `Price book ${id}`,
        tried: 'Delete',
      },
      mayArchive(id),
      ({ books }) => {
        refuseIfLocked(books, id);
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
    ipAddress: string | null = null,
  ): Promise<PriceBookImportResponse> {
    const now = new Date();
    const { extra, pricing } = await this.write(
      actor,
      ipAddress,
      {
        action: 'price-book.imported',
        targets: [parsed.priceId, fileName],
        summary: `${fileName} → ${parsed.priceId}`,
      },
      mayImport,
      ({ books }) => {
        refuseIfLocked(books, parsed.priceId);
        // Only the Product Head and Admins import, so they are told the Price ID is archived.
        if (isArchived(findBook(books, parsed.priceId)))
          throw new ConflictException(archivedPriceIdMessage(parsed.priceId));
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
   * in the same transaction: if they cannot be saved, neither is the change. The actor's access is
   * read again inside the transaction (account changes take the same lock), so access revoked
   * after the request was authorized still applies. A Product Manager's or Product Assistant's new
   * book (`grantsNewBook`) joins their access. A refusal (access, domain rule or a stale save)
   * changes nothing and is logged on its own. The price book entries carry the visitor's address.
   */
  private async write(
    actor: UserAccount,
    ipAddress: string | null,
    refused: Refused,
    check: AccessCheck,
    /** Given the stored books and the actor's account as read inside the transaction. */
    change: (snapshot: PricingSnapshot, current: UserAccount) => Change,
    describe: (before: PriceBook[], book: PriceBook | null, extra: unknown) => Entry[],
    grantsNewBook = false,
  ): Promise<{ book: PriceBook | null; extra: unknown; pricing: PricingSnapshot }> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lock(tx, PRICING_LOCK);
        let current = (await this.accounts.findById(actor.id, tx)) ?? actor;
        const before = await this.pricing.load(tx);
        check(current, before.books);
        const result = change(before, current);
        if (!result.ok) throw new BadRequestException(result.error);
        await this.pricing.write(tx, diffBooks(before.books, result.value.books));
        const entries: Entry[] = describe(before.books, result.value.book, result.value.extra).map(
          (entry) => ({ ...entry, ipAddress }),
        );
        const book = result.value.book;
        if (grantsNewBook && book && isProductStaff(current.role)) {
          await this.accounts.addBookGrant(tx, current.id, book.id);
          entries.push({
            action: 'account.access-changed',
            targets: [current.username, book.id],
            summary: `Added ${book.id} to ${current.displayName}'s access (created by them)`,
            changes: [{ field: 'Price ID', item: current.username, before: null, after: book.id }],
          });
          current = (await this.accounts.findById(current.id, tx)) ?? current;
        }
        await this.activity.record(
          entries.map((e) => ({ ...e, actor: actorOf(actor) })),
          tx,
        );
        return {
          book,
          extra: result.value.extra,
          pricing: this.view(current, await this.pricing.load(tx)),
        };
      }, TX_OPTIONS);
    } catch (error) {
      const { tried, ...entry } = refused;
      if (error instanceof HiddenPriceBookException && tried)
        await this.activity.record(
          attemptEntry({
            actor: actorOf(actor),
            tried,
            priceId: entry.targets[0],
            hiddenReason: error.reason,
            ipAddress,
          }),
        );
      else if (error instanceof HttpException && error.getStatus() < 500)
        await this.activity.record({
          ...entry,
          actor: actorOf(actor),
          result: 'refused',
          reason: error.message,
          ipAddress,
        });
      throw error;
    }
  }
}

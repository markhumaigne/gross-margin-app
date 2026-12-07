import { isIsoDate } from '../common/dates';
import { productIdKey } from './manual-products';
import {
  entryFromDraft,
  entryToDraft,
  PriceBookEntry,
  PriceBookEntryDraft,
  validateEntryDraft,
} from './pricing';
import { fail, ok, Result } from '../common/result';
import type { PriceSupport } from '../calculator/models';
import type { PricingAccess } from './price-access';

export interface PriceBook {
  id: string;
  name: string;
  description: string;
  effectiveDate: string;
  expirationDate: string | null;
  active: boolean;
  entries: PriceBookEntry[];
  updatedAt: string;
  updatedBy: string;
  /**
   * When the Product Head or an Admin locked the book (ISO 8601), or null while it can be
   * changed. A locked book stays as it is, active or not, until one of them unlocks it.
   */
  lockedAt: string | null;
  /** The name of whoever locked it, as it was then; null while unlocked. */
  lockedBy: string | null;
  /**
   * When the Product Head or an Admin archived the book (ISO 8601), or null while it is in the
   * list. An archived book is kept with everything in it, but it shows only on the Archive page,
   * the calculator ignores it, and it can't change until it is restored.
   */
  archivedAt: string | null;
  /** The name of whoever archived it, as it was then; null while not archived. */
  archivedBy: string | null;
}

export interface PriceBookDraft {
  /** Create mode: true assigns the next number of `autoPrefix`; false uses `id`. Ignored when editing. */
  autoId: boolean;
  /** The type of an automatic Price ID; PL when absent. */
  autoPrefix?: PriceIdPrefix;
  id: string;
  name: string;
  description: string;
  effectiveDate: string;
  expirationDate: string;
  active: boolean;
  entries: PriceBookEntryDraft[];
}

export interface PriceBookErrors {
  id?: string;
  name?: string;
  effectiveDate?: string;
  expirationDate?: string;
  entries: Record<string, string[]>;
  form: string[];
}

/**
 * All, Active and Inactive (the Price books status filter) leave archived books out; Archived,
 * which the Archive page uses, shows only them.
 */
export type StatusFilter = 'all' | 'active' | 'inactive' | 'archived';

const NOT_FOUND = 'Price book not found.';

/**
 * POS price list IDs followed by 6 digits: PL (managed price), PS (external promotion with
 * supplier support) or PI (internal promotion without rebate).
 */
export const PRICE_ID_PATTERN = /^(PL|PS|PI)\d{6}$/;
export type PriceIdPrefix = 'PL' | 'PS' | 'PI';

export function priceIdPrefix(id: string): PriceIdPrefix {
  const prefix = id.trim().slice(0, 2).toUpperCase();
  return prefix === 'PS' || prefix === 'PI' ? prefix : 'PL';
}

/** Only external promotions (PS) carry supplier Support. */
export function isSupportBook(id: string): boolean {
  return /^PS/i.test(id.trim());
}

export function normalizePriceId(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim().toUpperCase();
}
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export const MAX_NAME_LENGTH = 80;

export function isArchived(book: Pick<PriceBook, 'archivedAt'> | null | undefined): boolean {
  return !!book?.archivedAt;
}

/**
 * Whether another book in the list already has this name. Archived books free up their names, so
 * they don't count.
 */
function nameTaken(books: readonly PriceBook[], name: string, exceptId: string | null): boolean {
  return books.some((b) => b.id !== exceptId && !isArchived(b) && sameName(b.name, name));
}

/**
 * The name a book can have: `name` itself, or with its Price ID added, as in
 * "Christmas Promo (PS000015)", when another book in the list has it. Trimmed to fit 80 characters.
 */
export function freeName(books: readonly PriceBook[], name: string, id: string): string {
  const base = name.slice(0, MAX_NAME_LENGTH);
  if (!nameTaken(books, base, id)) return base;
  const suffix = ` (${id})`;
  return base.slice(0, MAX_NAME_LENGTH - suffix.length) + suffix;
}

export function emptyDraft(today: string): PriceBookDraft {
  return {
    autoId: true,
    autoPrefix: 'PL',
    id: '',
    name: '',
    description: '',
    effectiveDate: today,
    expirationDate: '',
    active: true,
    entries: [],
  };
}

export function draftFromBook(book: PriceBook): PriceBookDraft {
  return {
    autoId: false,
    id: book.id,
    name: book.name,
    description: book.description,
    effectiveDate: book.effectiveDate,
    expirationDate: book.expirationDate ?? '',
    active: book.active,
    entries: book.entries.map(entryToDraft),
  };
}

export function validatePriceBook(
  draft: PriceBookDraft,
  books: readonly PriceBook[],
  editingId: string | null,
): PriceBookErrors {
  const errors: PriceBookErrors = { entries: Object.create(null), form: [] };
  if (editingId === null && !draft.autoId) {
    const id = normalizePriceId(draft.id);
    if (!PRICE_ID_PATTERN.test(id))
      errors.id = 'Price ID must be PL, PS or PI followed by 6 digits (e.g. PL000123).';
    else {
      const taken = books.find((b) => b.id.toUpperCase() === id);
      if (taken)
        errors.id = isArchived(taken) ? archivedPriceIdMessage(id) : priceIdUsedMessage(id);
    }
  }
  const name = draft.name.trim();
  if (!name) errors.name = 'Price book name is required.';
  else if (name.length > MAX_NAME_LENGTH) errors.name = 'Name must be 80 characters or fewer.';
  else if (nameTaken(books, name, editingId))
    errors.name = `A price book named "${name}" already exists.`;

  const effectiveValid = isIsoDate(draft.effectiveDate);
  if (!effectiveValid) errors.effectiveDate = 'Effective date is required.';
  if (draft.expirationDate.trim()) {
    if (!isIsoDate(draft.expirationDate))
      errors.expirationDate = 'Expiration date must be a valid date.';
    else if (effectiveValid && draft.expirationDate < draft.effectiveDate)
      errors.expirationDate = 'Expiration date cannot be before the effective date.';
  }

  const seen = new Set<string>();
  for (const entry of draft.entries) {
    if (seen.has(productIdKey(entry.productId))) {
      const message = `Product ${entry.productId} is listed more than once.`;
      if (!errors.form.includes(message)) errors.form.push(message);
      continue;
    }
    seen.add(productIdKey(entry.productId));
    const entryErrors = validateEntryDraft(entry, draft);
    if (entryErrors.length) errors.entries[entry.productId] = entryErrors;
  }
  return errors;
}

export function priceIdUsedMessage(id: string): string {
  return `Price ID ${id} is already used.`;
}

/**
 * Why a new or imported book can't take this Price ID. An archived book keeps its Price ID, so the
 * calculator never confuses old sales with a new promo.
 */
export function archivedPriceIdMessage(id: string): string {
  return `Price ID ${id} is archived. Restore it, or delete it for good, before using it again.`;
}

export function hasErrors(errors: PriceBookErrors): boolean {
  return (
    !!errors.id ||
    !!errors.name ||
    !!errors.effectiveDate ||
    !!errors.expirationDate ||
    errors.form.length > 0 ||
    Object.keys(errors.entries).length > 0
  );
}

export function nextPriceBookId(books: readonly PriceBook[], prefix: PriceIdPrefix = 'PL'): string {
  let max = 0;
  const used = new Set<string>();
  for (const b of books) {
    const match = /^(PL|PS|PI)(\d{6})$/.exec(b.id);
    if (match && match[1] === prefix) {
      max = Math.max(max, Number(match[2]));
      used.add(b.id);
    }
  }
  // A manually entered/imported high ID must not overflow the six-digit POS format.
  if (max === 999999) {
    for (let n = 1; n <= 999999; n++) {
      const id = prefix + String(n).padStart(6, '0');
      if (!used.has(id)) return id;
    }
    return '';
  }
  return prefix + String(max + 1).padStart(6, '0');
}

export function savePriceBook(
  books: readonly PriceBook[],
  draft: PriceBookDraft,
  editingId: string | null,
  actor: string,
  now: Date,
): Result<{ books: PriceBook[]; book: PriceBook }> {
  if (editingId !== null && !books.some((b) => b.id === editingId)) return fail(NOT_FOUND);
  if (hasErrors(validatePriceBook(draft, books, editingId)))
    return fail('Fix the highlighted fields before saving.');
  const id =
    editingId ??
    (draft.autoId ? nextPriceBookId(books, draft.autoPrefix ?? 'PL') : normalizePriceId(draft.id));
  if (!id) return fail('No automatic Price IDs are available. Enter an unused manual Price ID.');
  const stored = editingId === null ? undefined : books.find((b) => b.id === editingId);
  const book: PriceBook = {
    id,
    name: draft.name.trim(),
    description: draft.description.trim(),
    effectiveDate: draft.effectiveDate,
    expirationDate: draft.expirationDate.trim() ? draft.expirationDate : null,
    active: draft.active,
    entries: draft.entries
      .map(entryFromDraft)
      .map((e) => (isSupportBook(id) ? e : withoutSupport(e))),
    updatedAt: now.toISOString(),
    updatedBy: actor,
    // Saving never locks, unlocks, archives or restores; only their own functions do.
    lockedAt: stored?.lockedAt ?? null,
    lockedBy: stored?.lockedBy ?? null,
    archivedAt: stored?.archivedAt ?? null,
    archivedBy: stored?.archivedBy ?? null,
  };
  const next =
    editingId === null ? [...books, book] : books.map((b) => (b.id === editingId ? book : b));
  return ok({ books: next, book });
}

function withoutSupport(entry: PriceBookEntry): PriceBookEntry {
  const { support: _support, ...rest } = entry;
  return rest;
}

function copyName(books: readonly PriceBook[], name: string): string {
  for (let n = 1; ; n++) {
    // Trim the base so the copy still fits the 80-character name limit.
    const suffix = ` (copy${n === 1 ? '' : ' ' + n})`;
    const candidate = name.slice(0, MAX_NAME_LENGTH - suffix.length) + suffix;
    if (!nameTaken(books, candidate, null)) return candidate;
  }
}

export function duplicatePriceBook(
  books: readonly PriceBook[],
  id: string,
  actor: string,
  now: Date,
): Result<{ books: PriceBook[]; book: PriceBook }> {
  const source = books.find((b) => b.id === id);
  if (!source) return fail(NOT_FOUND);
  const nextId = nextPriceBookId(books, priceIdPrefix(source.id));
  if (!nextId) return fail('No automatic Price IDs are available.');
  const book: PriceBook = {
    ...source,
    id: nextId,
    name: copyName(books, source.name),
    active: false,
    entries: source.entries.map((e) => ({ ...e, manual: { ...e.manual } })),
    updatedAt: now.toISOString(),
    updatedBy: actor,
    lockedAt: null,
    lockedBy: null,
    archivedAt: null,
    archivedBy: null,
  };
  return ok({ books: [...books, book], book });
}

export function setPriceBookActive(
  books: readonly PriceBook[],
  id: string,
  active: boolean,
  actor: string,
  now: Date,
): Result<PriceBook[]> {
  if (!books.some((b) => b.id === id)) return fail(NOT_FOUND);
  return ok(
    books.map((b) =>
      b.id === id ? { ...b, active, updatedAt: now.toISOString(), updatedBy: actor } : b,
    ),
  );
}

/** Deletes a book for good. Only an archived book can be deleted: Delete is on the Archive page. */
export function deletePriceBook(books: readonly PriceBook[], id: string): Result<PriceBook[]> {
  const book = books.find((b) => b.id === id);
  if (!book) return fail(NOT_FOUND);
  if (!isArchived(book))
    return fail(`Price book ${id} is not archived. Archive it before deleting it for good.`);
  return ok(books.filter((b) => b.id !== id));
}

export function isLocked(book: Pick<PriceBook, 'lockedAt'> | null | undefined): boolean {
  return !!book?.lockedAt;
}

/**
 * Why a change to this book is refused, or null if it may change. Nobody may edit, activate,
 * deactivate, duplicate, delete or re-import a locked book, the Product Head and Admins
 * included: they unlock it first. Locking changes nothing else, so a locked promo that is active
 * stays active and the calculator keeps applying its prices and Support.
 */
export function lockedReason(
  book: Pick<PriceBook, 'id' | 'lockedAt' | 'lockedBy'> | null | undefined,
): string | null {
  if (!book || !isLocked(book)) return null;
  return (
    `Price book ${book.id} is locked by ${book.lockedBy}. ` +
    'Ask the Product Head or an Admin to unlock it first.'
  );
}

/**
 * Locks or unlocks one book, recording who did it and when. Its status, products, prices and
 * Support are left exactly as they are, and so is "Last updated".
 */
export function setPriceBookLocked(
  books: readonly PriceBook[],
  id: string,
  locked: boolean,
  actor: string,
  now: Date,
): Result<PriceBook[]> {
  const book = books.find((b) => b.id === id);
  if (!book) return fail(NOT_FOUND);
  if (isLocked(book) === locked)
    return fail(`Price book ${id} is already ${locked ? 'locked' : 'unlocked'}.`);
  return ok(
    books.map((b) =>
      b.id === id
        ? {
            ...b,
            lockedAt: locked ? now.toISOString() : null,
            lockedBy: locked ? actor : null,
          }
        : b,
    ),
  );
}

/**
 * Why a change to this book is refused while it is archived, or null if it isn't archived. An
 * archived book can't be edited, activated, deactivated, duplicated or locked; it can only be
 * restored or deleted for good.
 */
export function archivedReason(
  book: Pick<PriceBook, 'id' | 'archivedAt'> | null | undefined,
): string | null {
  if (!book || !isArchived(book)) return null;
  return `Price book ${book.id} is archived. Restore it first.`;
}

/**
 * Archives one book (a soft delete), recording who did it and when, and deactivates it. Everything
 * else stays as it is, "Last updated" included, so restoring brings the book back as it was, but
 * inactive.
 */
export function archivePriceBook(
  books: readonly PriceBook[],
  id: string,
  actor: string,
  now: Date,
): Result<PriceBook[]> {
  const book = books.find((b) => b.id === id);
  if (!book) return fail(NOT_FOUND);
  if (isArchived(book)) return fail(`Price book ${id} is already archived.`);
  return ok(
    books.map((b) =>
      b.id === id ? { ...b, active: false, archivedAt: now.toISOString(), archivedBy: actor } : b,
    ),
  );
}

/**
 * Restores an archived book with the products, prices and Support it had. Archiving deactivated
 * it, so it comes back inactive until someone activates it. If another
 * book took its name while it was archived, its Price ID is added to the name, the same way a
 * ZenPOS import handles a name that is taken.
 */
export function restorePriceBook(books: readonly PriceBook[], id: string): Result<PriceBook[]> {
  const book = books.find((b) => b.id === id);
  if (!book) return fail(NOT_FOUND);
  if (!isArchived(book)) return fail(`Price book ${id} is not archived.`);
  const name = freeName(books, book.name, id);
  return ok(
    books.map((b) => (b.id === id ? { ...b, name, archivedAt: null, archivedBy: null } : b)),
  );
}

export function filterPriceBooks(
  books: readonly PriceBook[],
  query: string,
  status: StatusFilter,
): PriceBook[] {
  const q = query.trim().toLowerCase();
  return books
    .filter((b) => isArchived(b) === (status === 'archived'))
    .filter((b) => status === 'all' || status === 'archived' || b.active === (status === 'active'))
    .filter(
      (b) =>
        !q ||
        b.id.toLowerCase().includes(q) ||
        b.name.toLowerCase().includes(q) ||
        b.description.toLowerCase().includes(q),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Products of one price book matching a search, in their original order. Every word of the query
 * must appear in the Product ID or the product name (ignoring case), so "arctis lavender" finds
 * "STEELSERIES ARCTIS NOVA 3P WIRELESS HEADSET LAVENDER". An empty query matches everything.
 */
export function filterEntries<T extends { productId: string; manual: { name: string } }>(
  entries: readonly T[],
  query: string,
): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...entries];
  return entries.filter((e) => {
    const text = `${e.productId} ${e.manual.name}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/**
 * Supplier Support sent with Calculate: every PS book (active or not, because sales made under an
 * ended promotion still earn support) and each of its products that has Support, in ₱ per unit.
 * Archived books are left out: a promo is archived because it was wrong or is over, so its
 * Support isn't claimed.
 */
export function supportList(books: readonly PriceBook[]): PriceSupport[] {
  return books
    .filter((b) => isSupportBook(b.id) && !isArchived(b))
    .flatMap((b) =>
      b.entries.flatMap((e) =>
        e.support === undefined
          ? []
          : [{ priceId: b.id, productId: e.productId, support: e.support.toFixed(2) }],
      ),
    );
}

/**
 * The stored price books, as the API returns them: only those the viewer may see, and what the
 * viewer may do with them.
 */
export interface PricingSnapshot {
  books: PriceBook[];
  access?: PricingAccess;
}

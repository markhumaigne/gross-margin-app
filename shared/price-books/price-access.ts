import { isArchived, PriceBook, PriceIdPrefix } from './price-books';
import { fail, ok, Result } from '../common/result';
import { hasPermission, isProductStaff, Role } from '../accounts/roles';
import type { UserAccount } from '../accounts/user-accounts';

/** The three Price ID types, in the order the screens list them. */
export const PRICE_TYPES: readonly PriceIdPrefix[] = ['PS', 'PI', 'PL'];

export const PRICE_TYPE_LABELS: Record<PriceIdPrefix, string> = {
  PS: 'External promotion with supplier support',
  PI: 'Internal promotion',
  PL: 'Managed price',
};

/**
 * What a Product Manager or Product Assistant may work on: every price book of the given types,
 * plus the listed Price IDs.
 */
export interface PriceAccess {
  types: PriceIdPrefix[];
  priceIds: string[];
}

export const NO_ACCESS: PriceAccess = { types: [], priceIds: [] };

/**
 * Which price books someone may see and change. Product Managers and Product Assistants get what
 * they were granted; every other role sees every book (Admins and the Product Head manage them
 * all, and the calculator matches sales against all of them).
 */
export type PriceBookAccess = { kind: 'all' } | ({ kind: 'granted' } & PriceAccess);

/** What the price book screens may offer the viewer; the API enforces the same rules. */
export interface PricingAccess {
  all: boolean;
  /** Types the viewer may create new price books in. */
  createTypes: PriceIdPrefix[];
  canImport: boolean;
  /** The Product Head and Admins lock and unlock price books; nobody else may. */
  canLock: boolean;
  /** The Product Head and Admins archive, restore and delete price books, and see archived ones. */
  canArchive: boolean;
}

type Holder = { role: Role; access: PriceAccess | null };

const prefixOf = (priceId: string): string => priceId.trim().slice(0, 2).toUpperCase();

export function priceBookAccess(user: Holder): PriceBookAccess {
  if (!isProductStaff(user.role)) return { kind: 'all' };
  const access = user.access ?? NO_ACCESS;
  return { kind: 'granted', types: [...access.types], priceIds: [...access.priceIds] };
}

export function canOpenPriceBook(access: PriceBookAccess, priceId: string): boolean {
  if (access.kind === 'all') return true;
  const id = priceId.trim().toUpperCase();
  return access.types.some((t) => t === prefixOf(id)) || access.priceIds.some((p) => p === id);
}

/**
 * Why a Product Manager or Product Assistant can't open a Price ID, or null when they can. `book`
 * is the stored price book with that Price ID, if there is one. This is for the activity log: the
 * person gets the same "Price book not found." for every reason.
 */
export function hiddenReason(
  user: Holder,
  priceId: string,
  book: { archivedAt: unknown } | null | undefined,
): string | null {
  const access = priceBookAccess(user);
  if (access.kind === 'all') return null;
  if (!book) return 'No price book has this Price ID.';
  if (!canOpenPriceBook(access, priceId))
    return 'The price book exists, but it is outside their access.';
  if (book.archivedAt)
    return 'The price book is archived, so only the Product Head and Admins can open it.';
  return null;
}

/** Creating a new book needs a type grant: a single Price ID grant only covers that book. */
export function creatableTypes(access: PriceBookAccess): PriceIdPrefix[] {
  return PRICE_TYPES.filter((t) => access.kind === 'all' || access.types.includes(t));
}

export function visiblePriceBooks<T extends { id: string }>(
  access: PriceBookAccess,
  books: readonly T[],
): T[] {
  return books.filter((b) => canOpenPriceBook(access, b.id));
}

export function pricingAccess(user: Holder): PricingAccess {
  const access = priceBookAccess(user);
  return {
    all: access.kind === 'all',
    createTypes: creatableTypes(access),
    canImport: hasPermission(user.role, 'price-book-import'),
    canLock: hasPermission(user.role, 'price-book-lock'),
    canArchive: hasPermission(user.role, 'price-book-archive'),
  };
}

/**
 * The books the API sends someone: those in their access, without the archived ones unless they
 * may archive and restore (the Product Head and Admins). Everyone else, the calculator's roles
 * included, never gets an archived book.
 */
export function booksVisibleTo(user: Holder, books: readonly PriceBook[]): PriceBook[] {
  const archived = hasPermission(user.role, 'price-book-archive');
  return visiblePriceBooks(priceBookAccess(user), books).filter((b) => archived || !isArchived(b));
}

/** Upper-case, without duplicates; types in PRICE_TYPES order, Price IDs sorted. */
export function normalizeAccess(access: PriceAccess): PriceAccess {
  const types = new Set(access.types.map((t) => t.trim().toUpperCase()));
  const priceIds = new Set(access.priceIds.map((id) => id.trim().toUpperCase()));
  return {
    types: PRICE_TYPES.filter((t) => types.has(t)),
    priceIds: [...priceIds].sort(),
  };
}

export function validateAccess(
  access: PriceAccess,
  existingPriceIds: readonly string[],
): Result<PriceAccess> {
  const known = new Set<string>(PRICE_TYPES);
  if (access.types.some((t) => !known.has(t.trim().toUpperCase())))
    return fail('Unknown Price ID type.');
  const normalized = normalizeAccess(access);
  const existing = new Set(existingPriceIds.map((id) => id.toUpperCase()));
  const missing = normalized.priceIds.find((id) => !existing.has(id));
  if (missing) return fail(`Price ID ${missing} does not exist.`);
  return ok(normalized);
}

/** "No access", "PS, PI", "PS + 2 Price IDs", "1 Price ID". */
export function describeAccess(access: PriceAccess | null): string {
  if (!access || (!access.types.length && !access.priceIds.length)) return 'No access';
  const ids = access.priceIds.length;
  const idText = ids ? `${ids} Price ID${ids === 1 ? '' : 's'}` : '';
  if (!access.types.length) return idText;
  return access.types.join(', ') + (ids ? ' + ' + idText : '');
}

/** The account fields access is read from, so callers can pass a whole UserAccount. */
export type AccessHolder = Pick<UserAccount, 'role' | 'access'>;

import type { ActivityAction, ActivityChange } from '../../../shared/activity/activity';
import { productIdKey } from '../../../shared/price-books/manual-products';
import type { PriceBook } from '../../../shared/price-books/price-books';
import type { PriceBookEntry } from '../../../shared/price-books/pricing';
import { ROLE_LABELS } from '../../../shared/accounts/roles';
import { accountStatus, UserAccount } from '../../../shared/accounts/user-accounts';

const PESO = new Intl.NumberFormat('en-PH', {
  style: 'currency',
  currency: 'PHP',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const COUNT = new Intl.NumberFormat('en-PH');

/** e.g. 2795 -> "₱2,795.00"; null and undefined stay absent. */
export function peso(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? PESO.format(number) : String(value);
}

export const count = (value: number): string => COUNT.format(value);

const text = (value: string | null | undefined): string | null =>
  value === null || value === undefined || value === '' ? null : value;
const quantity = (value: number | null): string | null => (value === null ? null : String(value));
const percent = (value: number): string => value.toFixed(2) + '%';
const status = (active: boolean): string => (active ? 'Active' : 'Inactive');

type Field<T> = readonly [label: string, read: (value: T) => string | null];

const BOOK_FIELDS: readonly Field<PriceBook>[] = [
  ['Name', (b) => text(b.name)],
  ['Description', (b) => text(b.description)],
  ['Effective date', (b) => b.effectiveDate],
  ['Expiration date', (b) => b.expirationDate],
];

const PRICE_FIELDS: readonly Field<PriceBookEntry>[] = [
  ['Master List Price', (e) => peso(e.manual.masterListPrice)],
  ['Unit Price', (e) => peso(e.manual.unitPrice)],
  ['Disc %', (e) => percent(e.manual.discountPercent)],
  ['Discount', (e) => peso(e.manual.discount)],
  ['Net Price', (e) => peso(e.manual.netPrice)],
  ['Cost', (e) => peso(e.manual.cost)],
  // Saving and importing set the updated price to the Net Price and clear the promo price, so
  // these only show values that differ from it (books saved before that rule).
  ['Updated price', (e) => (e.updatedPrice === e.manual.netPrice ? null : peso(e.updatedPrice))],
  ['Promo price', (e) => peso(e.promoPrice)],
];

const SUPPORT_FIELD: Field<PriceBookEntry> = ['Support', (e) => peso(e.support)];

const DETAIL_FIELDS: readonly Field<PriceBookEntry>[] = [
  ['Product name', (e) => text(e.manual.name)],
  ['Qty', (e) => quantity(e.manual.qty)],
  ['to Qty', (e) => quantity(e.manual.toQty)],
  ['Unit', (e) => text(e.manual.unit)],
  ['Effective start', (e) => e.effectiveStart],
  ['Effective end', (e) => e.effectiveEnd],
  ['Memo', (e) => text(e.memo)],
];

function compare<T>(
  fields: readonly Field<T>[],
  before: T,
  after: T,
  item?: string,
): ActivityChange[] {
  const changes: ActivityChange[] = [];
  for (const [field, read] of fields) {
    const was = read(before);
    const now = read(after);
    if (was !== now) changes.push({ field, ...(item ? { item } : {}), before: was, after: now });
  }
  return changes;
}

/** "Name · ₱1,234.00", the way an added or removed product is shown. */
const productLabel = (e: PriceBookEntry): string =>
  [text(e.manual.name), peso(e.manual.netPrice)].filter(Boolean).join(' · ');

const added = (e: PriceBookEntry): ActivityChange => ({
  field: 'Product',
  item: e.productId,
  before: null,
  after: productLabel(e),
});
const removed = (e: PriceBookEntry): ActivityChange => ({
  field: 'Product',
  item: e.productId,
  before: productLabel(e),
  after: null,
});

/** "PS000015 · Holiday Promo" */
export const bookLabel = (book: Pick<PriceBook, 'id' | 'name'>): string =>
  `${book.id} · ${book.name}`;

/** Every value of a book, as it is after a create (or before a delete, with `side` 'before'). */
export function bookSnapshot(book: PriceBook, side: 'before' | 'after'): ActivityChange[] {
  const value = (v: string | null) =>
    side === 'after' ? { before: null, after: v } : { before: v, after: null };
  return [
    ...BOOK_FIELDS.map(([field, read]) => ({ field, ...value(read(book)) })),
    { field: 'Status', ...value(status(book.active)) },
    ...book.entries.map(side === 'after' ? added : removed),
  ];
}

/** The log entries one edit of a price book produces, one per kind of change. */
export function describeBookEdit(
  before: PriceBook,
  after: PriceBook,
): { action: ActivityAction; changes: ActivityChange[] }[] {
  const details = compare(BOOK_FIELDS, before, after);
  const prices: ActivityChange[] = [];
  const support: ActivityChange[] = [];
  const kept = new Map(before.entries.map((e) => [productIdKey(e.productId), e]));
  const productsAdded: ActivityChange[] = [];
  for (const entry of after.entries) {
    const key = productIdKey(entry.productId);
    const old = kept.get(key);
    if (!old) {
      productsAdded.push(added(entry));
      continue;
    }
    kept.delete(key);
    details.push(...compare(DETAIL_FIELDS, old, entry, entry.productId));
    prices.push(...compare(PRICE_FIELDS, old, entry, entry.productId));
    support.push(...compare([SUPPORT_FIELD], old, entry, entry.productId));
  }
  const productsRemoved = [...kept.values()].map(removed);

  const entries: { action: ActivityAction; changes: ActivityChange[] }[] = [];
  if (details.length) entries.push({ action: 'price-book.edited', changes: details });
  if (productsAdded.length)
    entries.push({ action: 'price-book.products-added', changes: productsAdded });
  if (productsRemoved.length)
    entries.push({ action: 'price-book.products-removed', changes: productsRemoved });
  if (prices.length) entries.push({ action: 'price-book.prices-changed', changes: prices });
  if (support.length) entries.push({ action: 'price-book.support-changed', changes: support });
  if (before.active !== after.active)
    entries.push({
      action: after.active ? 'price-book.activated' : 'price-book.deactivated',
      changes: [{ field: 'Status', before: status(before.active), after: status(after.active) }],
    });
  // Saving without changing anything is still recorded.
  return entries.length ? entries : [{ action: 'price-book.edited', changes: [] }];
}

const lockState = (book: Pick<PriceBook, 'lockedAt'>): string =>
  book.lockedAt ? 'Locked' : 'Unlocked';

/** A lock or unlock: the lock itself, and whose lock it is before and after. */
export function describeLock(before: PriceBook, after: PriceBook): ActivityChange[] {
  return [
    { field: 'Lock', before: lockState(before), after: lockState(after) },
    { field: 'Locked by', before: before.lockedBy, after: after.lockedBy },
  ];
}

const archiveState = (book: Pick<PriceBook, 'archivedAt'>): string =>
  book.archivedAt ? 'Archived' : 'Not archived';

/**
 * An archive or a restore: the archive itself, whose archive it is before and after, the status
 * when archiving deactivated an active book, and the name if a restore had to add the Price ID
 * because another book took it.
 */
export function describeArchive(before: PriceBook, after: PriceBook): ActivityChange[] {
  return [
    { field: 'Archive', before: archiveState(before), after: archiveState(after) },
    { field: 'Archived by', before: before.archivedBy, after: after.archivedBy },
    ...(before.active === after.active
      ? []
      : [{ field: 'Status', before: status(before.active), after: status(after.active) }]),
    ...(before.name === after.name
      ? []
      : [{ field: 'Name', before: before.name, after: after.name }]),
  ];
}

/** All before/after values of an import, in one list. */
export function describeImport(before: PriceBook | undefined, after: PriceBook): ActivityChange[] {
  if (!before) return bookSnapshot(after, 'after');
  return describeBookEdit(before, after).flatMap((e) => e.changes);
}

/** "productteam (Demo Product Head)" */
export const accountLabel = (user: Pick<UserAccount, 'username' | 'displayName'>): string =>
  `${user.username} (${user.displayName})`;

const STATUS_LABELS = { active: 'Active', inactive: 'Inactive', resigned: 'Resigned' } as const;

const ACCOUNT_FIELDS: readonly Field<UserAccount>[] = [
  ['Name', (u) => u.displayName],
  ['Role', (u) => ROLE_LABELS[u.role] ?? u.role],
  ['Status', (u) => STATUS_LABELS[accountStatus(u)]],
];

/** The fields of an access change: "Price ID types" and one "Price ID" row per grant. */
export const ACCESS_FIELDS: readonly string[] = ['Price ID types', 'Price ID'];

/** Types before/after, then each Price ID revoked and each granted (sorted). */
function describeAccess(
  before: UserAccount['access'],
  after: UserAccount['access'],
  item: string,
): ActivityChange[] {
  const types = (a: UserAccount['access']) => (a?.types.length ? a.types.join(', ') : null);
  const changes: ActivityChange[] = [];
  if (types(before) !== types(after))
    changes.push({ field: 'Price ID types', item, before: types(before), after: types(after) });
  const had = new Set(before?.priceIds ?? []);
  const has = new Set(after?.priceIds ?? []);
  for (const id of [...had].sort())
    if (!has.has(id)) changes.push({ field: 'Price ID', item, before: id, after: null });
  for (const id of [...has].sort())
    if (!had.has(id)) changes.push({ field: 'Price ID', item, before: null, after: id });
  return changes;
}

/** Before/after values of every account an account change created or changed. */
export function describeAccountChanges(
  before: readonly UserAccount[],
  after: readonly UserAccount[],
): ActivityChange[] {
  const old = new Map(before.map((u) => [u.id, u]));
  return after.flatMap((user) => {
    const previous = old.get(user.id);
    if (!previous)
      return [
        { field: 'Username', item: user.username, before: null, after: user.username },
        ...ACCOUNT_FIELDS.map(([field, read]) => ({
          field,
          item: user.username,
          before: null,
          after: read(user),
        })),
        ...describeAccess(null, user.access, user.username),
      ];
    return [
      ...(previous.username === user.username
        ? []
        : [
            {
              field: 'Username',
              item: previous.username,
              before: previous.username,
              after: user.username,
            },
          ]),
      ...compare(ACCOUNT_FIELDS, previous, user, user.username),
      ...describeAccess(previous.access, user.access, user.username),
    ];
  });
}

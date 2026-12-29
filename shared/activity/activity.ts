import { isIsoDate } from '../common/dates';
import {
  activityScope,
  hasPermission,
  Permission,
  Role,
  ROLE_LABELS,
  seesAccessAttempts,
  teamRoles,
} from '../accounts/roles';
import type { UserAccount } from '../accounts/user-accounts';

/** Every action the activity log records, grouped for the Activity page's filter. */
export const ACTIVITY_ACTIONS = {
  'auth.signed-in': { label: 'Signed in', group: 'Sign-in' },
  'auth.signed-out': { label: 'Signed out', group: 'Sign-in' },
  'auth.sign-in-failed': { label: 'Failed sign-in', group: 'Sign-in' },
  'auth.access-denied': { label: 'Refused: no permission', group: 'Sign-in' },
  'account.created': { label: 'Created account', group: 'Accounts' },
  'account.role-changed': { label: 'Changed role', group: 'Accounts' },
  'account.accounting-head-transferred': {
    label: 'Transferred Accounting Head role',
    group: 'Accounts',
  },
  'account.activated': { label: 'Activated account', group: 'Accounts' },
  'account.deactivated': { label: 'Deactivated account', group: 'Accounts' },
  'account.resigned': { label: 'Marked account Resigned', group: 'Accounts' },
  'account.renamed': { label: 'Changed name', group: 'Accounts' },
  'account.password-reset': { label: 'Reset password', group: 'Accounts' },
  'account.username-changed': { label: 'Changed username', group: 'Accounts' },
  'account.password-changed': { label: 'Changed own password', group: 'Accounts' },
  'account.access-changed': { label: 'Changed price book access', group: 'Accounts' },
  'account.product-head-transferred': {
    label: 'Transferred Product Head role',
    group: 'Accounts',
  },
  'calculator.file-uploaded': { label: 'Uploaded sales file', group: 'Calculator' },
  'calculator.calculated': { label: 'Ran calculation', group: 'Calculator' },
  'calculator.report-downloaded': { label: 'Downloaded Excel report', group: 'Calculator' },
  'calculator.config-imported': { label: 'Imported bank configuration', group: 'Calculator' },
  'calculator.config-exported': { label: 'Exported bank configuration', group: 'Calculator' },
  'price-book.created': { label: 'Created price book', group: 'Price books' },
  'price-book.edited': { label: 'Edited price book', group: 'Price books' },
  'price-book.duplicated': { label: 'Duplicated price book', group: 'Price books' },
  'price-book.imported': { label: 'Imported price book', group: 'Price books' },
  'price-book.activated': { label: 'Activated price book', group: 'Price books' },
  'price-book.deactivated': { label: 'Deactivated price book', group: 'Price books' },
  'price-book.deleted': { label: 'Deleted price book', group: 'Price books' },
  'price-book.locked': { label: 'Locked price book', group: 'Price books' },
  'price-book.unlocked': { label: 'Unlocked price book', group: 'Price books' },
  'price-book.archived': { label: 'Archived price book', group: 'Price books' },
  'price-book.restored': { label: 'Restored price book', group: 'Price books' },
  'price-book.products-added': { label: 'Added products', group: 'Price books' },
  'price-book.products-removed': { label: 'Removed products', group: 'Price books' },
  'price-book.prices-changed': { label: 'Changed prices', group: 'Price books' },
  'price-book.support-changed': { label: 'Changed Support', group: 'Price books' },
  /**
   * A Product Manager or Product Assistant aimed at a Price ID they can't open. Never stored: it is
   * how the entry below looks to the Admin and the Product Head.
   */
  'price-book.outside-access': {
    label: 'Tried a price book outside their access',
    group: 'Price books',
  },
  /** The same attempt as it is stored, and as the person who tried sees it. */
  'price-book.not-found': { label: 'Price book not found', group: 'Price books' },
  'activity.exported': { label: 'Exported activity log', group: 'Activity log' },
} as const satisfies Record<string, { label: string; group: string }>;

export type ActivityAction = keyof typeof ACTIVITY_ACTIONS;
export type ActivityResult = 'succeeded' | 'refused';

export const ACTIVITY_RESULT_LABELS: Record<ActivityResult, string> = {
  succeeded: 'Succeeded',
  refused: 'Refused',
};

export function isActivityAction(value: string): value is ActivityAction {
  return Object.prototype.hasOwnProperty.call(ACTIVITY_ACTIONS, value);
}

export function actionLabel(action: string): string {
  return isActivityAction(action) ? ACTIVITY_ACTIONS[action].label : action;
}

/** One before/after value. `item` names the row inside the record, e.g. a Product ID. */
export interface ActivityChange {
  field: string;
  item?: string;
  before: string | null;
  after: string | null;
}

export type ActivityDetailValue = string | number | boolean | null;

/** A log entry as the list shows it; the full before/after values come with `ActivityEntry`. */
export interface ActivitySummary {
  id: string;
  /** ISO 8601 in UTC; the page shows it in Asia/Manila. */
  occurredAt: string;
  /** Null for a failed sign-in with a username that matches no account. */
  actorId: string | null;
  actorUsername: string;
  /** The person's name and role as they were when the action happened. */
  actorName: string;
  actorRole: Role | null;
  action: ActivityAction;
  /** The Price IDs, usernames or file names the action affected. */
  targets: string[];
  summary: string;
  result: ActivityResult;
  /** Why the action was refused. */
  reason: string | null;
  changeCount: number;
}

export interface ActivityEntry extends ActivitySummary {
  changes: ActivityChange[];
  details: Record<string, ActivityDetailValue>;
  /**
   * The visitor's IP address, on price book entries. Left out for viewers who may not see it, and
   * on entries from before it was recorded.
   */
  ipAddress?: string;
}

export interface ActivityFilter {
  /** Username of the person who acted (case-insensitive), as it was when they acted. */
  person?: string;
  /** The account that acted (its id), under every username it has had. */
  account?: string;
  role?: Role;
  action?: ActivityAction;
  /** A Price ID, username or file name the action affected (case-insensitive, exact). */
  record?: string;
  /** Calendar dates in Asia/Manila, inclusive. */
  from?: string;
  to?: string;
  result?: ActivityResult;
}

export interface ActivityPage {
  entries: ActivitySummary[];
  total: number;
  page: number;
  pageSize: number;
  /** How many days entries are kept before the cleanup job deletes them. */
  retentionDays: number;
}

/**
 * Someone who appears in the log, for the person filter: one per account, with its latest username
 * and name, or one per username for entries with no account (a failed sign-in for an unknown
 * username, the setup command).
 */
export interface ActivityPerson {
  accountId: string | null;
  username: string;
  name: string;
}

export const ACTIVITY_PAGE_SIZE = 50;

/**
 * Which entries a viewer may see: every entry, their own, or their own plus the entries of the
 * roles they manage (their team).
 */
export type ActivityVisibility =
  | { kind: 'all' }
  | { kind: 'own'; actorId: string }
  | { kind: 'team'; actorId: string; roles: readonly string[] };

export function activityVisibility(viewer: Pick<UserAccount, 'id' | 'role'>): ActivityVisibility {
  const scope = activityScope(viewer.role);
  if (scope === 'all') return { kind: 'all' };
  if (scope === 'team') return { kind: 'team', actorId: viewer.id, roles: teamRoles(viewer.role) };
  return { kind: 'own', actorId: viewer.id };
}

export function canSeeActivity(
  visibility: ActivityVisibility,
  entry: Pick<ActivitySummary, 'actorId' | 'actorRole'>,
): boolean {
  if (visibility.kind === 'all') return true;
  if (entry.actorId === visibility.actorId) return true;
  return (
    visibility.kind === 'team' &&
    entry.actorRole !== null &&
    visibility.roles.includes(entry.actorRole)
  );
}

type ActivityGroup = (typeof ACTIVITY_ACTIONS)[ActivityAction]['group'];

/**
 * The permission every action of a group needs; the other groups are open to everyone. A refused
 * request is logged as `auth.access-denied`, so nobody without the permission has these entries.
 */
const GROUP_PERMISSIONS: Partial<Record<ActivityGroup, Permission>> = {
  Accounts: 'users',
  Calculator: 'calculator',
  'Price books': 'price-books',
};

/**
 * The actions a viewer's action filter offers: a group only when someone whose entries they see
 * has its permission. So the Accounting Head gets no Accounts or Price books actions, and the
 * Product Head and product staff no Calculator actions. An attempt outside someone's access is
 * offered under the name this viewer sees it by.
 */
export function filterableActions(role: Role): ActivityAction[] {
  const seen = filterableRoles(role);
  const unused = seesAccessAttempts(role) ? 'price-book.not-found' : 'price-book.outside-access';
  return (Object.keys(ACTIVITY_ACTIONS) as ActivityAction[]).filter((action) => {
    if (action === unused) return false;
    const needed = GROUP_PERMISSIONS[ACTIVITY_ACTIONS[action].group];
    return !needed || seen.some((r) => hasPermission(r, needed));
  });
}

/**
 * The roles a viewer's role filter offers, in the usual order: every role for viewers who see
 * every entry, otherwise their own and the roles they manage. Retired roles such as
 * 'product-team' are left out, as they are for every viewer.
 */
export function filterableRoles(role: Role): Role[] {
  const all = Object.keys(ROLE_LABELS) as Role[];
  if (activityScope(role) === 'all') return all;
  const seen = [role, ...teamRoles(role)];
  return all.filter((r) => seen.includes(r));
}

/**
 * The UTC instants bounding a Manila calendar-date range: `from` at local midnight, `to` up to
 * (not including) the next local midnight. The Philippines has no daylight saving time.
 */
export function manilaDateRange(from?: string, to?: string): { gte?: Date; lt?: Date } {
  const range: { gte?: Date; lt?: Date } = {};
  if (from) range.gte = new Date(from + 'T00:00:00+08:00');
  if (to) range.lt = new Date(new Date(to + 'T00:00:00+08:00').getTime() + 86_400_000);
  return range;
}

const MANILA_TIME = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila',
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

/** e.g. "Dec 01, 2026, 09:15:04 AM" in Philippine time. */
export function formatManilaTime(iso: string): string {
  return MANILA_TIME.format(new Date(iso));
}

/** Checks filter values from the browser; unknown values are reported, never silently dropped. */
export function validateActivityFilter(raw: Record<string, unknown>): ActivityFilter | string {
  const text = (key: string): string | undefined => {
    const value = raw[key];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const filter: ActivityFilter = {};
  const person = text('person');
  if (person) filter.person = person.slice(0, 100);
  const account = text('account');
  if (account) filter.account = account.slice(0, 100);
  const role = text('role');
  if (role) {
    if (!Object.prototype.hasOwnProperty.call(ROLE_LABELS, role)) return 'Unknown role.';
    filter.role = role as Role;
  }
  const action = text('action');
  if (action) {
    if (!isActivityAction(action)) return 'Unknown action.';
    filter.action = action;
  }
  const record = text('record');
  if (record) filter.record = record.slice(0, 200);
  for (const key of ['from', 'to'] as const) {
    const value = text(key);
    if (!value) continue;
    if (!isIsoDate(value)) return 'Dates must be written as YYYY-MM-DD.';
    filter[key] = value;
  }
  if (filter.from && filter.to && filter.from > filter.to)
    return 'The start date must be on or before the end date.';
  const result = text('result');
  if (result) {
    if (result !== 'succeeded' && result !== 'refused') return 'Unknown result.';
    filter.result = result;
  }
  return filter;
}

/** What the browser sends for a filter (in the request's body), leaving out blank values. */
export function activitySearch(filter: ActivityFilter, page?: number): Record<string, string> {
  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(filter))
    if (typeof value === 'string' && value.trim()) query[key] = value.trim();
  if (page !== undefined && page > 1) query['page'] = String(page);
  return query;
}

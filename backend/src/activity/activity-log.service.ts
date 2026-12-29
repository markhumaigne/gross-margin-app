import { BadRequestException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import {
  ACTIVITY_PAGE_SIZE,
  ActivityAction,
  ActivityChange,
  ActivityDetailValue,
  ActivityEntry,
  ActivityFilter,
  ActivityPage,
  ActivityPerson,
  ActivityResult,
  ActivitySummary,
  activityVisibility,
  manilaDateRange,
} from '../../../shared/activity/activity';
import { Role, seesAccessAttempts } from '../../../shared/accounts/roles';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import { escapeLike } from '../accounts/accounts.repository';
import type { ActivityLog as ActivityRow, Prisma } from '../generated/prisma/client';
import { answered, LARGE_READ_MS } from '../database/answer';
import { TX_OPTIONS } from '../database/locks';
import { Db, PrismaService } from '../database/prisma.service';
import { logText } from './log-text';

/** Who did something, copied into the entry as it is now. */
export interface ActivityActor {
  id: string | null;
  username: string;
  name: string;
  role: Role | null;
}

export interface ActivityDraft {
  actor: ActivityActor;
  action: ActivityAction;
  targets: string[];
  summary: string;
  result?: ActivityResult;
  reason?: string | null;
  /** Why a price book was really refused, when `reason` may not say so (see attemptEntry). */
  hiddenReason?: string | null;
  changes?: ActivityChange[];
  details?: Record<string, ActivityDetailValue>;
  /** The visitor's address; only price book entries have one. */
  ipAddress?: string | null;
}

export const actorOf = (user: UserAccount): ActivityActor => ({
  id: user.id,
  username: user.username,
  name: user.displayName,
  role: user.role,
});

/** One entry keeps at most this many before/after values; the rest are counted in details. */
export const MAX_CHANGES = 500;
/** Largest export, so a request cannot exhaust the server's memory. */
export const MAX_EXPORT_ROWS = 100_000;
const MAX_TEXT = 500;

const OUTSIDE_ACCESS: ActivityAction = 'price-book.outside-access';
const NOT_FOUND: ActivityAction = 'price-book.not-found';

/** The text as it is stored. It is cut before it is cleaned, as a cut can halve an emoji. */
const clip = (value: string, max = MAX_TEXT): string =>
  logText(value.length > max ? value.slice(0, max - 1) + '…' : value);

function toRow(draft: ActivityDraft): Prisma.ActivityLogCreateManyInput {
  const all = draft.changes ?? [];
  const changes = all.slice(0, MAX_CHANGES).map((c) => ({
    field: clip(c.field, 100),
    ...(c.item ? { item: clip(c.item, 200) } : {}),
    before: c.before === null ? null : clip(c.before),
    after: c.after === null ? null : clip(c.after),
  }));
  const details: Record<string, ActivityDetailValue> = {};
  for (const [key, value] of Object.entries(draft.details ?? {}))
    details[key] = typeof value === 'string' ? clip(value) : value;
  if (all.length > MAX_CHANGES) details['changesOmitted'] = all.length - MAX_CHANGES;
  return {
    actorId: draft.actor.id,
    actorUsername: clip(draft.actor.username, 100),
    actorName: clip(draft.actor.name, 100),
    actorRole: draft.actor.role,
    action: draft.action,
    targets: draft.targets.filter(Boolean).map((t) => clip(t, 200)),
    summary: clip(draft.summary),
    result: draft.result ?? 'succeeded',
    reason: draft.reason ? clip(draft.reason) : null,
    hiddenReason: draft.hiddenReason ? clip(draft.hiddenReason) : null,
    changes,
    details,
    ipAddress: draft.ipAddress ?? null,
  };
}

/**
 * An entry as this viewer may see it. An attempt outside someone's access is stored as "Price book
 * not found", which is all that the person who tried may know, whether or not the book exists. Only
 * the Admin and the Product Head get what it really was, and IP addresses.
 */
function rowFor(viewer: UserAccount, row: ActivityRow): ActivityRow {
  const attempt = row.action === NOT_FOUND;
  if (!seesAccessAttempts(viewer.role))
    return { ...row, ...(attempt ? { details: {} } : {}), hiddenReason: null, ipAddress: null };
  return attempt ? { ...row, action: OUTSIDE_ACCESS, reason: row.hiddenReason } : row;
}

function summaryFromRow(row: ActivityRow): ActivitySummary {
  return {
    id: row.id.toString(),
    occurredAt: row.occurredAt.toISOString(),
    actorId: row.actorId,
    actorUsername: row.actorUsername,
    actorName: row.actorName,
    actorRole: row.actorRole as Role | null,
    action: row.action as ActivityAction,
    targets: row.targets,
    summary: row.summary,
    result: row.result as ActivityResult,
    reason: row.reason,
    changeCount: Array.isArray(row.changes) ? row.changes.length : 0,
  };
}

export function entryFromRow(row: ActivityRow): ActivityEntry {
  return {
    ...summaryFromRow(row),
    changes: (Array.isArray(row.changes) ? row.changes : []) as unknown as ActivityChange[],
    details: (row.details && typeof row.details === 'object' && !Array.isArray(row.details)
      ? row.details
      : {}) as Record<string, ActivityDetailValue>,
    ...(row.ipAddress ? { ipAddress: row.ipAddress } : {}),
  };
}

/**
 * Inserts entries with `db`. Pass the transaction of the change they describe, so that the change
 * is not saved when its entry cannot be. Outside the API (setup), call this directly.
 */
export async function recordActivity(
  db: Db,
  drafts: ActivityDraft | ActivityDraft[],
): Promise<void> {
  const list = Array.isArray(drafts) ? drafts : [drafts];
  if (list.length === 0) return;
  await db.activityLog.createMany({ data: list.map(toRow) });
}

/** The readable message of a refusal (an HTTP 4xx), or null for anything else. */
export function refusalMessage(error: unknown): string | null {
  if (!(error instanceof HttpException) || error.getStatus() >= 500) return null;
  return error.message;
}

/**
 * Writes and reads the activity log. Entries are only ever inserted: the database refuses updates,
 * and deletes of entries younger than the retention setting.
 */
@Injectable()
export class ActivityLogService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Inserts entries. Pass the transaction of the change they describe, so that the change is not
   * saved when its entry cannot be.
   */
  record(drafts: ActivityDraft | ActivityDraft[], db?: Db): Promise<void> {
    return db ? recordActivity(db, drafts) : answered(recordActivity(this.prisma, drafts));
  }

  /**
   * Runs an action. When it is refused (an HTTP 4xx), the refusal is logged on its own, after the
   * action's transaction has rolled back, and the refusal is passed on.
   */
  async refusable<T>(refused: ActivityDraft, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const reason = refusalMessage(error);
      if (reason !== null) await this.record({ ...refused, result: 'refused', reason });
      throw error;
    }
  }

  async list(viewer: UserAccount, filter: ActivityFilter, page = 1): Promise<ActivityPage> {
    const where = this.where(viewer, filter);
    const [rows, total, retentionDays] = await Promise.all([
      this.prisma.activityLog.findMany({
        where,
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * ACTIVITY_PAGE_SIZE,
        take: ACTIVITY_PAGE_SIZE,
      }),
      this.prisma.activityLog.count({ where }),
      this.retentionDays(),
    ]);
    return {
      entries: rows.map((row) => summaryFromRow(rowFor(viewer, row))),
      total,
      page,
      pageSize: ACTIVITY_PAGE_SIZE,
      retentionDays,
    };
  }

  /** One entry with its full before/after values; someone else's entry is "not found". */
  async find(viewer: UserAccount, id: string): Promise<ActivityEntry> {
    if (!/^\d{1,18}$/.test(id)) throw new NotFoundException('Activity log entry not found.');
    const row = await this.prisma.activityLog.findFirst({
      where: { AND: [{ id: BigInt(id) }, this.where(viewer, {})] },
    });
    if (!row) throw new NotFoundException('Activity log entry not found.');
    return entryFromRow(rowFor(viewer, row));
  }

  /** Everyone who appears in the entries the viewer may see, with their most recent name. */
  async people(viewer: UserAccount): Promise<ActivityPerson[]> {
    const groups = await answered(
      this.prisma.activityLog.groupBy({
        by: ['actorId', 'actorUsername', 'actorName'],
        where: this.where(viewer, {}),
        _max: { occurredAt: true },
      }),
    );
    // One per account, whatever usernames it acted under; entries with no account by username.
    const latest = new Map<string, ActivityPerson & { at: number }>();
    for (const g of groups) {
      const key = g.actorId ?? 'username:' + g.actorUsername.toLowerCase();
      const at = g._max.occurredAt?.getTime() ?? 0;
      const seen = latest.get(key);
      if (!seen || at > seen.at)
        latest.set(key, { accountId: g.actorId, username: g.actorUsername, name: g.actorName, at });
    }
    return [...latest.values()]
      .map(({ accountId, username, name }) => ({ accountId, username, name }))
      .sort((a, b) => a.username.localeCompare(b.username));
  }

  /** Every entry matching the filter, newest first, for the Excel export. */
  async entriesForExport(viewer: UserAccount, filter: ActivityFilter): Promise<ActivityEntry[]> {
    const where = this.where(viewer, filter);
    const total = await answered(this.prisma.activityLog.count({ where }));
    if (total > MAX_EXPORT_ROWS)
      throw new HttpException(
        `The filtered list has ${total} entries; narrow the filters to ${MAX_EXPORT_ROWS} or fewer to export.`,
        400,
      );
    const rows = await answered(
      this.prisma.activityLog.findMany({
        where,
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      }),
      LARGE_READ_MS,
    );
    return rows.map((row) => entryFromRow(rowFor(viewer, row)));
  }

  async retentionDays(db: Db = this.prisma): Promise<number> {
    const settings = await db.activityLogSettings.findUnique({ where: { id: 1 } });
    return settings?.retentionDays ?? 60;
  }

  /**
   * Deletes the entries older than the retention setting: the only deletion of log entries. The
   * cutoff comes from the database clock, the same one its delete guard compares against.
   */
  async purgeExpired(): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const settings = await tx.activityLogSettings.findUnique({ where: { id: 1 } });
      if (!settings) return 0;
      const [{ cutoff }] = await tx.$queryRaw<{ cutoff: Date }[]>`
        SELECT now() - make_interval(days => ${settings.retentionDays}::int) AS cutoff`;
      const { count } = await tx.activityLog.deleteMany({ where: { occurredAt: { lt: cutoff } } });
      return count;
    }, TX_OPTIONS);
  }

  /**
   * The action a filter looks for, by its stored name. Viewers who may not see attempts outside
   * someone's access find them as "Price book not found", and don't learn that there is another
   * name for them.
   */
  private storedAction(viewer: UserAccount, action: ActivityAction): ActivityAction {
    if (action !== OUTSIDE_ACCESS) return action;
    if (!seesAccessAttempts(viewer.role)) throw new BadRequestException('Unknown action.');
    return NOT_FOUND;
  }

  /** The viewer's visibility (enforced here, not just on screen) combined with the filter. */
  private where(viewer: UserAccount, filter: ActivityFilter): Prisma.ActivityLogWhereInput {
    const and: Prisma.ActivityLogWhereInput[] = [];
    const visibility = activityVisibility(viewer);
    if (visibility.kind === 'own') and.push({ actorId: visibility.actorId });
    if (visibility.kind === 'team')
      and.push({
        OR: [{ actorId: visibility.actorId }, { actorRole: { in: [...visibility.roles] } }],
      });
    if (filter.person)
      // Insensitive equality is an ILIKE, so the value is escaped to match only itself.
      and.push({ actorUsername: { equals: escapeLike(filter.person), mode: 'insensitive' } });
    if (filter.account) and.push({ actorId: filter.account });
    if (filter.role) and.push({ actorRole: filter.role });
    if (filter.action) and.push({ action: this.storedAction(viewer, filter.action) });
    if (filter.record) {
      const record = filter.record;
      const spellings = [...new Set([record, record.toUpperCase(), record.toLowerCase()])];
      and.push({ OR: spellings.map((value) => ({ targets: { has: value } })) });
    }
    const range = manilaDateRange(filter.from, filter.to);
    if (range.gte || range.lt) and.push({ occurredAt: range });
    if (filter.result) and.push({ result: filter.result });
    return { AND: and };
  }
}

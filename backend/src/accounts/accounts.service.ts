import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import bcrypt from 'bcryptjs';
import type { ActivityAction, ActivityChange } from '../../../shared/activity/activity';
import {
  describeAccess,
  NO_ACCESS,
  normalizeAccess,
  PriceAccess,
} from '../../../shared/price-books/price-access';
import { ok, type Result } from '../../../shared/common/result';
import { AssignableRole, Role, ROLE_LABELS } from '../../../shared/accounts/roles';
import {
  ACCOUNT_NOT_FOUND,
  addUser,
  canManageAccount,
  changeRole,
  changeUsername,
  checkPasswordReset,
  loggableUsername,
  NewUserDraft,
  renameUser,
  resignUser,
  setAccess,
  setUserActive,
  transferAccountingHead,
  transferProductHead,
  UserAccount,
  visibleAccounts,
} from '../../../shared/accounts/user-accounts';
import { ActivityDraft, ActivityLogService, actorOf } from '../activity/activity-log.service';
import { ACCESS_FIELDS, accountLabel, describeAccountChanges } from '../activity/describe';
import { BCRYPT_COST } from '../database/seed';
import { lock, PRICING_LOCK, TX_OPTIONS, USERS_LOCK } from '../database/locks';
import { PrismaService } from '../database/prisma.service';
import { AccountsRepository } from './accounts.repository';

/** What an account change is, for its log entry: the action and the accounts it is aimed at. */
interface AccountAction {
  action: ActivityAction;
  /** Usernames the action affects, known before the change runs (for a refusal). */
  targets: (users: readonly UserAccount[]) => string[];
  summary: (users: readonly UserAccount[]) => string;
}

interface MutateOptions {
  newPasswordHash?: string;
  passwordReset?: { id: string; hash: string };
  /** Changes the account list can't show (a password reset). */
  extraChanges?: (users: readonly UserAccount[]) => ActivityChange[];
  /** Write no entry when nothing changed (saving the same access again). */
  skipUnchanged?: boolean;
}

type Rule = (users: readonly UserAccount[], priceIds: readonly string[]) => Result<UserAccount[]>;

const isAccessChange = (c: ActivityChange): boolean => ACCESS_FIELDS.includes(c.field);
/** Price IDs granted or revoked, in the order of the changes. */
const priceIdsOf = (changes: readonly ActivityChange[]): string[] => [
  ...new Set(
    changes.filter((c) => c.field === 'Price ID').map((c) => (c.before ?? c.after) as string),
  ),
];

@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsRepository,
    private readonly activity: ActivityLogService,
  ) {}

  /** Admins see every account; the Product Head only their Product Managers and Assistants. */
  async list(actor: UserAccount): Promise<UserAccount[]> {
    return visibleAccounts(actor, await this.accounts.list());
  }

  async add(actor: UserAccount, draft: NewUserDraft): Promise<UserAccount[]> {
    // Hashed before the transaction opens: cost 12 is slow and must not hold the lock.
    const passwordHash = await bcrypt.hash(draft.password, BCRYPT_COST);
    const username = loggableUsername(draft.username);
    return this.mutate(
      actor,
      {
        action: 'account.created',
        targets: () => [username],
        summary: () =>
          `Account ${username} (${draft.displayName.trim()}), ${ROLE_LABELS[draft.role] ?? draft.role}`,
      },
      (users, priceIds) => addUser(users, actor, draft, priceIds),
      { newPasswordHash: passwordHash },
    );
  }

  changeRole(actor: UserAccount, targetId: string, role: Role): Promise<UserAccount[]> {
    return this.mutate(
      actor,
      {
        action: 'account.role-changed',
        targets: (users) => [this.usernameOf(actor, users, targetId)],
        summary: (users) =>
          `${this.labelOf(actor, users, targetId)} → ${ROLE_LABELS[role] ?? role}`,
      },
      (users) => changeRole(users, actor, targetId, role),
    );
  }

  setActive(actor: UserAccount, targetId: string, active: boolean): Promise<UserAccount[]> {
    return this.mutate(
      actor,
      {
        action: active ? 'account.activated' : 'account.deactivated',
        targets: (users) => [this.usernameOf(actor, users, targetId)],
        summary: (users) => this.labelOf(actor, users, targetId),
      },
      (users) => setUserActive(users, actor, targetId, active),
    );
  }

  resign(actor: UserAccount, targetId: string): Promise<UserAccount[]> {
    const now = new Date();
    return this.mutate(
      actor,
      {
        action: 'account.resigned',
        targets: (users) => [this.usernameOf(actor, users, targetId)],
        summary: (users) => `${this.labelOf(actor, users, targetId)} resigned`,
      },
      (users) => resignUser(users, actor, targetId, now),
    );
  }

  rename(actor: UserAccount, targetId: string, name: string): Promise<UserAccount[]> {
    return this.mutate(
      actor,
      {
        action: 'account.renamed',
        targets: (users) => [this.usernameOf(actor, users, targetId)],
        summary: (users) => `${this.labelOf(actor, users, targetId)} → ${name.trim()}`,
      },
      (users) => renameUser(users, actor, targetId, name),
      { skipUnchanged: true },
    );
  }

  /**
   * A new username for the account. Under the users lock, so two changes to one username run one
   * after the other and the rule refuses the second. Sessions carry the account id: nobody is
   * signed out.
   */
  changeUsername(actor: UserAccount, targetId: string, username: string): Promise<UserAccount[]> {
    const wanted = loggableUsername(username);
    return this.mutate(
      actor,
      {
        action: 'account.username-changed',
        targets: (users) => [this.usernameOf(actor, users, targetId), wanted],
        summary: (users) =>
          `${this.labelOf(actor, users, targetId)}: username ${this.usernameOf(actor, users, targetId)} → ${wanted}`,
      },
      (users) => changeUsername(users, actor, targetId, username),
    );
  }

  async resetPassword(
    actor: UserAccount,
    targetId: string,
    password: string,
  ): Promise<UserAccount[]> {
    // Hashed before the transaction opens, as for a new account.
    const hash = await bcrypt.hash(password, BCRYPT_COST);
    return this.mutate(
      actor,
      {
        action: 'account.password-reset',
        targets: (users) => [this.usernameOf(actor, users, targetId)],
        summary: (users) => `${this.labelOf(actor, users, targetId)}: password reset`,
      },
      (users) => checkPasswordReset(users, actor, targetId, password),
      {
        passwordReset: { id: targetId, hash },
        extraChanges: (users) => [
          {
            field: 'Password',
            item: this.usernameOf(actor, users, targetId),
            before: null,
            after: 'Reset',
          },
        ],
      },
    );
  }

  /**
   * Stores an Admin's own new password, already checked by OwnPasswordService. Like a reset, it
   * signs out the account's other sessions.
   */
  changeOwnPassword(actor: UserAccount, hash: string): Promise<UserAccount[]> {
    return this.mutate(
      actor,
      {
        action: 'account.password-changed',
        targets: () => [actor.username],
        summary: () => 'Own password',
      },
      (users) => ok([...users]),
      {
        passwordReset: { id: actor.id, hash },
        extraChanges: () => [
          { field: 'Password', item: actor.username, before: null, after: 'Changed' },
        ],
      },
    );
  }

  /**
   * Replaces a Product Manager's or Product Assistant's access. `expected` is the access the
   * editor started from: if it changed since (e.g. the person created a book, which grants its
   * Price ID), the save is refused instead of silently revoking the newer grants.
   */
  setAccess(
    actor: UserAccount,
    targetId: string,
    access: PriceAccess,
    expected?: PriceAccess,
  ): Promise<UserAccount[]> {
    return this.mutate(
      actor,
      {
        action: 'account.access-changed',
        targets: (users) => [this.usernameOf(actor, users, targetId)],
        summary: (users) => `${this.labelOf(actor, users, targetId)}: ${describeAccess(access)}`,
      },
      (users, priceIds) => {
        const current = users.find((u) => u.id === targetId);
        if (
          expected &&
          current &&
          canManageAccount(actor, current) &&
          !isDeepStrictEqual(
            normalizeAccess(current.access ?? NO_ACCESS),
            normalizeAccess(expected),
          )
        )
          throw new ConflictException(
            `${current.displayName}'s access was changed after you opened it. ` +
              'Open Access again to see the current access.',
          );
        return setAccess(users, actor, targetId, access, priceIds);
      },
      { skipUnchanged: true },
    );
  }

  transferAccountingHead(
    actor: UserAccount,
    newHolderId: string,
    previousHolderRole: AssignableRole,
  ): Promise<UserAccount[]> {
    return this.transfer(actor, newHolderId, previousHolderRole, 'accounting-head');
  }

  transferProductHead(
    actor: UserAccount,
    newHolderId: string,
    previousHolderRole: AssignableRole,
  ): Promise<UserAccount[]> {
    return this.transfer(actor, newHolderId, previousHolderRole, 'product-head');
  }

  private transfer(
    actor: UserAccount,
    newHolderId: string,
    previousHolderRole: AssignableRole,
    head: 'accounting-head' | 'product-head',
  ): Promise<UserAccount[]> {
    const rule = head === 'accounting-head' ? transferAccountingHead : transferProductHead;
    return this.mutate(
      actor,
      {
        action:
          head === 'accounting-head'
            ? 'account.accounting-head-transferred'
            : 'account.product-head-transferred',
        targets: (users) => {
          const previous = users.find((u) => u.role === head);
          return [
            this.usernameOf(actor, users, newHolderId),
            ...(previous ? [this.usernameOf(actor, users, previous.id)] : []),
          ];
        },
        // A new installation starts with no holder (setup creates only an Admin).
        summary: (users) =>
          `${this.labelOf(actor, users, newHolderId)} becomes ${ROLE_LABELS[head]}` +
          (users.some((u) => u.role === head)
            ? `; the previous holder becomes ${ROLE_LABELS[previousHolderRole] ?? previousHolderRole}`
            : ''),
      },
      (users) => rule(users, actor, newHolderId, previousHolderRole),
    );
  }

  /** An account's username, or only its id when the actor may not see that account. */
  private usernameOf(actor: UserAccount, users: readonly UserAccount[], id: string): string {
    const user = users.find((u) => u.id === id);
    return user && canManageAccount(actor, user) ? user.username : id;
  }

  private labelOf(actor: UserAccount, users: readonly UserAccount[], id: string): string {
    const user = users.find((u) => u.id === id);
    return user && canManageAccount(actor, user)
      ? 'Account ' + accountLabel(user)
      : `Account ${id}`;
  }

  /**
   * Applies a domain change to the stored accounts under the users lock (and the pricing lock,
   * because grants decide what price book writes may do), and logs it in the same transaction. A
   * refusal changes nothing and is logged on its own.
   */
  private async mutate(
    actor: UserAccount,
    what: AccountAction,
    change: Rule,
    options: MutateOptions = {},
  ): Promise<UserAccount[]> {
    let seen: readonly UserAccount[] = [];
    const entry = (users: readonly UserAccount[]): ActivityDraft => ({
      actor: actorOf(actor),
      action: what.action,
      targets: what.targets(users),
      summary: what.summary(users),
    });
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lock(tx, USERS_LOCK);
        await lock(tx, PRICING_LOCK);
        const before = await this.accounts.list(tx);
        seen = before;
        const priceIds = (await tx.priceBook.findMany({ select: { id: true } })).map((b) => b.id);
        const result = change(before, priceIds);
        if (!result.ok)
          throw result.error === ACCOUNT_NOT_FOUND
            ? new NotFoundException(result.error)
            : new BadRequestException(result.error);
        const changes = [
          ...describeAccountChanges(before, result.value),
          ...(options.extraChanges?.(before) ?? []),
        ];
        if (options.skipUnchanged && changes.length === 0) return visibleAccounts(actor, before);
        await this.accounts.apply(tx, before, result.value, options);
        await this.activity.record(this.entries(entry(before), changes), tx);
        return visibleAccounts(actor, await this.accounts.list(tx));
      }, TX_OPTIONS);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() < 500)
        await this.activity.record({ ...entry(seen), result: 'refused', reason: error.message });
      throw error;
    }
  }

  /**
   * The entries of one change. Creating an account with access writes the access as its own
   * "access changed" entry, so filtering by that action finds every grant. Price IDs granted or
   * revoked are targets, so filtering by a Price ID finds who got or lost it.
   */
  private entries(main: ActivityDraft, changes: ActivityChange[]): ActivityDraft[] {
    if (main.action !== 'account.created' || !changes.some(isAccessChange))
      return [{ ...main, targets: [...main.targets, ...priceIdsOf(changes)], changes }];
    const access = changes.filter(isAccessChange);
    const username = main.targets[0];
    return [
      { ...main, changes: changes.filter((c) => !isAccessChange(c)) },
      {
        ...main,
        action: 'account.access-changed',
        targets: [username, ...priceIdsOf(access)],
        summary: `Access for ${username} on creation`,
        changes: access,
      },
    ];
  }
}

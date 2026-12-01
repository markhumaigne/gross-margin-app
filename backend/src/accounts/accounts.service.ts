import { BadRequestException, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { ActivityAction } from '../../../shared/domain/activity';
import type { Result } from '../../../shared/domain/result';
import { AssignableRole, Role, ROLE_LABELS } from '../../../shared/domain/roles';
import {
  addUser,
  changeRole,
  NewUserDraft,
  setUserActive,
  transferAccountingHead,
  UserAccount,
} from '../../../shared/domain/user-accounts';
import { ActivityDraft, ActivityLogService, actorOf } from '../activity/activity-log.service';
import { accountLabel, describeAccountChanges } from '../activity/describe';
import { BCRYPT_COST } from '../database/seed';
import { lock, TX_OPTIONS, USERS_LOCK } from '../database/locks';
import { PrismaService } from '../database/prisma.service';
import { AccountsRepository } from './accounts.repository';

/** What an account change is, for its log entry: the action and the accounts it is aimed at. */
interface AccountAction {
  action: ActivityAction;
  /** Usernames the action affects, known before the change runs (for a refusal). */
  targets: (users: readonly UserAccount[]) => string[];
  summary: (users: readonly UserAccount[]) => string;
}

const usernameOf = (users: readonly UserAccount[], id: string): string =>
  users.find((u) => u.id === id)?.username ?? id;

const labelOf = (users: readonly UserAccount[], id: string): string => {
  const user = users.find((u) => u.id === id);
  return user ? 'Account ' + accountLabel(user) : `Account ${id}`;
};

@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsRepository,
    private readonly activity: ActivityLogService,
  ) {}

  list(): Promise<UserAccount[]> {
    return this.accounts.list();
  }

  async add(actor: UserAccount, draft: NewUserDraft): Promise<UserAccount[]> {
    // Hashed before the transaction opens: cost 12 is slow and must not hold the lock.
    const passwordHash = await bcrypt.hash(draft.password, BCRYPT_COST);
    const username = draft.username.trim();
    return this.mutate(
      actor,
      {
        action: 'account.created',
        targets: () => [username],
        summary: () =>
          `Account ${username} (${draft.displayName.trim()}), ${ROLE_LABELS[draft.role]}`,
      },
      (users) => addUser(users, draft),
      passwordHash,
    );
  }

  changeRole(actor: UserAccount, targetId: string, role: Role): Promise<UserAccount[]> {
    return this.mutate(
      actor,
      {
        action: 'account.role-changed',
        targets: (users) => [usernameOf(users, targetId)],
        summary: (users) => `${labelOf(users, targetId)} → ${ROLE_LABELS[role] ?? role}`,
      },
      (users) => changeRole(users, actor.id, targetId, role),
    );
  }

  setActive(actor: UserAccount, targetId: string, active: boolean): Promise<UserAccount[]> {
    return this.mutate(
      actor,
      {
        action: active ? 'account.activated' : 'account.deactivated',
        targets: (users) => [usernameOf(users, targetId)],
        summary: (users) => labelOf(users, targetId),
      },
      (users) => setUserActive(users, actor.id, targetId, active),
    );
  }

  transferAccountingHead(
    actor: UserAccount,
    newHolderId: string,
    previousHolderRole: AssignableRole,
  ): Promise<UserAccount[]> {
    return this.mutate(
      actor,
      {
        action: 'account.accounting-head-transferred',
        targets: (users) => {
          const previous = users.find((u) => u.role === 'accounting-head');
          return [usernameOf(users, newHolderId), ...(previous ? [previous.username] : [])];
        },
        summary: (users) =>
          `${labelOf(users, newHolderId)} becomes Accounting Head; the previous holder becomes ` +
          ROLE_LABELS[previousHolderRole],
      },
      (users) => transferAccountingHead(users, actor.id, newHolderId, previousHolderRole),
    );
  }

  /**
   * Applies a domain change to the stored accounts under the users lock, and logs it in the same
   * transaction. A refusal changes nothing and is logged on its own.
   */
  private async mutate(
    actor: UserAccount,
    what: AccountAction,
    change: (users: readonly UserAccount[]) => Result<UserAccount[]>,
    newPasswordHash?: string,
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
        const before = await this.accounts.list(tx);
        seen = before;
        const result = change(before);
        if (!result.ok) throw new BadRequestException(result.error);
        await this.accounts.apply(tx, before, result.value, newPasswordHash);
        await this.activity.record(
          { ...entry(before), changes: describeAccountChanges(before, result.value) },
          tx,
        );
        return this.accounts.list(tx);
      }, TX_OPTIONS);
    } catch (error) {
      if (error instanceof BadRequestException)
        await this.activity.record({ ...entry(seen), result: 'refused', reason: error.message });
      throw error;
    }
  }
}

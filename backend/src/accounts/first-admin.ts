import bcrypt from 'bcryptjs';
import { DEMO_USERNAMES, firstAdmin, FirstAdminDraft } from '../../../shared/accounts/first-admin';
import type { PrismaClient } from '../generated/prisma/client';
import { ActivityActor, recordActivity } from '../activity/activity-log.service';
import { accountLabel, describeAccountChanges } from '../activity/describe';
import { lock, TX_OPTIONS, USERS_LOCK } from '../database/locks';
import type { Db } from '../database/prisma.service';
import { BCRYPT_COST } from '../database/seed';

/**
 * Who the activity log names for the first account: nobody is signed in during setup. A username
 * can't contain brackets, so no real account's entries are ever filed under this one.
 */
export const SETUP_ACTOR: ActivityActor = {
  id: null,
  username: '(setup)',
  name: 'Setup command',
  role: null,
};

/** What a database already holds: any account at all makes setup change nothing. */
export interface ExistingAccounts {
  accounts: number;
  /** Accounts with a demo username, which the README says how to review. */
  demoAccounts: number;
}

export type FirstAdminOutcome =
  { outcome: 'created' } | ({ outcome: 'skipped' } & ExistingAccounts);

export async function existingAccounts(db: Db): Promise<ExistingAccounts> {
  const accounts = await db.user.count();
  const demoAccounts = await db.user.count({ where: { username: { in: [...DEMO_USERNAMES] } } });
  return { accounts, demoAccounts };
}

/**
 * Creates the first Admin of a new installation and logs it. A database that already has any
 * account is left exactly as it is: no account, permission, price book or log entry changes, so
 * running setup again is safe. Throws when the draft breaks the account rules.
 */
export async function createFirstAdmin(
  db: PrismaClient,
  draft: FirstAdminDraft,
): Promise<FirstAdminOutcome> {
  const admin = firstAdmin(draft);
  if (!admin.ok) throw new Error(admin.error);
  const user = admin.value;
  // Hashed before the transaction opens: cost 12 is slow and must not hold the lock.
  const passwordHash = await bcrypt.hash(draft.password, BCRYPT_COST);
  return db.$transaction(async (tx): Promise<FirstAdminOutcome> => {
    await lock(tx, USERS_LOCK);
    const found = await existingAccounts(tx);
    if (found.accounts > 0) return { outcome: 'skipped', ...found };
    await tx.user.create({
      data: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        active: user.active,
        passwordHash,
      },
    });
    await recordActivity(tx, {
      actor: SETUP_ACTOR,
      action: 'account.created',
      targets: [user.username],
      summary: `Account ${accountLabel(user)}, Admin: the first account, created by setup`,
      changes: describeAccountChanges([], [user]),
    });
    return { outcome: 'created' };
  }, TX_OPTIONS);
}

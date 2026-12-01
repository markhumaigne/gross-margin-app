import { isDeepStrictEqual } from 'node:util';
import type { UserAccount } from '../../../shared/accounts/user-accounts';

export interface UserWrites {
  demotions: UserAccount[];
  updates: UserAccount[];
  inserts: UserAccount[];
  /** Accounts (new or changed) whose price book grants must be rewritten. */
  access: UserAccount[];
}

const HEADS = new Set(['accounting-head', 'product-head']);

/**
 * Splits a change of the account list into the writes that apply it. Accounts leaving one of the
 * head roles are written first so the one-holder indexes are never violated mid-transaction.
 */
export function planUserWrites(
  before: readonly UserAccount[],
  after: readonly UserAccount[],
): UserWrites {
  const previous = new Map(before.map((u) => [u.id, u]));
  const plan: UserWrites = { demotions: [], updates: [], inserts: [], access: [] };
  for (const user of after) {
    const old = previous.get(user.id);
    if (!old) {
      plan.inserts.push(user);
      if (user.access?.types.length || user.access?.priceIds.length) plan.access.push(user);
      continue;
    }
    if (
      old.username !== user.username ||
      old.displayName !== user.displayName ||
      old.role !== user.role ||
      old.active !== user.active ||
      old.resignedAt !== user.resignedAt
    )
      (HEADS.has(old.role) && old.role !== user.role ? plan.demotions : plan.updates).push(user);
    if (!isDeepStrictEqual(old.access ?? null, user.access ?? null)) plan.access.push(user);
  }
  return plan;
}

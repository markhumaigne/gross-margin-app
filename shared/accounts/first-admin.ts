import { fail, ok, Result } from '../common/result';
import { SEED_USERS } from './seed';
import { checkName, checkPassword, checkUsername, UserAccount } from './user-accounts';

/**
 * The first account of a new installation, as setup asks for it (backend/src/setup.ts). Setup
 * creates it only in a database that has no accounts.
 */
export interface FirstAdminDraft {
  username: string;
  /** The name of the person who will use the account. */
  displayName: string;
  password: string;
}

/** The usernames the demo seed creates, so setup can say when a database still has them. */
export const DEMO_USERNAMES: readonly string[] = SEED_USERS.map((u) => u.username);

const DEMO_PASSWORDS: ReadonlySet<string> = new Set(SEED_USERS.map((u) => u.password));

/**
 * Why `password` can't protect the first Admin, or null: the usual rule, and never one of the demo
 * passwords, which are published in the README and the source.
 */
export function checkFirstAdminPassword(password: string): string | null {
  return (
    checkPassword(password) ??
    (DEMO_PASSWORDS.has(password)
      ? 'That password is published for the demo accounts. Choose another one.'
      : null)
  );
}

/** The first account: an active Admin, `u-1`, like the first account the app would add. */
export function firstAdmin(draft: FirstAdminDraft): Result<UserAccount> {
  const problem =
    checkUsername(draft.username) ??
    checkName(draft.displayName) ??
    checkFirstAdminPassword(draft.password);
  if (problem) return fail(problem);
  return ok({
    id: 'u-1',
    username: draft.username.trim(),
    displayName: draft.displayName.trim(),
    role: 'admin',
    active: true,
    resignedAt: null,
    access: null,
  });
}

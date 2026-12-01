import { NO_ACCESS, PriceAccess } from './price-access';
import { fail, ok, Result } from './result';
import { AssignableRole, isProductStaff, Role } from './roles';

/** A user account as the browser sees it: never carries a password or hash. */
export interface UserAccount {
  id: string;
  username: string;
  /** The name of the person who uses the account. */
  displayName: string;
  role: Role;
  active: boolean;
  /** When the person resigned (ISO 8601); a resigned account is inactive for good. */
  resignedAt: string | null;
  /** Price book access of a Product Manager or Product Assistant; null for every other role. */
  access: PriceAccess | null;
}

/** Fixed sign-in failure messages, shared by the API and its tests. */
export const SIGN_IN_MESSAGES = {
  missing: 'Enter your username and password.',
  invalid: 'Invalid username or password.',
  inactive: 'This account is inactive. Contact an Admin.',
} as const;

export interface NewUserDraft {
  username: string;
  displayName: string;
  password: string;
  role: Role;
}

const USE_TRANSFER = 'Use "Transfer Accounting Head" to assign the Accounting Head role.';
const LAST_ADMIN = 'At least one active Admin account is required.';
const NOT_FOUND = 'Account not found.';

const sameUsername = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function activeAdmins(users: readonly UserAccount[]): number {
  return users.filter((u) => u.role === 'admin' && u.active).length;
}

function replace(
  users: readonly UserAccount[],
  id: string,
  change: Partial<UserAccount>,
): UserAccount[] {
  return users.map((u) => (u.id === id ? { ...u, ...change } : u));
}

export function accountingHead(users: readonly UserAccount[]): UserAccount | undefined {
  return users.find((u) => u.role === 'accounting-head');
}

export function addUser(users: readonly UserAccount[], draft: NewUserDraft): Result<UserAccount[]> {
  const username = draft.username.trim();
  if (!/^[a-z0-9._-]{3,32}$/i.test(username))
    return fail('Username must be 3–32 letters, numbers, dots, dashes or underscores.');
  if (users.some((u) => sameUsername(u.username, username)))
    return fail(`Username "${username}" is already taken.`);
  if (!draft.displayName.trim()) return fail('Display name is required.');
  if (draft.password.length < 8) return fail('Password must be at least 8 characters.');
  if (draft.role === 'accounting-head') return fail(USE_TRANSFER);
  const nextNumber = Math.max(0, ...users.map((u) => Number(u.id.replace(/^u-/, '')) || 0)) + 1;
  return ok([
    ...users,
    {
      id: 'u-' + nextNumber,
      username,
      displayName: draft.displayName.trim(),
      role: draft.role,
      active: true,
      resignedAt: null,
      access: isProductStaff(draft.role) ? NO_ACCESS : null,
    },
  ]);
}

export function changeRole(
  users: readonly UserAccount[],
  actorId: string,
  targetId: string,
  role: Role,
): Result<UserAccount[]> {
  const target = users.find((u) => u.id === targetId);
  if (!target) return fail(NOT_FOUND);
  if (role === 'accounting-head') return fail(USE_TRANSFER);
  if (target.role === 'accounting-head')
    return fail('Transfer the Accounting Head role to another account before changing this role.');
  if (target.role === role) return ok([...users]);
  if (actorId === targetId && target.role === 'admin')
    return fail('You cannot remove your own Admin role.');
  const next = replace(users, targetId, { role });
  if (activeAdmins(next) === 0) return fail(LAST_ADMIN);
  return ok(next);
}

export function transferAccountingHead(
  users: readonly UserAccount[],
  actorId: string,
  newHolderId: string,
  previousHolderRole: AssignableRole,
): Result<UserAccount[]> {
  const holder = users.find((u) => u.id === newHolderId);
  if (!holder) return fail(NOT_FOUND);
  if (!holder.active) return fail('Inactive accounts cannot become Accounting Head.');
  if (holder.role === 'accounting-head')
    return fail(`${holder.displayName} is already the Accounting Head.`);
  if (newHolderId === actorId) return fail('You cannot remove your own Admin role.');
  const previous = accountingHead(users);
  let next = replace(users, newHolderId, { role: 'accounting-head' });
  if (previous) next = replace(next, previous.id, { role: previousHolderRole });
  if (activeAdmins(next) === 0) return fail(LAST_ADMIN);
  return ok(next);
}

export function setUserActive(
  users: readonly UserAccount[],
  actorId: string,
  targetId: string,
  active: boolean,
): Result<UserAccount[]> {
  const target = users.find((u) => u.id === targetId);
  if (!target) return fail(NOT_FOUND);
  if (!active) {
    if (actorId === targetId) return fail('You cannot deactivate your own account.');
    if (target.role === 'accounting-head')
      return fail('Transfer the Accounting Head role before deactivating this account.');
  }
  const next = replace(users, targetId, { active });
  if (activeAdmins(next) === 0) return fail(LAST_ADMIN);
  return ok(next);
}

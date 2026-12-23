import { NO_ACCESS, PriceAccess, validateAccess } from '../price-books/price-access';
import { fail, ok, Result } from '../common/result';
import { AssignableRole, isProductStaff, PRODUCT_STAFF_ROLES, Role, ROLE_LABELS } from './roles';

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

/** Who is making a change: rules check what this account may do to which accounts. */
export type AccountActor = Pick<UserAccount, 'id' | 'role'>;

export type AccountStatus = 'active' | 'inactive' | 'resigned';

/** Fixed sign-in failure messages, shared by the API and its tests. */
export const SIGN_IN_MESSAGES = {
  missing: 'Enter your username and password.',
  invalid: 'Invalid username or password.',
  inactive: 'This account is inactive. Contact an Admin.',
  resigned: 'This account is closed because its owner resigned.',
} as const;

/** Sign-in refused during a cooldown; the wait is rounded up to whole minutes. */
export function signInLimitedMessage(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `Too many unsuccessful sign-ins. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

export interface NewUserDraft {
  username: string;
  displayName: string;
  password: string;
  role: Role;
  /** Price book access for a Product Manager or Product Assistant; ignored for other roles. */
  access?: PriceAccess;
}

/** Also what the API answers for an account the actor may not see. */
export const ACCOUNT_NOT_FOUND = 'Account not found.';
export const NAME_REQUIRED = 'Enter the name of the person who will use this account.';
const USE_TRANSFER = 'Use "Transfer Accounting Head" to assign the Accounting Head role.';
const USE_PRODUCT_HEAD_TRANSFER = 'Use "Transfer Product Head" to assign the Product Head role.';
const LAST_ADMIN = 'At least one active Admin account is required.';
const OWN_ADMIN = 'You cannot remove your own Admin role.';
const RESIGNED = 'Resigned accounts cannot be changed.';
export const ALREADY_USERNAME = 'That is already the username.';
export const OWN_PASSWORD_ADMINS_ONLY = 'Only an Admin can change their own password here.';
const MAX_NAME = 100;
const MIN_PASSWORD = 8;

const ALL_ROLES = Object.keys(ROLE_LABELS) as Role[];
const MANAGEABLE: Record<Role, readonly Role[]> = {
  admin: ALL_ROLES,
  'accounting-head': [],
  'product-head': PRODUCT_STAFF_ROLES,
  'product-manager': [],
  'product-assistant': [],
};
const ASSIGNABLE: Record<Role, readonly AssignableRole[]> = {
  admin: ['admin', 'product-manager', 'product-assistant'],
  'accounting-head': [],
  'product-head': PRODUCT_STAFF_ROLES,
  'product-manager': [],
  'product-assistant': [],
};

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

/** The access an account keeps (or starts with) in `role`: only staff carry access. */
function accessFor(role: Role, current: PriceAccess | null): PriceAccess | null {
  return isProductStaff(role) ? (current ?? NO_ACCESS) : null;
}

/** Why `username` can't name an account, or null. Whether it is taken is checked separately. */
export function checkUsername(username: string): string | null {
  return /^[a-z0-9._-]{3,32}$/i.test(username.trim())
    ? null
    : 'Username must be 3–32 letters, numbers, dots, dashes or underscores.';
}

/** What the activity log keeps instead of typed text that no account could have as its username. */
export const NOT_A_USERNAME = '(not a username)';

/**
 * A typed username as the activity log may keep it. Text that can't be a username is left out: it is
 * often a password typed into the wrong field.
 */
export function loggableUsername(typed: string): string {
  return checkUsername(typed) === null ? typed.trim() : NOT_A_USERNAME;
}

/** Why `name` can't be an account's name, or null. */
export function checkName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return NAME_REQUIRED;
  if (trimmed.length > MAX_NAME) return `Name must be ${MAX_NAME} characters or fewer.`;
  return null;
}

/** Why `password` can't be an account's password, or null. */
export function checkPassword(password: string): string | null {
  return password.length < MIN_PASSWORD
    ? `Password must be at least ${MIN_PASSWORD} characters.`
    : null;
}

/** The roles whose accounts `role` may see and manage on Accounts. */
export function manageableRoles(role: Role): readonly Role[] {
  return MANAGEABLE[role];
}

/** The roles `role` may give an account directly (the heads are only ever transferred). */
export function assignableRoles(role: Role): AssignableRole[] {
  return [...ASSIGNABLE[role]];
}

export function canManageAccount(actor: AccountActor, target: Pick<UserAccount, 'role'>): boolean {
  return MANAGEABLE[actor.role].includes(target.role);
}

/** The accounts the actor sees on Accounts. */
export function visibleAccounts(actor: AccountActor, users: readonly UserAccount[]): UserAccount[] {
  return users.filter((u) => canManageAccount(actor, u));
}

export function accountStatus(user: Pick<UserAccount, 'active' | 'resignedAt'>): AccountStatus {
  if (user.resignedAt) return 'resigned';
  return user.active ? 'active' : 'inactive';
}

export function accountingHead(users: readonly UserAccount[]): UserAccount | undefined {
  return users.find((u) => u.role === 'accounting-head');
}

export function productHead(users: readonly UserAccount[]): UserAccount | undefined {
  return users.find((u) => u.role === 'product-head');
}

/** The account the actor wants to change, if they may; otherwise "not found". */
function target(
  users: readonly UserAccount[],
  actor: AccountActor,
  targetId: string,
): Result<UserAccount> {
  const found = users.find((u) => u.id === targetId);
  return found && canManageAccount(actor, found) ? ok(found) : fail(ACCOUNT_NOT_FOUND);
}

/** A changeable (not resigned) account the actor manages. */
function changeable(
  users: readonly UserAccount[],
  actor: AccountActor,
  targetId: string,
): Result<UserAccount> {
  const found = target(users, actor, targetId);
  if (found.ok && found.value.resignedAt) return fail(RESIGNED);
  return found;
}

export function addUser(
  users: readonly UserAccount[],
  actor: AccountActor,
  draft: NewUserDraft,
  priceIds: readonly string[],
): Result<UserAccount[]> {
  const username = draft.username.trim();
  const usernameProblem = checkUsername(username);
  if (usernameProblem) return fail(usernameProblem);
  if (users.some((u) => sameUsername(u.username, username)))
    return fail(`Username "${username}" is already taken.`);
  const problem = checkName(draft.displayName) ?? checkPassword(draft.password);
  if (problem) return fail(problem);
  if (draft.role === 'accounting-head') return fail(USE_TRANSFER);
  if (draft.role === 'product-head') return fail(USE_PRODUCT_HEAD_TRANSFER);
  if (!ASSIGNABLE[actor.role].includes(draft.role))
    return fail(`You cannot create ${ROLE_LABELS[draft.role]} accounts.`);
  let access: PriceAccess | null = null;
  if (isProductStaff(draft.role)) {
    const checked = validateAccess(draft.access ?? NO_ACCESS, priceIds);
    if (!checked.ok) return checked;
    access = checked.value;
  }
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
      access,
    },
  ]);
}

export function changeRole(
  users: readonly UserAccount[],
  actor: AccountActor,
  targetId: string,
  role: Role,
): Result<UserAccount[]> {
  const found = changeable(users, actor, targetId);
  if (!found.ok) return found;
  const account = found.value;
  if (role === 'accounting-head') return fail(USE_TRANSFER);
  if (role === 'product-head') return fail(USE_PRODUCT_HEAD_TRANSFER);
  if (account.role === 'accounting-head')
    return fail('Transfer the Accounting Head role to another account before changing this role.');
  if (account.role === 'product-head')
    return fail('Transfer the Product Head role to another account before changing this role.');
  if (!ASSIGNABLE[actor.role].includes(role))
    return fail(`You cannot assign the ${ROLE_LABELS[role]} role.`);
  if (account.role === role) return ok([...users]);
  if (actor.id === targetId && account.role === 'admin') return fail(OWN_ADMIN);
  const next = replace(users, targetId, { role, access: accessFor(role, account.access) });
  if (activeAdmins(next) === 0) return fail(LAST_ADMIN);
  return ok(next);
}

/** Shared by both heads: one holder, the previous one gets `previousHolderRole`. */
function transferHead(
  users: readonly UserAccount[],
  actor: AccountActor,
  newHolderId: string,
  previousHolderRole: AssignableRole,
  head: 'accounting-head' | 'product-head',
): Result<UserAccount[]> {
  const label = ROLE_LABELS[head];
  const other = head === 'accounting-head' ? 'product-head' : 'accounting-head';
  if (actor.role !== 'admin') return fail(`Only an Admin can transfer the ${label} role.`);
  const holder = users.find((u) => u.id === newHolderId);
  if (!holder) return fail(ACCOUNT_NOT_FOUND);
  if (!holder.active) return fail(`Inactive accounts cannot become ${label}.`);
  if (holder.role === head) return fail(`${holder.displayName} is already the ${label}.`);
  if (holder.role === other)
    return fail(`Transfer the ${ROLE_LABELS[other]} role before making this account ${label}.`);
  if (newHolderId === actor.id) return fail(OWN_ADMIN);
  const previous = users.find((u) => u.role === head);
  let next = replace(users, newHolderId, { role: head, access: null });
  if (previous)
    next = replace(next, previous.id, {
      role: previousHolderRole,
      access: accessFor(previousHolderRole, null),
    });
  if (activeAdmins(next) === 0) return fail(LAST_ADMIN);
  return ok(next);
}

export function transferAccountingHead(
  users: readonly UserAccount[],
  actor: AccountActor,
  newHolderId: string,
  previousHolderRole: AssignableRole,
): Result<UserAccount[]> {
  return transferHead(users, actor, newHolderId, previousHolderRole, 'accounting-head');
}

export function transferProductHead(
  users: readonly UserAccount[],
  actor: AccountActor,
  newHolderId: string,
  previousHolderRole: AssignableRole,
): Result<UserAccount[]> {
  return transferHead(users, actor, newHolderId, previousHolderRole, 'product-head');
}

export function setUserActive(
  users: readonly UserAccount[],
  actor: AccountActor,
  targetId: string,
  active: boolean,
): Result<UserAccount[]> {
  const found = target(users, actor, targetId);
  if (!found.ok) return found;
  const account = found.value;
  if (account.resignedAt)
    return fail(
      active
        ? 'Resigned accounts cannot be reactivated. Create a new account for this person.'
        : RESIGNED,
    );
  if (!active) {
    if (actor.id === targetId) return fail('You cannot deactivate your own account.');
    if (account.role === 'accounting-head')
      return fail('Transfer the Accounting Head role before deactivating this account.');
    if (account.role === 'product-head')
      return fail('Transfer the Product Head role before deactivating this account.');
  }
  const next = replace(users, targetId, { active });
  if (activeAdmins(next) === 0) return fail(LAST_ADMIN);
  return ok(next);
}

/**
 * Closes a Product Manager or Product Assistant account for good: it can't sign in or be
 * reactivated and loses its access, but stays listed with its name and history.
 */
export function resignUser(
  users: readonly UserAccount[],
  actor: AccountActor,
  targetId: string,
  now: Date,
): Result<UserAccount[]> {
  const found = target(users, actor, targetId);
  if (!found.ok) return found;
  const account = found.value;
  if (!isProductStaff(account.role))
    return fail('Only Product Manager and Product Assistant accounts can be marked Resigned.');
  if (account.resignedAt) return fail(`${account.displayName} has already resigned.`);
  return ok(
    replace(users, targetId, {
      active: false,
      resignedAt: now.toISOString(),
      access: NO_ACCESS,
    }),
  );
}

export function renameUser(
  users: readonly UserAccount[],
  actor: AccountActor,
  targetId: string,
  name: string,
): Result<UserAccount[]> {
  const found = changeable(users, actor, targetId);
  if (!found.ok) return found;
  const problem = checkName(name);
  if (problem) return fail(problem);
  return ok(replace(users, targetId, { displayName: name.trim() }));
}

/**
 * A new username for an account the actor manages: the rule for new usernames, unique ignoring
 * capitals. A change of capitals only is allowed.
 */
export function changeUsername(
  users: readonly UserAccount[],
  actor: AccountActor,
  targetId: string,
  username: string,
): Result<UserAccount[]> {
  const found = changeable(users, actor, targetId);
  if (!found.ok) return found;
  const wanted = username.trim();
  const problem = checkUsername(wanted);
  if (problem) return fail(problem);
  if (wanted === found.value.username) return fail(ALREADY_USERNAME);
  if (users.some((u) => u.id !== targetId && sameUsername(u.username, wanted)))
    return fail(`Username "${wanted}" is already taken.`);
  return ok(replace(users, targetId, { username: wanted }));
}

/** Only an Admin changes their own password on Accounts; everyone else's is set for them. */
export function canChangeOwnPassword(actor: Pick<UserAccount, 'role'>): boolean {
  return actor.role === 'admin';
}

/** Checks a password reset; the list itself doesn't change (the API stores the new hash). */
export function checkPasswordReset(
  users: readonly UserAccount[],
  actor: AccountActor,
  targetId: string,
  password: string,
): Result<UserAccount[]> {
  const found = changeable(users, actor, targetId);
  if (!found.ok) return found;
  const problem = checkPassword(password);
  if (problem) return fail(problem);
  return ok([...users]);
}

/** Replaces a Product Manager's or Product Assistant's price book access. */
export function setAccess(
  users: readonly UserAccount[],
  actor: AccountActor,
  targetId: string,
  access: PriceAccess,
  priceIds: readonly string[],
): Result<UserAccount[]> {
  const found = target(users, actor, targetId);
  if (!found.ok) return found;
  if (!isProductStaff(found.value.role))
    return fail('Only Product Manager and Product Assistant accounts have price book access.');
  if (found.value.resignedAt) return fail(RESIGNED);
  const checked = validateAccess(access, priceIds);
  if (!checked.ok) return checked;
  return ok(replace(users, targetId, { access: checked.value }));
}

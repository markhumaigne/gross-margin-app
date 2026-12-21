# Edit usernames, and an Admin's own password: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On Accounts, an Admin (any account) and the Product Head (their team) can change a username; an Admin can change their own password; Activity follows the account across username changes.

**Architecture:** The username rule joins the other account rules in `shared/accounts/user-accounts.ts` and runs through `AccountsService.mutate` like **Name**. An Admin's own password goes through a small `OwnPasswordService` that checks the current password and the sign-in pause, then writes through a new public `AccountsService.changeOwnPassword`. The Activity log filters by `actorId` (account) as well as by username.

**Tech Stack:** NestJS 11 + Prisma 7 (backend), Angular 21 (frontend), zod, bcryptjs, the repo's own test harness (`shared/testing/harness`), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-21-edit-username-own-password-design.md` (issue #45).

## Global Constraints

- Branch `feat/45-edit-username-own-password`; every commit message ends with `(#45)` and the `Co-Authored-By` trailer.
- No migration. Account routes are under `/api/users` (`AccountsController`, `@RequirePermission('users')`).
- Exact messages: "That is already the username." · "The current password is not correct." · "Only an Admin can change their own password here." · existing `Username "<u>" is already taken.` · existing `checkUsername` / `checkPassword` messages.
- New activity actions: `account.username-changed` (label "Changed username"), `account.password-changed` (label "Changed own password"), group `Accounts`.
- Passwords and hashes never reach the activity log or a response.
- Database and browser tests run only against a throwaway database: set `DATABASE_URL`, `DIRECT_URL`, `TEST_DATABASE_URL`, `TEST_DIRECT_URL` and `AUTH_SECRET` in the shell; never the shared Supabase.
- Checks: `npm run test -w backend`, `npm run test -w frontend`, `npm run test:db -w backend`, `npm run test:e2e`, `npm run build`. A clean `test:db` run is one short: the known flaky check "unlocking makes the book and its Support editable again; it can be locked again".

## Review Focus

1. An Admin changes their own username: they stay signed in, the header shows the new username, the next request works (Task 5, browser test).
2. A username that differs only in capitals from *another* account's (`Accounting` when `accounting` exists elsewhere) is refused as taken (Task 1).
3. A typed username with spaces around it (`"  karen "`) is stored as `karen` (Task 1).
4. Old links `/activity?person=<username>` still filter by that username (Task 4).
5. A Product Head filtering Activity by an Admin's account id sees nothing (visibility still applies) (Task 4).

---

### Task 1: Account rules and activity vocabulary

**Files:**
- Modify: `shared/accounts/user-accounts.ts`, `shared/accounts/api.ts`, `shared/activity/activity.ts`, `backend/src/activity/describe.ts`
- Test: `shared/accounts/user-accounts.spec.ts`, `backend/src/activity/activity.spec.ts`

**Interfaces:**
- Produces: `changeUsername(users: readonly UserAccount[], actor: AccountActor, targetId: string, username: string): Result<UserAccount[]>`; `canChangeOwnPassword(actor: Pick<UserAccount, 'role'>): boolean`; `OWN_PASSWORD_ADMINS_ONLY` and `ALREADY_USERNAME` message constants (exported); `ChangeUsernameRequest { username: string }`, `ChangeOwnPasswordRequest { currentPassword: string; newPassword: string }`, `ChangeOwnPasswordResponse { token: string; accounts: UserAccount[] }` in `shared/accounts/api.ts`; the two actions in `ACTIVITY_ACTIONS`; `describeAccountChanges` emits a `Username` change for an existing account.

- [ ] **Step 1: Write the failing tests** in `user-accounts.spec.ts` (fixtures `USERS`, `ADMIN` u-1, `HEAD` u-3 already exist; u-4 is a Product Manager, u-2 the Accounting Head):

```ts
test('usernames are changed by whoever manages the account', () => {
  assert.equal(find(expectOk(changeUsername(USERS, ADMIN, 'u-2', '  karen ')), 'u-2').username, 'karen');
  assert.equal(find(expectOk(changeUsername(USERS, ADMIN, 'u-1', 'mark0101')), 'u-1').username, 'mark0101');
  assert.equal(find(expectOk(changeUsername(USERS, HEAD, 'u-4', 'maria')), 'u-4').username, 'maria');
  assert.equal(expectFail(changeUsername(USERS, HEAD, 'u-1', 'boss')), 'Account not found.');
  assert.equal(expectFail(changeUsername(USERS, { id: 'u-4', role: 'product-manager' }, 'u-5', 'x1x')), 'Account not found.');
  assert.equal(expectFail(changeUsername(USERS, ADMIN, 'u-4', 'Accounting')), 'Username "Accounting" is already taken.');
  assert.equal(find(expectOk(changeUsername(USERS, ADMIN, 'u-2', 'Accounting')), 'u-2').username, 'Accounting');
  assert.equal(expectFail(changeUsername(USERS, ADMIN, 'u-2', 'accounting')), 'That is already the username.');
  assert.equal(expectFail(changeUsername(USERS, ADMIN, 'u-2', 'a b')), 'Username must be 3–32 letters, numbers, dots, dashes or underscores.');
  const resigned = expectOk(resignUser(USERS, ADMIN, 'u-4', NOW));
  assert.equal(expectFail(changeUsername(resigned, ADMIN, 'u-4', 'maria')), 'Resigned accounts cannot be changed.');
});

test('only an Admin may change their own password here', () => {
  assert.equal(canChangeOwnPassword({ role: 'admin' }), true);
  for (const role of ['accounting-head', 'product-head', 'product-manager', 'product-assistant'] as const)
    assert.equal(canChangeOwnPassword({ role }), false);
});
```

In `backend/src/activity/activity.spec.ts`: `describeAccountChanges(before, after)` for one account whose username went `accounting` → `karen` returns exactly `[{ field: 'Username', item: 'accounting', before: 'accounting', after: 'karen' }]`; and `actionLabel('account.username-changed') === 'Changed username'`, `actionLabel('account.password-changed') === 'Changed own password'`.

- [ ] **Step 2: Run** `npm run test -w backend` and `npm run test -w frontend`. Expected: FAIL (`changeUsername` not exported; no Username change).

- [ ] **Step 3: Implement.** `changeUsername` next to `renameUser`: `changeable()`, then `checkUsername`, then the trimmed value equal to the current username (exact) → `ALREADY_USERNAME`, then another account (`u.id !== targetId`) with the same lower-cased username → the existing taken message (reuse the string `addUser` builds), then `replace(users, targetId, { username: trimmed })`. `canChangeOwnPassword` returns `actor.role === 'admin'`. Add the two `ACTIVITY_ACTIONS` entries after `'account.password-reset'`. In `describeAccountChanges`, for an existing account, prepend the `Username` change when `previous.username !== user.username`.

- [ ] **Step 4: Run** both unit suites. Expected: PASS (all checks).

- [ ] **Step 5: Commit** `feat: account rules for changing a username and an Admin's own password (#45)`.

### Task 2: Change a username through the API

**Files:**
- Modify: `backend/src/accounts/accounts.service.ts`, `backend/src/accounts/accounts.controller.ts`
- Test: `backend/src/accounts/accounts.db.spec.ts`

**Interfaces:**
- Consumes: `changeUsername`, `ChangeUsernameRequest` (Task 1).
- Produces: `AccountsService.changeUsername(actor: UserAccount, targetId: string, username: string): Promise<UserAccount[]>`; `PATCH /api/users/:id/username` body `{ username }` (zod: `z.object({ username: z.string().max(100) }).strict()`), answering the accounts list.

- [ ] **Step 1: Write the failing database tests** (use the file's `service(db)` and `freshDb()`; `AuthService` is built as in the existing "an added account signs in" test):

```ts
test('a changed username signs in, the old one does not, and the session survives', async () => {
  // admin (u-1) changes u-2 "accounting" to "karen"
  // signIn('karen', 'Accounting123!') succeeds; signIn('accounting', 'Accounting123!') → 401 'Invalid username or password.'
  // repository.findForSession('u-2') still returns the account (sessions are by id)
  // the last activity row: action 'account.username-changed', targets ['accounting', 'karen'],
  //   summary 'Account accounting (<name>): username accounting → karen',
  //   changes [{ field: 'Username', item: 'accounting', before: 'accounting', after: 'karen' }]
});

test('two accounts changed to the same username at once: one is refused', async () => {
  // Promise.allSettled of changeUsername(admin, 'u-4', 'maria') and changeUsername(admin, 'u-5', 'maria')
  // exactly one fulfilled; the other rejected with message 'Username "maria" is already taken.'
});

test('the Product Head changes their team’s usernames only', async () => {
  // head (u-3) → u-4 'maria' succeeds; head → u-1 rejects with 'Account not found.' (NotFoundException) and is logged refused
});
```

- [ ] **Step 2: Run** `npm run test:db -w backend`. Expected: the three new checks FAIL.

- [ ] **Step 3: Implement** `changeUsername` with `this.mutate`: action `account.username-changed`, targets `[old username (via usernameOf), username.trim()]`, summary `` `${labelOf(...)}: username ${old} → ${username.trim()}` ``, rule `changeUsername`. No unique-index handling is needed: `mutate` holds `USERS_LOCK`, so the second change sees the first. Controller: `@Patch(':id/username')` next to `rename`.

- [ ] **Step 4: Run** `npm run test:db -w backend` and `npm run test -w backend`. Expected: PASS (apart from the known flaky check).

- [ ] **Step 5: Commit** `feat: the API changes a username, logged, without signing anyone out (#45)`.

### Task 3: An Admin changes their own password

**Files:**
- Create: `backend/src/accounts/own-password.service.ts`
- Modify: `backend/src/accounts/accounts.service.ts`, `backend/src/accounts/accounts.controller.ts`, `backend/src/app.module.ts`
- Test: `backend/src/accounts/own-password.db.spec.ts`

**Interfaces:**
- Consumes: `canChangeOwnPassword`, `ChangeOwnPasswordRequest`, `ChangeOwnPasswordResponse`, `OWN_PASSWORD_ADMINS_ONLY` (Task 1); `SignInLimiter.retryAfter/failed/succeeded`, `SignInLimitedException` (`backend/src/auth/auth.service.ts`), `TokenService.sign`, `AccountsRepository.findForSignIn`.
- Produces: `AccountsService.changeOwnPassword(actor: UserAccount, hash: string): Promise<UserAccount[]>` (writes only); `OwnPasswordService.change(actor: UserAccount, currentPassword: string, newPassword: string): Promise<ChangeOwnPasswordResponse>`; `POST /api/users/me/password` (`@HttpCode(200)`, declared **before** `@Post(':id/password')`), zod `z.object({ currentPassword: z.string().max(200), newPassword: z.string().max(200) }).strict()`.

- [ ] **Step 1: Write the failing database tests** in `own-password.db.spec.ts` (build `OwnPasswordService` from the real repository, `AccountsService`, `ActivityLogService`, `new SignInLimiter()` and `new TokenService()` with `AUTH_SECRET` set):

```ts
test('an Admin changes their own password and gets a token newer than the change', async () => {
  // change(admin, 'Admin123!', 'NewPass123!') → { token, accounts }
  // tokens.verify(token).issuedAt >= (await repository.findForSession('u-1')).passwordChangedAt.getTime()
  // a token signed before the call has issuedAt < passwordChangedAt (so the guard refuses it)
  // signIn('admin', 'Admin123!') → 401; signIn('admin', 'NewPass123!') succeeds
  // activity: action 'account.password-changed', targets ['admin'], changes [{ field: 'Password', item: 'admin', before: null, after: 'Changed' }];
  //   JSON.stringify of every new row contains neither password nor '$2'
});

test('a wrong current password is refused, logged and counted', async () => {
  // change(admin, 'nope', 'NewPass123!') rejects 400 'The current password is not correct.'
  // a refused 'account.password-changed' row with that reason; password unchanged
  // after 5 wrong tries limiter.retryAfter('admin') > 0, and a 6th try (even with the right password) rejects with status 429
});

test('only an Admin may change their own password', async () => {
  // change(head u-3, 'Product123!', 'NewPass123!') rejects 403 'Only an Admin can change their own password here.', logged refused
  // change(admin, 'Admin123!', 'short') rejects 400 'Password must be at least 8 characters.'
});
```

- [ ] **Step 2: Run** `npm run test:db -w backend`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement.** `OwnPasswordService.change`, in order: not `canChangeOwnPassword` → `ForbiddenException(OWN_PASSWORD_ADMINS_ONLY)`; `limiter.retryAfter(actor.username) > 0` → `SignInLimitedException`; `checkPassword(newPassword)` problem → 400; `const retract = limiter.failed(actor.username)`, then `bcrypt.compare(currentPassword, hash from findForSignIn(actor.username))` (retract and rethrow if the lookup throws); no match → 400 (or `SignInLimitedException` if this failure started a pause); match → `limiter.succeeded`. Each refusal is recorded with `ActivityLogService.record({ actor: actorOf(actor), action: 'account.password-changed', targets: [actor.username], summary: 'Own password', result: 'refused', reason })`. Then hash with `BCRYPT_COST`, call `accounts.changeOwnPassword(actor, hash)`, and return `{ token: tokens.sign(actor.id), accounts }`; sign the token only after it returns. `AccountsService.changeOwnPassword` = `mutate` with action `account.password-changed`, rule `(users) => ok([...users])`, `passwordReset: { id: actor.id, hash }`, `extraChanges` Password "Changed". Register `OwnPasswordService` in `AppModule` providers; inject it into `AccountsController`.

- [ ] **Step 4: Run** `npm run test:db -w backend`, `npm run test -w backend`. Expected: PASS.

- [ ] **Step 5: Commit** `feat: an Admin changes their own password after giving the current one (#45)`.

### Task 4: Activity follows the account

**Files:**
- Modify: `shared/activity/activity.ts`, `backend/src/activity/activity-log.service.ts`, `backend/src/activity/activity-export.ts`, `backend/src/activity/activity.controller.ts`
- Test: `shared/activity/activity.spec.ts`, `backend/src/activity/activity.db.spec.ts`, `backend/src/activity/activity.spec.ts`

**Interfaces:**
- Produces: `ActivityFilter.account?: string` (an account id); `ActivityPerson { accountId: string | null; username: string; name: string }`; `validateActivityFilter` reads `account` (trimmed, max 100); `describeFilter(filter: ActivityFilter, accountLabel?: string): string`; `FILTER_LABELS.account = 'Person'`.

- [ ] **Step 1: Write the failing tests.**
  - `shared/activity/activity.spec.ts`: `validateActivityFilter({ account: ' u-2 ' })` deep-equals `{ account: 'u-2' }`.
  - `backend/src/activity/activity.spec.ts`: `describeFilter({ account: 'u-2' }, 'Karen Labor (karen)') === 'Person: Karen Labor (karen)'`; without the label it shows `Person: u-2`.
  - `activity.db.spec.ts`, `test('an account’s entries stay together across a username change', ...)`: record an entry by u-2 as `accounting`, change u-2 to `karen` (Task 2), record another; `list(admin, { account: 'u-2' })` returns both; `list(admin, { person: 'accounting' })` returns only the first (Review Focus 4); `people(admin)` has exactly one entry with `accountId: 'u-2'`, `username: 'karen'`, and the latest name; an entry with `actorId: null`, username `ghost` (failed sign-in) appears as `{ accountId: null, username: 'ghost', ... }`; `list(productHead, { account: 'u-1' })` returns no entries (Review Focus 5).

- [ ] **Step 2: Run** the unit suites and `test:db`. Expected: FAIL.

- [ ] **Step 3: Implement.** `where()`: `if (filter.account) and.push({ actorId: filter.account })`. `people()`: `groupBy(['actorId', 'actorUsername', 'actorName'])`; key by `actorId ?? 'username:' + lower(actorUsername)`; keep the latest group per key; sort by username. The export endpoint resolves the label for `filter.account` from `people(viewer)` (`name (username)`) and passes it to `describeFilter`.

- [ ] **Step 4: Run** the unit suites and `test:db`. Expected: PASS.

- [ ] **Step 5: Commit** `feat: the activity log filters by account, across username changes (#45)`.

### Task 5: Accounts page: Username, own Password, Activity link

**Files:**
- Modify: `frontend/src/app/features/accounts/accounts.component.ts`, `accounts.component.html`, `frontend/src/app/features/accounts/user-accounts.service.ts`, `frontend/src/app/core/auth.service.ts`
- Test: `e2e/accounts/users.spec.ts`

**Interfaces:**
- Consumes: `PATCH /api/users/:id/username`, `POST /api/users/me/password`, `canChangeOwnPassword`, request/response types (Tasks 1–3).
- Produces: `UserAccountsService.changeUsername(targetId: string, username: string): Promise<Result<UserAccount[]>>`, `UserAccountsService.changeOwnPassword(currentPassword: string, newPassword: string): Promise<Result<UserAccount[]>>`; `AuthService.updateUser(account: UserAccount): void` (replaces the signed-in user when the id matches), `AuthService.replaceToken(token: string): void` (memory and sessionStorage). `settle()` calls `auth.updateUser` with the signed-in account's row from every list it stores, so the header follows own name and username changes.

- [ ] **Step 1: Write the failing browser tests** in `e2e/accounts/users.spec.ts`:

```ts
test('Admin changes a username; the person signs in with the new one', async ({ page }) => {
  // signIn(page); Accounts; click aria-label 'Edit username of productmanager'; fill 'New username' 'maria'; Save
  // notice contains 'maria'; signOut; signIn(page, 'productmanager', ...) shows 'Invalid username or password.'; signIn(page, 'maria', <its password>) succeeds
});

test('Admin changes their own username and stays signed in', async ({ page }) => {
  // 'Edit username of admin' → 'chief'; header shows 'chief' without a reload; then open Price books: it loads (Review Focus 1)
});

test('Admin changes their own password and stays signed in', async ({ page }) => {
  // own row: click Password; fill 'Current password', 'New password', 'New password again'; Save
  // still on Accounts and a reload keeps the session; signOut; old password refused; new password signs in
  // mismatched 'New password again' shows an error and sends nothing
});

test('Activity on Accounts follows the account after a username change', async ({ page }) => {
  // sign in once as accounting, sign out; as admin change accounting → karen; sign in once as karen, sign out;
  // as admin click 'Activity of karen': URL has ?account=u-2 and the list shows both
  // 'Signed in as accounting' and 'Signed in as karen'
});
```

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the four new tests FAIL.

- [ ] **Step 3: Implement.** Dialog kinds `'username'` (field "New username", prefilled with the username) and `'own-password'` (fields "Current password", "New password", "New password again"; the two new ones must match before sending, else show "The new passwords do not match."). Buttons: **Username** (`aria-label` `'Edit username of ' + user.username`) after **Name** for every non-resigned row; **Password** on the own row only when `canChangeOwnPassword(currentUser)`. On own-password success: `auth.replaceToken(token)`, store `accounts`, notice "Your password is changed. Other sessions are signed out." **Activity** link `queryParams` becomes `{ account: user.id }`.

- [ ] **Step 4: Run** `npm run test:e2e`, `npm run test -w frontend`, `npm run build`. Expected: PASS.

- [ ] **Step 5: Commit** `feat: Accounts changes usernames and an Admin's own password (#45)`.

### Task 6: Activity log page Person filter, and docs

**Files:**
- Modify: `frontend/src/app/features/activity/activity.component.ts`, `activity.component.html`, `frontend/src/app/features/activity/activity-log.service.ts`, `README.md`, `ARCHITECTURE.md` (only if it lists account actions)
- Test: `e2e/activity/activity.spec.ts`

**Interfaces:**
- Consumes: `ActivityFilter.account`, `ActivityPerson.accountId` (Task 4).
- Produces: Person select option values `personKey(p: ActivityPerson): string` = `account:<id>` or `person:<username>`, mapped back to `filter.account` / `filter.person`; the page reads `?account=` and `?person=`.

- [ ] **Step 1: Write the failing browser test** in `e2e/activity/activity.spec.ts`: `test('the Person filter shows one entry per account after a username change', ...)`: change `productmanager` → `maria` via the API (`apiToken` helper), sign in as `maria` once, then as admin open Activity log: the Person select has one option for that account, labelled with its current name and `maria`; choosing it lists entries made as `productmanager` and as `maria`. And `/activity?person=productmanager` still lists only the old entries.

- [ ] **Step 2: Run** `npm run test:e2e`. Expected: FAIL.

- [ ] **Step 3: Implement** the select values with `personKey`, the two query parameters, and the unknown-value fallback option for `?account=` (label: the id), as it exists for `?person=`. README: in **Accounts and access**, one paragraph on **Username** (who may change whose, nobody is signed out, Activity follows the account) and on an Admin's own **Password** (current password, other sessions signed out, Admins only); in **Activity log**, the Person filter follows the account and the two new actions.

- [ ] **Step 4: Run** every check in Global Constraints. Expected: all pass (`test:db` one short with the known flaky check).

- [ ] **Step 5: Commit** `feat: the Activity log's Person filter follows the account; README (#45)`.

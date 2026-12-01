# Product Head, Product Manager and Product Assistant Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Product Team role with Product Head / Product Manager / Product Assistant,
let the Product Head (and Admins) manage staff accounts and their Price ID access, and enforce that
access in every price book route.

**Architecture:** Pure rules in `shared/domain` (roles, account rules, price access) are used by
both the NestJS API and the Angular pages. The API applies account rules in
`AccountsService.mutate` and price access in `PricingService` inside the change's transaction,
logging through the existing `ActivityLogService`. Grants are two Postgres tables with cascading
foreign keys.

**Tech Stack:** TypeScript, NestJS 11, Prisma 7 (PostgreSQL / Supabase), Angular 21, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-01-product-roles-design.md`

## Global Constraints

- Roles: `admin`, `accounting-head`, `product-head`, `product-manager`, `product-assistant`;
  labels Admin, Accounting Head, Product Head, Product Manager, Product Assistant.
- Price types: PS "External promotion with supplier support", PI "Internal promotion", PL "Managed price".
- Out-of-access price book → 404 `Price book not found.`; an account outside the actor's reach →
  404 `Account not found.`.
- Never run migrations against `DIRECT_URL` (the real database); only `npm run db:test:prepare -w backend`.
- Every account / price book change is logged in the same transaction as the change (existing rule).
- Copy: name label **Name**, hint "The person who will use this account"; required-name error
  `Enter the name of the person who will use this account.`
- Resigned sign-in message: `This account is closed because its owner resigned.`
- Formatting: Prettier config in the repo (`npm run format`).

## Review Focus

1. A PM granted only `PL000013` sends `PUT /api/price-books/PL000030` directly → 404, book
   unchanged, refusal logged. (Task 6 test `out-of-access writes are refused as not found`.)
2. The snapshot returned by a *write* (not just `GET /api/pricing`) leaks hidden books → must be
   filtered. (Task 6 test `write responses only carry visible books`.)
3. Delete `PL000034` (highest PL), create a new PL book that reuses the ID → the old grant must not
   carry over. (Task 6 test `a reused Price ID does not inherit grants`.)
4. Product Head calls `PATCH /api/users/u-1/active` (an Admin) → 404, nothing changes. (Task 4
   test `the Product Head cannot reach Admin accounts`.)
5. A token issued before a password reset keeps working → must be refused. (Task 5 test
   `a password reset ends existing sessions`.)

---

### Task 1: Database: grants tables, resigned/password columns, role migration

**Files:**
- Create: `backend/prisma/migrations/20261202000000_product_roles/migration.sql`
- Modify: `backend/prisma/schema.prisma` (User, PriceBook, new PriceTypeGrant, PriceBookGrant)
- Test: `backend/test/db-schema.ts`

**Interfaces:**
- Produces: Prisma models `PriceTypeGrant { userId, priceType }` (`price_type_grants`),
  `PriceBookGrant { userId, priceBookId }` (`price_book_grants`); `User.resignedAt: DateTime?`,
  `User.passwordChangedAt: DateTime?`, relations `User.typeGrants`, `User.bookGrants`,
  `PriceBook.grants`.

- [ ] **Step 1: Write the failing tests** in `db-schema.ts`:
  `the database refuses a second Product Head` (create two `product-head` users → second rejects),
  `the database refuses a resigned account that is active` (`resignedAt` set, `active: true` → rejects),
  `deleting a price book removes its grants` (grant `PL000013` to a user, delete the book, grant rows = 0),
  `the role check accepts the new roles and refuses product-team`.
- [ ] **Step 2: Run** `npm run test:db -w backend` → FAIL (columns/tables missing).
- [ ] **Step 3: Write the migration.** Order: (1) `DO` block that raises before any change when
  more than one `product-team` account exists, or one exists alongside a `product-head`; the message
  names the usernames and points to README "Moving Product Team accounts"; (2) columns, tables,
  FKs (`ON DELETE CASCADE` to `users` and `price_books`), index on `price_book_grants(price_book_id)`;
  (3) CHECK `price_type IN ('PL','PS','PI')`, CHECK `resigned_at IS NULL OR active = false`;
  (4) drop `users_role_check` IF EXISTS, `UPDATE users SET role='product-head' WHERE role='product-team'`,
  re-add `users_role_check` with the five roles; (5) partial unique index
  `users_one_product_head_key ON users(role) WHERE role = 'product-head'`; (6) RLS on both new tables.
  Update `schema.prisma` to match and the role doc comment.
- [ ] **Step 4: Migrate the test schema.** If `db:test:prepare` stops on leftover `product-team`
  test accounts, delete the test schema's non-seed users once (test schema only) and rerun.
- [ ] **Step 5: Run** `npm run test:db -w backend` → the four new tests PASS (other tests may fail
  until Task 2 renames the role).
- [ ] **Step 6: Commit** `feat: grants tables, resigned status and Product Head migration (#3)`.

### Task 2: Roles, permissions and seed accounts

**Files:**
- Modify: `shared/domain/roles.ts`, `shared/seed/users.ts`, `backend/src/database/seed.ts`,
  `backend/src/database/mappers.ts` (`userFromRow`), `backend/src/auth/permissions.ts`
  (`DENIED_MESSAGES['price-book-import']`), every `product-team` reference in backend/frontend
  source and tests.
- Create: `shared/domain/price-access.ts` (types only in this task: `PriceAccess`, `PRICE_TYPES`,
  `PRICE_TYPE_LABELS`, `NO_ACCESS`)
- Test: `frontend/test/core.test.ts`, `frontend/test/user-accounts.test.ts`

**Interfaces:**
- Produces (`roles.ts`): `Role` (five roles); `AssignableRole = 'admin' | 'product-manager' |
  'product-assistant'`; `Permission = 'calculator' | 'price-books' | 'price-book-import' | 'users'`;
  `PRODUCT_STAFF_ROLES = ['product-manager','product-assistant'] as const`;
  `isProductStaff(role: Role | null | undefined): boolean`; `teamRoles('product-head')` =
  `['product-head','product-manager','product-assistant']`; `activityScope`: product-head `team`,
  staff `own`. Permissions per the spec's table. Home `/price-books` for product roles.
- Produces (`user-accounts.ts`): `UserAccount` gains `resignedAt: string | null` and
  `access: PriceAccess | null` (non-null only for staff).
- Produces (`price-access.ts`): `interface PriceAccess { types: PriceIdPrefix[]; priceIds: string[] }`,
  `PRICE_TYPES: readonly PriceIdPrefix[] = ['PS','PI','PL']`, `PRICE_TYPE_LABELS`, `NO_ACCESS`.
- Seed: `u-3 productteam` → `product-head` "Demo Product Head"; `u-4 productmanager` /
  `ProductManager123!` / product-manager "Demo Product Manager" / access `{types:['PL'], priceIds:[]}`;
  `u-5 productassistant` / `ProductAssistant123!` / product-assistant "Demo Product Assistant" /
  access `{types:[], priceIds:['PL000013']}`. `insertSeed` writes their grants.

- [ ] **Step 1: Update tests:** `role permissions match the access matrix` (new matrix incl.
  `price-book-import` only for admin and product-head), `seed accounts match the development
  credentials` (five accounts), `activity scope by role` (product-head team incl. product-head).
- [ ] **Step 2: Run** `npm test -w frontend` → FAIL.
- [ ] **Step 3: Implement** the role changes, `userFromRow` (reads `typeGrants`/`bookGrants` when
  included, sorted; `access` null for non-staff; `resignedAt` ISO or null), seed, and rename every
  `product-team` usage (tests switch to `product-head` or staff roles as their intent needs).
- [ ] **Step 4: Run** `npm test` and `npm run test:db -w backend` → PASS; `npm run build -w backend` compiles.
- [ ] **Step 5: Commit** `feat: Product Head, Product Manager and Product Assistant roles (#3)`.

### Task 3: Price access rules and automatic Price ID type

**Files:**
- Modify: `shared/domain/price-access.ts`, `shared/domain/price-books.ts`
  (`PriceBookDraft.autoPrefix?`, `PricingSnapshot.access?`, `savePriceBook`, `emptyDraft`),
  `backend/src/pricing/pricing.schemas.ts` (`autoPrefix` optional enum)
- Test: `frontend/test/price-books.test.ts` (new `price access` tests)

**Interfaces:**
- Produces:
  - `type PriceBookAccess = { kind: 'all' } | ({ kind: 'granted' } & PriceAccess)`
  - `priceBookAccess(user: Pick<UserAccount,'role'|'access'>): PriceBookAccess` — granted for
    staff (`access ?? NO_ACCESS`), all otherwise
  - `canOpenPriceBook(access: PriceBookAccess, priceId: string): boolean`
  - `creatableTypes(access: PriceBookAccess): PriceIdPrefix[]` (in PRICE_TYPES order)
  - `visiblePriceBooks<T extends { id: string }>(access, books: readonly T[]): T[]`
  - `interface PricingAccess { all: boolean; createTypes: PriceIdPrefix[]; canImport: boolean }`
  - `pricingAccess(user: Pick<UserAccount,'role'|'access'>): PricingAccess`
  - `normalizeAccess(access: PriceAccess): PriceAccess` (upper-case, unique, sorted)
  - `validateAccess(access: PriceAccess, existingPriceIds: readonly string[]): Result<PriceAccess>`
    (`Unknown Price ID type.` / `Price ID PS000099 does not exist.`)
  - `describeAccess(access: PriceAccess | null): string` → `No access`, `PS, PI`,
    `PS + 2 Price IDs`, `1 Price ID`
  - `PriceBookDraft.autoPrefix?: PriceIdPrefix` (default PL); `PricingSnapshot.access?: PricingAccess`
- [ ] **Step 1: Write failing tests:** granted-by-type opens every book of the type; granted
  `PL000013` opens only it; `creatableTypes` ignores Price ID grants; admin/product-head/accounting
  see all; `savePriceBook` with `autoId` + `autoPrefix: 'PS'` assigns the next PS number;
  `validateAccess` refuses unknown IDs; `describeAccess` strings above.
- [ ] **Step 2: Run** `npm test -w frontend` → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: price access rules and automatic Price ID type (#3)`.

### Task 4: Account rules and accounts API

**Files:**
- Modify: `shared/domain/user-accounts.ts`, `shared/domain/activity.ts` (actions),
  `shared/api.ts`, `backend/src/accounts/*`, `backend/src/activity/describe.ts`
- Test: `frontend/test/user-accounts.test.ts`, `backend/test/db-accounts.ts`, `backend/test/accounts.test.ts`

**Interfaces:**
- Produces (`user-accounts.ts`), every rule taking `actor: Pick<UserAccount,'id'|'role'>`:
  `ACCOUNT_NOT_FOUND = 'Account not found.'`; `manageableRoles(role): readonly Role[]` (admin: all;
  product-head: staff); `assignableRoles(role): AssignableRole[]`; `visibleAccounts(actor, users)`;
  `accountStatus(u): 'active' | 'inactive' | 'resigned'`;
  `addUser(users, actor, draft: NewUserDraft, priceIds: readonly string[])` (`NewUserDraft.access?`);
  `changeRole(users, actor, targetId, role)`; `transferAccountingHead(users, actor, newHolderId, previous: AssignableRole)`;
  `transferProductHead(users, actor, newHolderId, previous: AssignableRole)`;
  `setUserActive(users, actor, targetId, active)`; `resignUser(users, actor, targetId, now: Date)`;
  `renameUser(users, actor, targetId, name)`; `checkPasswordReset(users, actor, targetId, password)`;
  `setAccess(users, actor, targetId, access, priceIds)` — all `Result<UserAccount[]>`.
- Produces (activity): `account.resigned`, `account.password-reset`, `account.access-changed`,
  `account.product-head-transferred`, `account.renamed`.
- Produces (API): `GET /api/users`, `POST /api/users`, `POST /api/users/accounting-head`,
  `POST /api/users/product-head`, `PATCH /api/users/:id/role|active|name`,
  `POST /api/users/:id/password|resign`, `PUT /api/users/:id/access`; request types
  `RenameRequest { displayName }`, `ResetPasswordRequest { password }`, `SetAccessRequest
  { types, priceIds }`, `TransferProductHeadRequest { newHolderId, previousHolderRole }`.
- Produces (repository): `findForSession(id): Promise<{ account: UserAccount; passwordChangedAt: Date | null } | null>`,
  `addBookGrant(db, userId, priceBookId): Promise<void>`; `list`/`findById`/`findForSignIn` include grants.
- `AccountsService.mutate` takes `USERS_LOCK` then `PRICING_LOCK`, passes existing Price IDs to the
  rule, maps `ACCOUNT_NOT_FOUND` to 404, splits access rows of `account.created` into an
  `account.access-changed` entry, adds changed Price IDs to targets, skips logging an unchanged
  `setAccess`, and writes `passwordHash` + `passwordChangedAt` for a reset.
- [ ] **Step 1: Write failing domain tests:** Product Head creates PM/PA but not Admin / heads;
  name required message; one Product Head (transfer keeps one holder; previous becomes chosen
  role, staff starts with no access); Product Head can't deactivate itself-as-head ("Transfer the
  Product Head role before deactivating this account."); resigned can't be reactivated; resign only
  staff; rename; reset password needs 8 chars and refuses resigned; setAccess refuses unknown IDs
  and non-staff; Product Head can't see/manage Admin (`Account not found.`); PM↔PA switch keeps
  access, leaving staff clears it; Accounting Head transfer refuses the Product Head as new holder.
- [ ] **Step 2: Write failing DB tests:** `the Product Head cannot reach Admin accounts` (404,
  nothing changed); `creating a PM with access logs created and access-changed`;
  `resigning removes grants and keeps the account`; `access changes are logged with Price IDs as
  targets`; `an unchanged access save writes no entry`; `Product Head transfer`.
- [ ] **Step 3: Run** both suites → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** `feat: Product Head manages staff accounts and their access (#3)`.

### Task 5: Sign-in and sessions

**Files:** Modify `backend/src/auth/auth.service.ts`, `auth.guard.ts`, `token.service.ts`,
`shared/domain/user-accounts.ts` (`SIGN_IN_MESSAGES.resigned`), `backend/test/helpers.ts`
(`authorize` patches `findForSession`). Test: `backend/test/db-auth.ts`, `backend/test/auth.test.ts`.

**Interfaces:** `TokenService.verify(token): { userId: string; issuedAt: number } | null`
(issuedAt = JWT `iat`, seconds). Guard refuses when `issuedAt < floor(passwordChangedAt / 1000)`
with 401 `Sign in again to continue.` and logs `auth.access-denied` (needed: `password reset`).

- [ ] **Step 1: Failing tests:** `a resigned account cannot sign in` (403, resigned message,
  logged); `a password reset ends existing sessions` (token from before → 401; new sign-in works).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: resigned accounts can't sign in; password reset ends sessions (#3)`.

### Task 6: Price books limited to each person's access

**Files:** Modify `backend/src/pricing/pricing.controller.ts`, `pricing.service.ts`,
`backend/src/app.module.ts` if needed. Test: `backend/test/db-pricing.ts`, `backend/test/pricing.test.ts`.

**Interfaces:**
- Consumes: Task 3 access rules, Task 4 `AccountsRepository.findById(id, tx)` / `addBookGrant`.
- Produces: `PricingService.snapshot(viewer: UserAccount): Promise<PricingSnapshot>` (filtered +
  `access`); every write takes the actor and returns a filtered snapshot; create/duplicate by staff
  insert the Price ID grant and log `account.access-changed` (summary
  `Added PS000022 to <name>'s access (created by them)`); `POST /api/price-books/import` requires
  `price-book-import`.
- Create refusal (no type grant): 403 `You can't create PS price books. Ask your Product Head for access.`
- [ ] **Step 1: Failing tests:** `the snapshot shows a PM only their books` (u-5 sees only
  PL000013; u-4 sees all PL); `out-of-access writes are refused as not found` (update, duplicate,
  setActive, remove on PL000030 by u-5: 404, unchanged, refused entry with the Price ID);
  `write responses only carry visible books`; `creating needs a type grant`; `a created or
  duplicated book joins the creator's access`; `a reused Price ID does not inherit grants`;
  `revoked access applies on the next request`; HTTP: `staff cannot import` (403).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: price books limited to each person's access (#3)`.

### Task 7: Price book screens

**Files:** Modify `frontend/src/app/core/pricing-workspace.service.ts` (`access` signal),
`pages/price-books/price-book-list.component.{ts,html}` (Import only with `canImport`, New only
with `createTypes`), `price-book-editor.component.{ts,html}` (automatic ID type select limited to
`createTypes`; manual ID outside `createTypes` shows `You can create only PS price books.`;
not-found copy `Check the Price ID. You can only open price books you have access to.`).
- [ ] **Step 1:** Implement; **Step 2:** `npm run build -w frontend` compiles; e2e in Task 9.
- [ ] **Step 3: Commit** `feat: price book screens follow each person's access (#3)`.

### Task 8: User accounts and Activity screens

**Files:** Modify `frontend/src/app/core/user-accounts.service.ts`, `pages/users/users.component.{ts,html}`,
`pages/activity/activity.component.ts` (`?person=` pre-filter), `layout/shell.component.ts` if needed.
- Users page per spec "Screens": Name column first; status Active / Inactive / Resigned · date;
  access summary (`describeAccess`); Admin cards Accounting Head + Product Head transfer; Add
  account with role limited to `assignableRoles` and access picker for staff; row actions Edit
  access (dialog: type checkboxes with labels + searchable Price ID checklist), Edit name, Reset
  password, Activate/Deactivate, Resign (confirm), Activity link (`/activity?person=<username>`).
- [ ] **Step 1:** Implement; **Step 2:** `npm run build -w frontend` compiles.
- [ ] **Step 3: Commit** `feat: User accounts page for the Product Head; activity per person (#3)`.

### Task 9: End-to-end tests and docs

**Files:** Modify `e2e/helpers.ts` (accounts), `e2e/access-control.spec.ts`, `e2e/users.spec.ts`,
`e2e/price-books.spec.ts`, `e2e/activity.spec.ts`, `e2e/calculator-insights.spec.ts`; Create
`e2e/product-roles.spec.ts`; Modify `README.md` (roles, seed accounts, rollout, "Moving Product
Team accounts"), `docs/superpowers/specs/2026-12-01-activity-log-design.md` note if stale.
- [ ] **Step 1: Write** `product-roles.spec.ts`: Product Head creates a PM with access to
  PL000013 only; PM sees only PL000013, no Import, `/price-books/PL000030` shows not found;
  Product Head resigns the PM (PM can't sign in), opens their activity.
- [ ] **Step 2: Run** `npm run test:e2e` → PASS (fix failures).
- [ ] **Step 3: Commit** `test: end-to-end Product Head flows; docs (#3)`.

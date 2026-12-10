# Accounts Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an **Accounts** page (`/accounts`) that lists existing accounts with every row action, and reduce **User accounts** (`/users`) to creating accounts (plus the Admin's role transfers).

**Architecture:** A new standalone `AccountsComponent` takes the accounts table, the row actions and the Access / Name / Password dialogs out of `UsersComponent`. Both pages read the shared `UserAccountsService`. The route uses the existing `users` permission, so no API or role changes.

**Tech Stack:** Angular 20 standalone components with signals, Playwright e2e, the repo's own unit-test harness (`shared/testing`).

**Spec:** `docs/superpowers/specs/2026-12-10-accounts-page-design.md` (issue #25)

## Global Constraints

- Frontend only: no API, database or permission changes. Route permission is `users`.
- Sidebar order: Bank rate calculator (Admin only), Price books, Archive, **Accounts**, User accounts, Activity log.
- Accounts page copy: h1 `Accounts`; subtitle `Each account belongs to one person. Resigned accounts stay listed with their name and activity, and can't sign in again.`; badge `{{ n }} accounts`.
- Table, row actions, dialogs and every notice text behave exactly as today.
- Each page keeps its own `busy` / `notice` / `error` signals and `run()` helper, as the other pages do.

## Review Focus

1. **Escape closes an open dialog on Accounts** (the `document:keydown.escape` listener moves with the dialogs). Task 1 adds a test.
2. **Opening `/accounts` directly gives the Access dialog its price books**: `AccountsComponent` must call `workspace.reload()`. The Task 2 access test opens the dialog after going straight to `/accounts`.
3. **An account added on User accounts appears on Accounts without a reload**: both use the shared `users` signal, and Accounts calls `load()`. The Task 2 product-roles test follows the notice link and checks the new row.
4. **The status text stays exact**: the "Open Accounts" link on User accounts sits outside `role="status"`, so the existing `toHaveText` checks still match. Task 2's add tests cover this.
5. **A deep link to `/accounts` while signed out returns there after sign-in**: this needs `accounts: 'users'` in `PERMISSION_SEGMENTS`. Task 1 adds a test.

---

### Task 1: Accounts route, sidebar item and page

**Files:**
- Modify: `shared/accounts/roles.ts:69-76` (`PERMISSION_SEGMENTS`), `shared/accounts/roles.spec.ts:49-56`
- Modify: `frontend/src/app/app.routes.ts` (route before `users`)
- Modify: `frontend/src/app/core/shell.component.ts:17-36`, `frontend/src/app/core/shell.component.html:26-54` (icon)
- Create: `frontend/src/app/features/accounts/accounts.component.ts`, `accounts.component.html`
- Test: `e2e/accounts/access-control.spec.ts`

**Interfaces:**
- Produces: route `/accounts` → `AccountsComponent` (selector `app-accounts`), `data: { permission: 'users', label: 'Accounts' }`, title `Ledger | Accounts`. Table `aria-label="Accounts"`. NavItem icon union gains `'accounts'`.

- [ ] **Step 1: Write the failing tests**

`roles.spec.ts`, in `pathPermission maps URLs…`: `assert.equal(pathPermission('/accounts'), 'users');`

`access-control.spec.ts`:
- Every expected nav list for the Admin and Product Head (`Admin sees every module`, `the Product Head manages accounts…`, `a refresh keeps every role signed in…`) gets `'Accounts'` before `'User accounts'`.
- `Admin sees every module`: add `['/accounts', 'Accounts']` to the heading loop.
- `the Product Head manages accounts…`: after `/users`, `navigateInApp(page, '/accounts')` and expect h1 `Accounts` and `page.getByRole('table', { name: 'Accounts' })` visible.
- `Accounting Head cannot open…` and `Product Managers and Product Assistants open only…`: add `/accounts` to the forbidden URL lists.
- New test `a signed-out deep link to Accounts returns there after sign-in`: `page.goto('/accounts')`, expect URL `/login\?returnUrl=%2Faccounts$/`, sign in as `productteam`, expect URL `/\/accounts$/`.
- New test `Escape closes an Accounts dialog`: sign in as the Product Head, `/accounts`, click `Edit name of productmanager`, expect `getByRole('dialog', { name: 'Edit name' })` visible, `page.keyboard.press('Escape')`, expect the dialog count 0.

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w frontend` → FAIL on `pathPermission('/accounts')` (null).
Run: `npx playwright test e2e/accounts/access-control.spec.ts` → the new and changed tests FAIL (no Accounts link / route).

- [ ] **Step 3: Implement**

- `PERMISSION_SEGMENTS`: add `accounts: 'users'`.
- `NAV_ITEMS`: insert `{ path: '/accounts', label: 'Accounts', icon: 'accounts', permission: 'users' }` before the `/users` item. Shell icon `@case ('accounts')`, an ID card: `<rect x="3.5" y="5" width="17" height="14" rx="2" /><circle cx="9" cy="11" r="2.2" /><path d="M5.8 16.2c.6-1.6 1.8-2.4 3.2-2.4s2.6.8 3.2 2.4M14.5 10h3.5M14.5 13.5h3.5" />`.
- Route in `app.routes.ts` per Interfaces.
- `AccountsComponent`: move (copy for now; Task 2 deletes the originals) from `UsersComponent` everything the table and dialogs use: `users`, `books`, `currentUserId`, `myRole`, `roleLabels`, `isStaff`, `roleOptions`, `notice`/`error`/`busy`, the dialog signals and controls, `status`, `accessText`, `canChangeRole`, `changeRole`, `toggleActive`, `resign`, `openAccess`, `openRename`, `openPassword`, `closeDialog` (with `@HostListener('document:keydown.escape')`), `saveDialog`, `run`, `showNotice`, `showError`. The constructor calls `accounts.load()` (showing a failure) and `workspace.reload()`.
- Template: a `page-heading` with the h1, subtitle and badge from Global Constraints; the error alert and notice blocks as in `users.component.html:15-23`; one `section-card` holding `users.component.html:122-244` with the table renamed `aria-label="Accounts"`. Empty row: `No accounts yet. <a routerLink="/users">Add one on User accounts</a>.`; then the dialog block from `users.component.html:299-375`.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test -w frontend` → all pass. Run: `npx playwright test e2e/accounts/access-control.spec.ts` → all pass.

- [ ] **Step 5: Commit**: `feat: Accounts page in the sidebar (#25)`

---

### Task 2: User accounts only creates accounts

**Files:**
- Modify: `frontend/src/app/features/accounts/users.component.ts`, `users.component.html`
- Test: `e2e/accounts/users.spec.ts`, `e2e/accounts/product-roles.spec.ts`
- Docs: `README.md` (access matrix row, lines 237, 244, 308 mention of **Activity** on User accounts), `ARCHITECTURE.md:42` (add `/accounts` row)

**Interfaces:**
- Consumes: `/accounts`, the table name `Accounts` and the row-action labels from Task 1.
- Produces: on `/users`, every notice is followed (outside `role="status"`) by `<a routerLink="/accounts">Open Accounts</a>`.

- [ ] **Step 1: Update the tests to the new pages**

- `users.spec.ts`: the transfer test checks the table after `navigateInApp(page, '/accounts')`, with the name `Accounts`. The role-select, self-deactivation, failed-role-change and signed-out-on-next-request tests open `/accounts` instead of `/users`. The two add tests stay on `/users`.
- `product-roles.spec.ts`, first test: check the 2 rows / no `Demo Admin` on `/accounts` (table `Accounts`). Then `/users`: expect `page.getByRole('table')` count 0, add Maria as today, then `page.getByRole('link', { name: 'Open Accounts' }).click()`, expect URL `/\/accounts$/` and Maria's row to contain `1 Price ID`. The access test and the resign test open `/accounts`. The Product Head transfer test stays on `/users`.

- [ ] **Step 2: Run to verify the new assertions fail**

Run: `npx playwright test e2e/accounts` → FAIL: `/users` still has a table, and there is no `Open Accounts` link.

- [ ] **Step 3: Implement**

- `users.component.html`: delete the Accounts section (lines 112-245) and the dialog block (299-375). Remove the header badge. Admin subtitle: `Add accounts, and transfer the Accounting Head and Product Head roles.` (the Product Head subtitle is unchanged). Notice: `<div class="notice"><span role="status">{{ notice() }}</span> <a routerLink="/accounts">Open Accounts</a></div>`.
- `users.component.ts`: delete what only the table and dialogs used (listed in Task 1 Step 3, except `users`, `books`, `currentUserId`, `myRole`, `isAdmin`, `roleOptions`, `notice`/`error`/`busy`, `run`, `showNotice`, `showError`, which Add account and the transfers still use). Drop the unused imports (`A11yModule`, `DatePipe`, `HostListener`, `describeAccess`, `accountStatus`, `Dialog` type).
- Docs: README matrix gets the row `| Accounts (`/accounts`) | all | – | their team | – |` above User accounts, and the User accounts row becomes "add accounts". The Product Head list says adding happens on **User accounts** and the rest on **Accounts**. The **Activity** link sentence and the seeded-password notes (lines 227, 304) point to **Accounts**. ARCHITECTURE: add `| /accounts | features/accounts/accounts.component.ts |`.

- [ ] **Step 4: Run everything**

Run: `npm test` → all pass. `npm run build -w frontend` → OK. `npm run test:e2e` → all pass (1 skipped: `SAMPLE_SALES`). `npx prettier --check frontend/src e2e shared` → clean.

- [ ] **Step 5: Commit**: `feat: User accounts only creates accounts (#25)`

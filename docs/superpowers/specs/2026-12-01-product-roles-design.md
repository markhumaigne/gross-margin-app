# Product Head, Product Manager and Product Assistant — Design

Date: 2026-12-01 · Branch: `feat/3-product-roles` (stacked on `feat/4-activity-log`, PR #6) ·
Issue: markhumaigne/gross-margin-app#3

## Intent

Promo work is shared by several people on the product side, but today every Product Team account
can see and change every price book, and only an Admin can create accounts. The product side needs
its own hierarchy: one **Product Head** who creates the accounts of their **Product Managers** and
**Product Assistants** and decides which promos each of them may work on, by Price ID type and by
specific Price ID. The server enforces those limits, so a person can't reach a promo they weren't
given through any screen, link or API call. Every account carries the real person's name, and the
activity log (#4, already on this branch) records what each person did.

## Goals, non-goals, anti-goals

- **Goals**
  - Roles `product-head`, `product-manager`, `product-assistant` replace `product-team`. The
    existing `productteam` account becomes the Product Head. At most one Product Head exists.
  - The Product Head and Admins create Product Manager / Product Assistant accounts (the person's
    name is required); activate, deactivate, reset the password of, and mark them Resigned
    (permanent, history kept); and grant/revoke access by type (PL, PS, PI) and by Price ID.
  - A Product Manager / Product Assistant sees and changes only the price books in their access, in
    the list, search, direct links and the API. Changes to access apply on their next request.
  - Within their access they can add/remove products, change Support, create, activate,
    deactivate, duplicate and delete promos. Books they create or duplicate join their access.
  - Only the Product Head and Admins import ZenPOS price books.
  - Every account action and price book action is logged with the person's name and the time; the
    Product Head sees their team's activity, Admins see everyone's.
- **Non-goals**
  - The calculator. Product roles don't have it, and Admin / Accounting Head still get every price
    book. Sales are still matched against every price book.
  - A person changing their own password (only resets by a manager are requested).
  - Several Product Heads or per-head teams. There is one Product Head, so "their team" is every
    Product Manager and Product Assistant.
- **Anti-goals**
  - Hiding books on screen only. If a price book route returns or accepts a book outside someone's
    access, the feature has failed even if the screens look right. (A person's own activity log
    entries are exempt: see Activity log.)
  - Losing history. Resigning never deletes an account, its name or its log entries.
  - A grant silently moving to a different promo. Price IDs are reused (see Constraints), so a
    grant must never outlive the book it was given for.

## Constraints found in the code

- `GET /api/pricing` serves both the price book screens and the calculator, and every price book
  write returns the full snapshot. Both must be filtered per person.
- New Price IDs are the highest number of the prefix plus one (`nextPriceBookId`), so deleting the
  highest PS book and creating a new PS book reuses its ID.
- The activity log (#4) already has `ActivityLogService.record(…, tx)`, the `team` visibility scope
  (`activityScope` / `teamRoles` in `shared/domain/roles.ts`) and a person filter.
- `AuthGuard` re-reads the account on every request; tokens are 12-hour JWTs kept in browser memory.
- Account rules live in `shared/domain/user-accounts.ts` as pure functions over the account list,
  applied by `AccountsService.mutate` under the users lock, one transaction with its log entry.
- About 80 references to `product-team` / `productteam` across backend, frontend, tests, e2e and seed.

## Approaches considered

1. **Access checked in the price book service, inside the change's transaction (chosen).** A shared
   rule (`shared/domain/price-access.ts`) decides whether a person may open a Price ID or create a
   type. `PricingService` loads the person's grants under the pricing lock, refuses out-of-access
   reads and writes, and filters every snapshot it returns. Grants are two tables with foreign keys,
   so deleting a book or account removes its grants.
2. **A route guard checking the Price ID in the URL.** Can't filter the list, can't handle create
   (no ID yet), and the snapshot returned by every write would still leak hidden books.
3. **Postgres row-level security per person.** The API uses one database role, so the database can't
   tell people apart without reworking every connection.

For the accounts screen: extend the existing User accounts page with role-aware rules (chosen)
rather than a separate "My team" page, so the API and the page share one set of rules.

Decided with the issue owner (see "Decided with the issue owner" below): **Admins keep full
control** — an Admin can do everything the Product Head can for Product Manager / Product
Assistant accounts, and gets **Transfer Product Head**, which works like Transfer Accounting Head
and covers the Product Head leaving.

## Design

### Roles and permissions (`shared/domain/roles.ts`)

| Role | Permissions | Price book access | Manages accounts | Activity scope |
| --- | --- | --- | --- | --- |
| Admin | calculator, price-books, price-book-import, users | all | every account (existing rules) | all |
| Accounting Head | calculator | — | — | all (unchanged) |
| Product Head | price-books, price-book-import, users | all | Product Manager, Product Assistant | team = PM + PA |
| Product Manager | price-books | granted only | — | own |
| Product Assistant | price-books | granted only | — | own |

- New permission `price-book-import` guards `POST /api/price-books/import` and the Import button.
- `users` now means "may open User accounts"; *which* accounts and actions comes from
  `manageableRoles(actorRole)` in `user-accounts.ts` (Admin: all; Product Head: PM, PA).
- Home page: product roles go to `/price-books`.
- `AssignableRole` (what the role picker and Add account offer) for Admin: Admin, Product Manager,
  Product Assistant. For the Product Head: Product Manager, Product Assistant. Accounting Head and
  Product Head are only ever transferred.

### Accounts (`shared/domain/user-accounts.ts`)

`UserAccount` gains `resignedAt: string | null` (ISO) and, for Product Manager / Product Assistant
accounts, `access: PriceAccess` (`{ types: PriceIdPrefix[]; priceIds: string[] }`). Status shown as
Active / Inactive / Resigned (with date).

Pure rules, each taking the actor so the API and page agree:

- `addUser`: the actor may only create roles in `manageableRoles`; the person's name is required
  ("Enter the name of the person who will use this account."). A Product Manager / Product
  Assistant may be created with initial access.
- `changeRole`: Admin as today, now over the new roles. The Product Head may switch an account
  between Product Manager and Product Assistant (my call: same capabilities, so it only changes the
  label). Leaving PM/PA (e.g. Admin makes a PM an Admin) removes that account's grants.
- `transferProductHead` (Admin only), mirroring `transferAccountingHead`: the new holder must be
  active, not resigned, not the Accounting Head and not the actor; the previous holder becomes the
  chosen role (Admin, Product Manager or Product Assistant). The new holder's grants are removed
  (they now see everything); a previous holder who becomes PM/PA starts with no access.
- `setUserActive`: the Product Head can't be deactivated (transfer first), like the Accounting Head.
  A resigned account can't be activated ("Resigned accounts can't be reactivated. Create a new
  account for this person.").
- `resignUser`: only PM/PA accounts, by Admin or the Product Head. Sets `resignedAt`, `active =
  false`, removes all grants. Permanent. The Product Head can't resign themselves (they are not PM/PA).
- `resetPassword`: Admin for any account; Product Head for PM/PA. Minimum 8 characters, not
  resigned. Hashing happens outside the transaction as `add` does today.
- `renameUser` (decided with the owner): Admin for any account, Product Head for PM/PA; not
  resigned (their name is kept as it was). The name is required, trimmed, at most 100 characters.
  This is how the real person's name gets onto the migrated `productteam` account. Price books'
  "updated by" keeps the name at the time of each save (it is copied, like the log).
- `setAccess`: Admin or Product Head, PM/PA targets only, not resigned. Replaces the whole grant set
  (`types` ⊆ PL/PS/PI, `priceIds` must exist). Saving an unchanged set succeeds and writes no log
  entry (nothing changed).
- At most one Product Head: domain check plus partial unique index (below).

Resigned accounts can't sign in (`SIGN_IN_MESSAGES.resigned`: "This account is closed because its
owner resigned.") and the guard treats them like inactive accounts.

### Price book access (`shared/domain/price-access.ts`, new)

```ts
type PriceBookAccess = { kind: 'all' } | { kind: 'granted'; types: PriceIdPrefix[]; priceIds: string[] };
accessFor(user, grants): PriceBookAccess        // all for admin/product-head; granted for PM/PA
canOpenBook(access, priceId): boolean           // all, or type granted, or Price ID granted
canCreateType(access, prefix): boolean          // all, or type granted
visibleBooks(access, books): PriceBook[]
```

- **Create:** allowed only for a type the person has been granted (or all access). Someone with
  only specific Price IDs can't create new books but can duplicate the ones they have.
- **Duplicate:** needs access to the source. The copy (same type, new ID) is added to the person's
  Price ID grants in the same transaction, so they keep it even if a type grant is later revoked.
- **Create** by a PM/PA likewise adds the new book to their Price ID grants.
- **Automatic Price ID:** today it always assigns the next PL. The create form gets a type choice
  (PL / PS / PI) for the automatic ID, limited to `createTypes`, so someone granted only PI can use
  it. Server: `PriceBookDraft` gains `autoPrefix` (defaults to PL for compatibility).
- **Out of access** behaves like "not found": `NotFoundException('Price book not found.')`, so a
  direct link doesn't confirm the ID exists. It is still logged as refused with the action tried.
- **Known, accepted leaks** (my call): name-uniqueness errors ("A price book named X already exists")
  and copy names ("(copy 2)") are checked against all books, so they can reveal that a name exists
  elsewhere; a duplicate's new ID is the next number of its type across all books, so it can hint
  that a higher Price ID exists. None of them reveal another book's contents.

### API (`backend/src/pricing/*`, `backend/src/accounts/*`, `backend/src/auth/*`)

- `PricingService` gets the actor on every call, including `snapshot(actor)`. Inside `write`, after
  the lock, it loads the actor's grants, checks the target (or the create type) and, for PM/PA
  creates/duplicates, inserts the new Price ID grant with the same `tx`. The returned snapshot is
  filtered with `visibleBooks`. Callers with the `calculator` permission (Admin, Accounting Head)
  and full-access roles get every book.
- `PricingSnapshot` gains `access: { all: boolean; createTypes: PriceIdPrefix[]; canImport: boolean }`
  describing the viewer, so the page shows the right buttons and refreshes them on every reload.
- `POST /api/price-books/import`: `@RequirePermission('price-book-import')`.
- Accounts routes (all `@RequirePermission('users')`, scoped by the domain rules):
  `GET /api/users` (Product Head: only PM/PA), `POST /api/users`,
  `PATCH /api/users/:id/role`, `PATCH /api/users/:id/active`,
  `PATCH /api/users/:id/name` `{ displayName }`,
  `POST /api/users/:id/password` `{ password }`, `POST /api/users/:id/resign`,
  `PUT /api/users/:id/access` `{ types, priceIds }`, `POST /api/users/accounting-head`,
  `POST /api/users/product-head` `{ newHolderId, previousHolderRole }`.
  An account outside the actor's `manageableRoles` is "Account not found." (404).
- **Password reset signs the person out everywhere** (my call): `users.password_changed_at`; the
  guard refuses a token issued before it ("Sign in again to continue."). Resign and deactivate
  already end sessions because the guard re-reads `active`.

### Database (migration `20261202000000_product_roles`)

- `users`: add `resigned_at timestamptz null`, `password_changed_at timestamptz null`;
  CHECK `resigned_at IS NULL OR active = false`.
- Role CHECK becomes `admin | accounting-head | product-head | product-manager | product-assistant`;
  partial unique index `users_one_product_head_key` on `role` where `role = 'product-head'`.
- `price_type_grants (user_id → users ON DELETE CASCADE, price_type CHECK IN ('PL','PS','PI'),
  PK (user_id, price_type))`.
- `price_book_grants (user_id → users ON DELETE CASCADE, price_book_id → price_books ON DELETE
  CASCADE, PK (user_id, price_book_id))`. Deleting a book removes its grants, so a reused Price ID
  never inherits old access.
- RLS enabled on both new tables (Supabase Data API), like the other tables.
- Role move: drop the old role CHECK (`IF EXISTS`), then in a `DO` block: 0 `product-team` accounts
  → nothing; exactly 1 → `product-head`; more than 1 → `RAISE EXCEPTION` naming the usernames and
  pointing to the README section that explains how to choose (set one to `product-head` and the
  rest to `product-manager` with SQL, mark the migration rolled back, deploy again). Then add the
  new CHECK and index.

### Activity log

New actions in `ACTIVITY_ACTIONS` (group Accounts): `account.resigned`, `account.password-reset`,
`account.access-changed`, `account.product-head-transferred`, `account.renamed` (before/after of
the name). Existing ones are reused for
create, role change, activate, deactivate and all price book actions.

- Access changed: targets = the username plus every Price ID added or removed (so filtering by
  record `PS000015` shows who was given it); changes = before/after of "Price ID types" and one row
  per Price ID granted or revoked. Creating an account with initial access writes `account.created`
  and `account.access-changed` in the same transaction.
- Create/duplicate by a PM/PA records the automatic grant as an `account.access-changed` entry too
  (summary "Added PS000022 to <name>'s access (created by them)").
- Password reset never logs the password or hash; changes say only "Password: reset".
- Resigned: before/after of Status and the grants removed.
- Out-of-access price book requests are logged as refused with the action attempted and the Price ID.
- Visibility: `product-head` → `team` with `teamRoles = [product-head, product-manager,
  product-assistant]` (including `product-head` keeps a predecessor's grants, resets and
  resignations visible after Transfer Product Head); PM/PA → `own`. Entries keep the role the
  person had at the time (#4), so a PM later promoted to Admin keeps their PM-era entries visible
  to the Product Head. Admin actions on team accounts stay Admin activity (the issue: "An Admin
  sees everyone's activity"); the Product Head doesn't see them.
- **Own history stays visible after access is revoked** (my call): a PM/PA keeps seeing their own
  entries, including the book contents those entries carry (created/deleted snapshots, edit
  before/after). It is their own record, it shows only what they already saw, and redacting an
  audit trail would weaken it. Price book routes stay strictly limited to current access.

### Screens

- **User accounts** (`/users`): Name column first (the person's name), username, role, status
  (Active / Inactive / Resigned · date), access summary for PM/PA ("PS, PI + 2 Price IDs"), actions.
  - Admin: everything today plus a **Product Head** card (current holder, Transfer Product Head),
    and the PM/PA actions below.
  - Product Head: only PM/PA rows; Add account offers PM/PA only.
  - Row actions for PM/PA: Edit access, Edit name, Reset password, Activate/Deactivate, Resign
    (confirm: "permanent; create a new account if they come back"), Activity. Resigned rows show
    only Activity. Admin also gets Edit name and Reset password on every other account.
  - **Edit access** dialog: three type checkboxes with their meaning (PS external promotion with
    supplier support, PI internal promotion, PL managed price) and a searchable checklist of
    existing Price IDs (ID · name · status), with the current selection listed above it. The same
    picker appears in Add account when the role is PM/PA.
  - "Display name" is relabelled **Name** ("the person who will use this account") everywhere.
- **Price books**: the list and editor show only what the API returns. Import is hidden without
  `canImport`. "New price book" is hidden when `createTypes` is empty; the type of a manual ID and
  the automatic ID's type are limited to `createTypes`. A direct link to a hidden book shows the
  existing "Price book not found" state.
- **Activity** (`/activity`): accepts `?person=<username>` to open pre-filtered (the Activity link on
  User accounts uses it). Product Head's person filter lists their team; the page is otherwise #4's.
- **Sidebar**: "User accounts" for Admin and Product Head.

### Seed (`shared/seed/users.ts`, `backend/src/database/seed.ts`)

`productteam` → Product Head ("Demo Product Head"). New: `productmanager` (Product Manager,
"Demo Product Manager", type PL granted) and `productassistant` (Product Assistant, "Demo Product
Assistant", Price ID `PL000013` granted). Seed books are all PL today; seeding inserts the grants.

## Testing

- Shared unit tests: `price-access.ts` rules; every new account rule including who may do what to
  whom, one Product Head, resigned is final.
- Backend DB tests: each price book route for a PM granted only `PL000013` against `PL000030`
  (404, nothing changed, refusal logged); snapshot and write responses filtered; create/duplicate
  add grants; deleting a book removes grants; access change takes effect on the next request;
  import refused for PM/PA (403); account routes scoped for the Product Head; password reset
  invalidates old tokens; resigned can't sign in or be activated; migration moves `product-team`.
- e2e: Product Head creates a PM with access to one Price ID; the PM signs in and sees only that
  book, can't open another by URL, has no Import; Product Head resigns the PM and opens their
  activity. Existing specs move from `productteam`/Product Team to the new roles.

### Rollout (README)

After `db:deploy`, an Admin signs in and, on User accounts, resets the Product Head's password
(the seeded `Product123!` is public) and edits its name to the real person's. The README also
explains the stop for several Product Team accounts.

## Decided with the issue owner

- Admins keep full control: everything the Product Head can do for PM/PA, plus Transfer Product Head.
- **Admins keep the ZenPOS import**; Product Managers and Product Assistants can't import.
- **Creating a new book needs a type grant.** Someone with only specific Price IDs can duplicate
  those but can't start a new book.
- **Edit name** exists (Admin: any account; Product Head: PM/PA), logged as `account.renamed`.

## Calls made without asking (please check)

1. A person's **own activity history stays visible** after their access is revoked.
2. The Product Head also sees **earlier Product Heads'** entries; Admin actions on team accounts
   stay Admin activity.
3. The **Product Head can switch** an account between Product Manager and Product Assistant.
4. **Admins can reset any account's password**; the Product Head only PM/PA.
5. **Resigned applies to PM/PA accounts only** (by Admin or Product Head).
6. **A password reset signs the person out** of every open session.
7. **Out-of-access books answer "not found"**, never "forbidden".
8. **Automatic Price ID gets a type choice** (PL/PS/PI) limited to what the person can create.
9. **Migration with several Product Team accounts** stops with SQL instructions in the README.

## Left to the builder

- Exact component structure of the access dialog and picker, styling (follow existing patterns).
- Whether grants are loaded with the account in `AccountsRepository.list` or by a separate query.
- Test schema: `db:test:prepare` migrates before `resetAndSeed`; if leftover test data has several
  `product-team` accounts, reset that schema's users once before migrating.
- Updating README role tables and docs that mention Product Team.

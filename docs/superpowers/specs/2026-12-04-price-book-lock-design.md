# Lock and Unlock a Price Book — Design

Date: 2026-12-04 · Branch: `feat/12-lock-price-books` · Issue: markhumaigne/gross-margin-app#12

## Intent

Once a promo has been checked (typically after a Product Manager or Product Assistant entered its
Support), the Product Head freezes it. Nobody can change it until the Product Head or an Admin
unlocks it. A locked promo keeps working: if it is active, the calculator keeps applying its prices
and Support.

## Decisions

- **Storage.** Two nullable columns on `price_books`: `locked_at` (timestamptz) and `locked_by`
  (the locker's name at the time, like `updated_by`). A CHECK keeps them both set or both null.
  There is no lock history table: the activity log is the history.
- **Who may lock.** A new permission, `price-book-lock`, for Admin and Product Head only. The route
  (`PATCH /api/price-books/:id/lock`, body `{ locked: boolean }`) requires it, so Product Managers
  and Product Assistants get **403** whatever their access. The service checks it again inside the
  transaction, like the import check, so a role changed while a request is in flight still counts.
- **What a lock blocks.** Every change, for everyone, the Product Head and Admins included:
  `PUT /api/price-books/:id`, `PATCH …/active`, `POST …/duplicate`, `DELETE …`, and a ZenPOS import
  of the same Price ID (an import rewrites the book, so it is an edit). The rule lives in
  `shared/price-books/price-books.ts` (`lockedReason`). `PricingService` applies it inside the
  pricing lock and transaction, after the access check, and answers **409**. A book outside
  someone's access still answers 404, so a lock never reveals that a book exists.
- **What a lock changes.** Only the lock. Status, products, prices, Support and
  `updated_at`/`updated_by` stay as they were. Keeping "Last updated" means the list still shows
  who last changed the content. It also means the editor's stale-save check works across a
  lock/unlock: nothing could change in between.
- **Inactive books can be locked.** The issue doesn't forbid it, and it is useful for an ended
  promo. The book then stays inactive until it is unlocked.
- **Locking twice** (or unlocking an unlocked book) is refused with 400 and logged, like other
  domain-rule refusals.
- **Saving never unlocks.** `savePriceBook` and `applyZenposPriceBook` carry the stored lock over.
  Duplicates and new books start unlocked.

## Activity log

- New actions `price-book.locked` ("Locked price book") and `price-book.unlocked`. Each entry has
  the Price ID as its record and two changes: `Lock` (Unlocked → Locked) and `Locked by`. The book's
  status goes in `details`.
- A refused change to a locked book is logged under the action that was attempted (edited,
  deactivated, duplicated, deleted, imported), with the lock message as the reason.
- A Product Manager or Product Assistant asking to lock or unlock is refused by the route guard. It
  is logged as "Refused: no permission", with the route and the Price ID as records.

## Screens

- **List:** a "Locked" pill beside Active/Inactive, with "by <name>, <date>". Edit, Duplicate,
  Activate/Deactivate and Delete are disabled. Lock/Unlock is shown only to the Product Head and
  Admins.
- **Price book:** a "Locked" pill and a banner naming who locked it and when. The edit controls are
  disabled and product rows don't open the editor. The `/edit` address shows the book read-only.
  If the book is locked while someone has it open for editing, the stored version is shown again
  on the next load, because their unsaved changes could not be saved anyway.

## Not in scope

- A database trigger that refuses direct SQL changes to locked rows. The issue asks for API
  enforcement, and every app write goes through `PricingService`.
- A "Locked" status filter in the list.

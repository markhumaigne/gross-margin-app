# Archive, Restore and Delete a Price Book — Design

Date: 2026-12-07 · Branch: `feat/14-archive-price-books` · Issue: markhumaigne/gross-margin-app#14

## Intent

The Product Head (or an Admin) removes a promo that was wrong or has ended. **Archive** is a soft
delete: the book is kept, hidden from the list, and ignored by the calculator, and it can be
restored. **Delete** removes it for good. Only the Product Head and Admins do either.

## Decisions

- **Storage.** Two nullable columns on `price_books`: `archived_at` (timestamptz) and `archived_by`
  (the archiver's name at the time, like `locked_by`). A CHECK keeps them both set or both null,
  and a second CHECK refuses a book that is archived and locked at once. There is no archive history
  table: the activity log is the history.
- **Names.** The unique name index becomes partial (`WHERE archived_at IS NULL`), so an archived
  book frees its name. `validatePriceBook`, the duplicate's "(copy)" name and the ZenPOS import's
  name check all ignore archived books. Restoring a book whose name was taken adds its Price ID, as
  in "November Monitor Sale (PL000030)": the rule the import already used, now `freeName` in
  `shared/price-books/price-books.ts`.
- **Price IDs stay taken.** A new book or a ZenPOS import with an archived Price ID is refused
  (**409**, "Price ID … is archived. Restore it, or delete it for good, before using it again."). An
  import is refused rather than reviving the book, because that would bring back a promo the Product
  Head removed. Automatic Price IDs skip archived ones because the books are still stored.
- **Who.** A new permission, `price-book-archive`, for Admin and Product Head only. It guards
  `PATCH /api/price-books/:id/archive` (body `{ archived: boolean }`, like the lock route) and now
  also `DELETE /api/price-books/:id`. Product Managers and Product Assistants get **403** whatever
  their access. The service checks the permission again inside the transaction.
- **Who sees archived books.** `booksVisibleTo` sends them only to holders of `price-book-archive`.
  The Accounting Head doesn't need them, because the calculator ignores them. To a Product Manager or
  Product Assistant an archived book answers 404 "Price book not found.", even one in their access,
  and a new book with its Price ID is told "Price ID … is already used.", the message for any Price
  ID they can't see.
- **What an archive blocks.** Edit, activate, deactivate, duplicate and lock (**409**, "Price book
  … is archived. Restore it first."). Delete is allowed: deleting an archived book is the way to
  remove it for good. A locked book can't be archived or deleted; unlock it first.
- **What an archive changes.** Only the archive. Status, products, prices, Support and
  `updated_at`/`updated_by` stay as they were, so a restore brings the book back exactly, with the
  status it had. A restore may also change the name (see Names).
- **Calculator.** `matchPriceBook` treats an archived book as if its Price ID did not exist, and
  `supportList` leaves archived PS books out. This is the difference from deactivating: an inactive
  PS book still earns Support (#2).
- **Archiving twice** (or restoring a book that isn't archived) is refused with 400 and logged.

## Activity log

- New actions `price-book.archived` ("Archived price book") and `price-book.restored`. Each entry has
  the Price ID as its record and the changes `Archive` (Not archived → Archived) and `Archived by`,
  plus `Name` when a restore had to rename the book. The book's status goes in `details`.
- Refusals are logged under the attempted action: an archive, restore or delete without permission
  (by the route guard as "Refused: no permission", or by the service), a change to an archived book,
  and a create or import that uses an archived Price ID.

## Screens

- **List:** an **Archived** option in the status filter, shown only to the Product Head and Admins.
  All, Active and Inactive leave archived books out. An archived row shows an "Archived" pill with
  "by <name>, <date>", and only View, Restore and Delete. Other rows get Archive and Delete (disabled
  while locked) for the Product Head and Admins. Their Archive, Delete and Lock sit on a second line
  of the actions cell, so the list still fits at 1440px. Product Managers and Product Assistants no
  longer see Delete.
- **Confirmations:** Archive asks first, because it stops the calculator from applying the promo's
  price and Support. Delete keeps its "This cannot be undone." confirmation.
- **Price book:** an "Archived" pill and a banner naming who archived it and when. The edit controls
  are disabled, Lock is hidden, and the header offers Restore. The `/edit` address shows the book
  read-only, as for a locked book.

## Not in scope

- An archive history table, or archiving several books at once.
- A database trigger that refuses direct SQL changes to archived rows. Every app write goes through
  `PricingService`.

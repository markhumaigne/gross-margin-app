# Accounts page: design

Size: small change. Frontend only; no API or database changes.

## Intent

Today User accounts holds both the list of existing people and the form that creates new ones.
The Product Head wants these on two separate pages, each with its own sidebar item:

- **Accounts**: everyone who has an account, and everything you can do to an existing person.
- **User accounts**: creating accounts only.

## Goals

- A new **Accounts** sidebar item and page (`/accounts`) for the roles that open User accounts
  today (Product Head and Admin, permission `users`).
- The Accounts page holds the "Accounts" section exactly as it works today: the description
  ("Each account belongs to one person. Resigned accounts stay listed…"), the table (Name,
  Username, Role, Status, Price book access), the inline role select, and every row action:
  Access, Name, Password, Deactivate/Activate, Resign, Activity. It also holds the Access, Name
  and Password dialogs and the account count badge.
- User accounts keeps only the Add account form with its price book access picker. For the Admin
  it also keeps the Accounting Head and Product Head transfer boxes.

## Non-goals

- No change to what each role may see or do, to the API, or to the activity log.
- No change to how the table, dialogs or the Add account form behave.

## Approaches

- **A (picked):** the Access button moves to Accounts with the other row actions. User accounts
  keeps only the Add account form and its access picker. Everything you do to an existing person
  is in one list.
- **B:** User accounts keeps a short list of Product Managers and Product Assistants with an
  Access button, next to the Add account form. Rejected: it shows the same people in two lists.

## Design

- Route `/accounts` (label "Accounts", permission `users`), and `accounts: 'users'` in
  `PERMISSION_SEGMENTS` so a sign-in return URL to `/accounts` is checked like `/users`.
- Sidebar order: Price books, Archive, **Accounts**, User accounts, Activity log (Admin: Bank rate
  calculator first, as today). Accounts gets its own list-style icon.
- New `AccountsComponent` in `frontend/src/app/features/accounts/` takes the table, the row
  actions and the dialogs from `UsersComponent`. `UsersComponent` keeps the transfers and the Add
  account form. Both load from the shared `UserAccountsService`.
- Links between the two pages: the Accounts empty state ("No accounts yet") links to User
  accounts, and the notice after adding an account links to Accounts.
- Tests: browser tests that use the table go to `/accounts`; access-control tests also cover
  `/accounts`; `pathPermission('/accounts')` gets a unit test.

## Left to the builder

The exact icon, and the wording of the Accounts page subtitle and the cross-page links.

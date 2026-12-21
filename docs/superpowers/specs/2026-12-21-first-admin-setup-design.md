# First-time Admin setup, separate from the demo accounts: design

Issue #32. Size: small. A new command and a renamed one; no migration, no API or permission change.

## Intent

Today the only way to set up a database is `db:seed`, which loads five demo accounts whose
passwords are published in the README. A new installation should start with one Admin whose
password nobody else knows. The demo accounts stay, but only for development and tests.

## Goals

- `npm run db:setup -w backend -- --username <u> --name "<name>"` creates the first Admin in a
  database with no accounts, and nothing else: no demo accounts, no price books.
- The password is typed at a hidden prompt (twice), generated on request, or piped in with
  `--password-stdin`. It is never an argument and never in the command's output; a generated one
  is shown once, only on a terminal.
- Setup on a database with any account changes nothing: accounts, grants, price books and the
  activity log stay exactly as they were. It says how many accounts, and how many demo usernames,
  it found.
- The server can run it: it compiles into the API image
  (`docker compose exec api node dist/backend/src/setup.js ...`).
- The demo seed becomes `db:seed:demo`, refuses `NODE_ENV=production`, and is documented as
  development only.
- The README explains how to review demo accounts in an existing installation, transfer the head
  roles and keep an active Admin.

## Non-goals

- No forced password change at first sign-in, and no change to the password rules of other
  accounts (8 characters).
- No command that changes or removes demo accounts in an existing database: that stays in the
  app, where every step is permission-checked and logged.

## Approaches

- **A (picked): a separate command that only works on an empty database.** Setup and the demo
  seed never overlap, and "run it again" is trivially safe.
- **B: setup creates or updates an Admin by username.** Rejected: a second run could change an
  existing installation, which the issue rules out.
- **C: the API creates the first Admin from environment variables at start.** Rejected: the
  password would sit in `deploy/.env` and the container's environment for good.

## Design

- `shared/accounts/first-admin.ts`: `firstAdmin(draft)` returns the account (`u-1`, Admin,
  active) using the username, name and password checks that `addUser` uses (moved into exported
  `checkUsername`, `checkName`, `checkPassword`), and also refuses the published demo passwords.
- `backend/src/accounts/first-admin.ts`: `createFirstAdmin(db, draft)` hashes first, then in one
  transaction under the users lock counts the accounts; with none, it inserts the Admin and logs
  `account.created` with the actor `(setup)` (a username can't contain brackets, so it never mixes
  with a real account's entries).
- `backend/src/setup.ts`: the command. `runSetup(argv, env, io)` takes its streams as arguments so
  the checks can drive it with and without a terminal. It checks the arguments before connecting,
  checks for accounts before asking for a password, hides the password and anything shaped like a
  bcrypt hash in error messages, and never repeats an unknown argument (it could be a password).
- With no holder yet, a head-role transfer is logged without "the previous holder becomes …".
- The User accounts page says "Only one account can hold this role" instead of "Exactly one".

## Tests

- Shared: the first Admin's account shape, the shared rules, and the refusal of demo passwords.
- Backend unit: argument parsing, redaction, messages, and the checks made before connecting.
- Database (test schema): first-time setup, a second run, a demo-seeded database, development
  seeding before and after setup, the typed, piped and generated password paths, and that the
  command's output never holds the password, its hash or the username.

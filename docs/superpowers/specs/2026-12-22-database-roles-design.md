# A database role for the API, and a read-only access check: design

Issue #37. Size: small. One migration, one command and a one-time step for the database owner.

## Intent

The documented setup has the API and the migrations sign in with the same login, which owns every
table. An owner is not restricted by grants or row level security, so the database adds nothing to
the API's own checks. And there is no approved list of who may do what, so nothing to review the
deployed database against.

## Goals

- A role matrix the database owner can approve, kept in the repository.
- The API signs in as its own role, with only the access its queries need. Migrations keep theirs.
- A read-only command that prints the evidence for a review and what differs from the matrix.
- Merging changes nothing for the running API until the owner switches its login.

## Non-goals

- No row filtering per app user in the database: which person may see which price book stays in the
  API.
- The command does not change a database, and does not record the review. The report, the reviewer
  and the exceptions are kept privately, outside the repository.

## Role matrix

| Table                   | API (`gross_margin_api`)       | Migrations         | Data API roles | Everyone else |
| ----------------------- | ------------------------------ | ------------------ | -------------- | ------------- |
| `users`                 | SELECT, INSERT, UPDATE         | Owner              | None           | None          |
| `price_type_grants`     | SELECT, INSERT, DELETE         | Owner              | None           | None          |
| `price_book_grants`     | SELECT, INSERT, DELETE         | Owner              | None           | None          |
| `price_books`           | SELECT, INSERT, UPDATE, DELETE | Owner              | None           | None          |
| `price_book_entries`    | SELECT, INSERT, DELETE         | Owner              | None           | None          |
| `activity_log`          | SELECT, INSERT, DELETE         | Owner              | None           | None          |
| `activity_log_settings` | SELECT                         | Owner              | None           | None          |
| `_prisma_migrations`    | None                           | Owner              | None           | None          |

The Data API roles are Supabase's `anon`, `authenticated`, `service_role` and `authenticator`. The
API's role also uses the sequence behind `activity_log.id`. It is not a superuser, does not bypass
row level security, can't create roles, databases or tables, and belongs to no other role.

Superusers and the roles the hosting platform runs its own services with are outside the app's
control. The command lists them apart, for the owner to approve as exceptions.

## Approaches

- **A (picked): a new role for the API; the migrations keep the login that owns the tables.** Only
  one connection string changes, no ownership moves, and going back is one setting.
- **B: a new role for the migrations, and the API keeps the current login.** Rejected: every table
  would change owner, and the API would keep a login with rights far beyond the app's tables.
- **C: keep one login and force row level security on owners.** Rejected: an owner can turn it off
  again, and Supabase's `postgres` bypasses it anyway.

## Design

- **Migration `20261222000000_api_role`:** creates the role without a password or LOGIN, grants the
  matrix, adds a policy per table for that role only, and revokes what Supabase gives the Data API
  roles, on these tables and by default on new ones. Without those roles it skips that part.
- **`backend/src/database/access-model.ts`:** the matrix, and the comparison with a snapshot.
- **`backend/src/database/access-snapshot.ts`:** reads the catalogs in a read-only transaction.
  Access counts what a role can do through the roles it belongs to and on single columns.
- **`backend/src/access-check.ts`:** the command, compiled into the API image like `setup.ts`.
- **Password:** set by the owner with `\password` in `psql`, which sends only a hash. A password in
  an `ALTER ROLE` statement can end up in the database's log.

## Tests

- Unit, on every pull request: each kind of difference is found. The matrix, the migrations, the
  Prisma schema and the API's queries agree, so a new table or query that the matrix doesn't cover
  fails.
- Database (test schema): the migrations produce the matrix, and the API's role can do its work and
  is refused the rest. The tests reset the data as the owner and run the API with the login in
  `TEST_DATABASE_URL`, so once that is the API's role the whole suite runs with its access.

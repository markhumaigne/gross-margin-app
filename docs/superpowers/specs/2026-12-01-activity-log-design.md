# Activity Log and Audit Trail — Design

Date: 2026-12-01 · Branch: `feat/4-activity-log` · Issue: markhumaigne/gross-margin-app#4

## Intent

Every change in the app can be traced back to a person. Keep one append-only log for every account
(Admin, Accounting Head, Product Team today; Product Head, Product Manager and Product Assistant
after #3) that records who did what, to which records, what changed, when, and whether it was
refused. #3 reuses this log instead of building its own.

## Goals and non-goals

- Goals: the actions listed in #4 are logged with who / what / which records / before-after / when /
  result; entries can't be changed; a change is never saved without its entry; the server records
  everything; the Activity page filters and exports; visibility is enforced by the API; entries
  expire after a configurable 60 days.
- Non-goals: features that don't exist yet. There is no change/reset-password feature, no Resigned
  status and no Price ID access grants today, so those actions have nothing to log; #3 adds them
  to `ACTIVITY_ACTIONS` and calls `ActivityLogService.record` in the same transaction.
- Anti-goal: logging sales data. The calculator's entries carry file names, row counts and totals
  only (tests check that product names and payment text never reach the log).

## Approaches considered

1. **Log table written by the services, in the change's transaction (chosen).** `PricingService.write`
   and `AccountsService.mutate` already run one transaction per change; their entries are inserted
   with the same `tx`, so a failed insert rolls the change back. Refusals are logged after the
   rollback on their own.
2. A Nest interceptor that logs every request. It can't see before/after values or tie the entry to
   the change's transaction, so it fails "a change can't happen without its entry".
3. Postgres triggers on `users` / `price_books`. They see row diffs but not who acted (the API uses
   one database role), sign-ins or calculator actions, which never touch the database.

## Design

### Database (`20261201000000_activity_log`)

- `activity_log`: `occurred_at` (set by the database clock, `transaction_timestamp()`; Prisma's
  `now()` would use the app server's clock), actor id / username / name / role copied at the time
  (no foreign key to `users`, so renames or role changes never rewrite history), `action`,
  `targets text[]` (Price IDs, usernames, file names; GIN index), `summary`, `result`
  (`succeeded` | `refused`, CHECK), `reason`, `changes jsonb` (`[{field, item?, before, after}]`,
  at most 500 per entry, the rest counted), `details jsonb`.
- `activity_log_settings`: one row (`id = 1`), `retention_days` 1–3650, default 60.
- Trigger `activity_log_guard`: refuses every UPDATE and TRUNCATE, and refuses DELETE unless the
  entry is older than `retention_days`. So even direct SQL can only delete what the cleanup would.
  The function pins `search_path` to the schema it was created in (the test schema has its own).
- RLS on both tables (Supabase Data API).

### Cleanup

`ActivityCleanupService` (started from `main.ts`, never in tests) runs `purgeExpired()` at start-up
and every six hours: one transaction reads the setting, takes the cutoff from the database clock
and deletes older rows. README documents an optional Supabase `pg_cron` schedule for the same delete.
(There is no SQL purge function: functions in `public` are callable through Supabase's RPC API.
The trigger function can't be called that way; Postgres only runs it as a trigger.)

### Recording

- Accounts: create, role change, Accounting Head transfer, activate/deactivate; before/after of
  name, role and status for each affected account.
- Price books: one save can produce several entries, one per kind of change, so the action filter
  works: edited (book details and product details), products added, products removed, prices
  changed (Net Price etc.; the updated price mirrors Net Price on every write path so it is only
  shown when it differs), Support changed, activated/deactivated. Create, duplicate, import and
  delete each produce one entry; create and delete carry every value.
- Auth: signed in (no token without the entry), signed out (`POST /api/auth/logout`, now called by
  the browser), failed sign-in with the username tried (logged against the account when the
  username exists, so its owner sees the attempts), and AuthGuard refusals of a known account (403,
  or a deactivated account's token). Requests with no valid token name no one and aren't logged.
- Calculator: upload (preview), calculate, report download, configuration import/export. Successes
  are logged before the response is sent; 4xx refusals are logged as refused.
- Exporting the activity log is logged.

### Reading

`GET /api/activity` (filters + page of 50), `/api/activity/people`, `/api/activity/:id`,
`/api/activity/export` (xlsx, up to 100,000 rows). No write routes. Visibility comes from
`activityScope(role)` in `shared/domain/roles.ts` (`all` | `team` | `own`) and is applied in every
query; someone else's entry is a 404. The `team` scope (own entries plus entries whose actor role
is in `teamRoles(role)`) is implemented but unused until #3 assigns it to the Product Head.

### Activity page

`/activity`, in the sidebar for every signed-in user. Filters: person and role (hidden for `own`),
action (grouped), record (exact Price ID / username / file name, any case), date range (Manila
calendar days), result. Table newest first; click a row for a dialog with every fact, details and
the before/after table. Export to Excel uses the applied filter.

## Calls made without asking (please check)

- Cleanup runs in the API (start-up + every 6 h) rather than requiring pg_cron; pg_cron documented.
- Retention lives in a database row rather than an environment variable, so the delete guard and
  the cleanup read the same number.
- Failed sign-ins of an existing username show in that account's own activity.
- Unauthenticated requests (no or forged token) are not logged.
- Malformed requests rejected by validation before a service runs (e.g. a bad price book body) are
  not logged; business-rule refusals, stale saves, permission refusals and calculator 4xx are.
- Sign-out is best effort: the browser always signs out locally, even if the server can't log it.

# Edit usernames, and an Admin's own password: design

Size: small change. Shared account rules, the accounts and activity API, the Accounts and Activity
log pages, README. No migration.
Issue: markhumaigne/gross-margin-app#45.

## Intent

People on staging still sign in with demo usernames (Karen Labor uses `accounting`, Claire iTech
uses `productteam`), and a username can't be changed today. An Admin also can't change their own
password: **Password** is hidden on their own row, because a reset signs the account out
everywhere, including the Admin's own tab.

## Goals

- **Username** action on Accounts, next to **Name**, for every account the viewer may manage
  (`canManageAccount`): an Admin for every account, their own included; the Product Head for
  their Product Managers and Product Assistants. Not shown for resigned accounts, like the other
  actions.
- A new username follows the rule for new accounts (`checkUsername`: 3–32 letters, numbers, dots,
  dashes or underscores, trimmed) and must be unique ignoring capitals (the existing
  `users_username_lower_key` index). A change of capitals only (`Karen` to `karen`) is allowed.
- Logged as `account.username-changed`: targets the old and new username, summary such as
  "Karen Labor: username accounting → karen", one change `{ field: 'Username', before, after }`.
- Nobody is signed out: tokens carry the account id. The next sign-in uses the new username. When
  an Admin changes their own username, the page shows it without signing in again.
- **Activity follows the account, not the username.** **Activity** on Accounts opens the account's
  entries under every username it has had. The Activity log's Person filter lists one entry per
  account, labelled with its latest name and username. Entries with no account (a failed sign-in
  for an unknown username, the `(setup)` command) stay listed by username. Each entry still shows
  the username used at the time. Old `/activity?person=<username>` links keep working.
- **Password on an Admin's own row** (decided: Admins only). It asks for the current password,
  then the new one twice. The new password follows `checkPassword` (8+ characters). The Admin
  stays signed in on this tab; their other sessions are signed out (`passwordChangedAt`). Logged
  as `account.password-changed`; passwords never reach the log.

## Non-goals

- No account deletion. Accounts stay for their history; **Deactivate** stops one signing in.
- No own-password change for other roles (decided). Their passwords stay set by an Admin, or by
  the Product Head for their team.
- Old activity entries are not rewritten: the log is append-only in the database
  (`activity_log_append_only`), and entries record what happened at the time.
- The Activity log's Record filter still matches usernames as they were recorded, so searching a
  new username doesn't find entries that named the old one. Known limit.
- No change to the sign-in page.

## Approaches

Activity following the account:

- **A (picked):** filter by account id. `activity_log.actor_id` and its index
  `(actor_id, occurred_at)` already exist; the Person list groups by it. No migration.
- **B:** rewrite old entries' usernames on a change. The append-only trigger forbids it, and it
  would rewrite history.
- **C:** keep each account's past usernames and match any of them. Needs a migration, and a
  username freed by one account and reused by another would merge two people's histories.

An Admin's own password:

- **A (picked):** a separate change-my-password request that checks the current password and gives
  this tab a fresh token.
- **B:** show the existing reset on the Admin's own row. Anyone at an unlocked screen could then
  lock the Admin out without knowing the password, and the reset signs the Admin out of the tab
  they are using.

Changing a username has one sensible shape: a request like **Name**'s (`PATCH :id/name`), with the
rule in `shared/accounts/user-accounts.ts` next to `renameUser`.

## Design

- **Rules** (`shared/accounts/user-accounts.ts`): `changeUsername(users, actor, targetId,
  username)` returns the updated list or a refusal: `changeable()` (may manage, not resigned),
  `checkUsername`, and no other account with the same username ignoring capitals (existing
  "Username "x" is already taken." message). An unchanged username (exactly the same) is refused
  with "That is already the username." `canChangeOwnPassword(actor)` is true for Admins only.
- **API** (`backend/src/accounts`):
  - `PATCH /api/users/:id/username` `{ username }`: through `AccountsService.mutate`, like
    rename, in its transaction under the users lock, so two changes to the same username run one
    after the other and the second is refused by the rule.
    Returns the accounts list, as the other account actions do.
  - `POST /api/users/me/password` `{ currentPassword, newPassword }`: 403 unless the actor is
    an Admin. The current password is checked with bcrypt; a wrong one is refused (400 "The
    current password is not correct.") and logged as refused. On success it sets the hash and
    `passwordChangedAt` and returns `{ token, accounts }`, the token issued after
    `passwordChangedAt` so this tab stays signed in. Declared before `:id/password`, so `me` is
    never read as an id. Its body uses the default 100 KB limit.
  - *My call:* a wrong current password counts as a failed sign-in for that username in
    `SignInLimiter`, so a session left open can't be used to guess the password without limit.
- **Activity** (`backend/src/activity`, `shared/activity`): `ActivityFilter.account` (an account
  id, matched on `actorId`) next to `person` (a username, kept for entries with no account and old
  links). `people()` returns one entry per account, `{ accountId, username, name }` with its latest
  username and name, plus one per username for entries with no account (`accountId: null`). The
  Excel export's filter line names the account: "Person: Karen Labor (karen)".
- **Accounts page:** a **Username** button (`aria-label` "Edit username of <username>") opens a
  dialog with a "New username" field, as **Name** does. On an Admin's own row, **Password** opens a
  dialog with "Current password", "New password" and "New password again"; on success the app keeps
  the new token and refreshes the signed-in user. **Activity** links to `/activity?account=<id>`.
- **Activity log page:** the Person select's values are account ids (usernames for entries with no
  account); it reads both `?account=` and `?person=`.
- **README:** Accounts and access (changing usernames; an Admin's own password), Activity log (the
  Person filter follows the account).

## Tests

- Shared: who may change whose username (Admin, own included; Product Head only for their team;
  nobody else), resigned accounts refused, format, taken ignoring capitals, capitals-only change
  allowed, unchanged refused; only Admins may change their own password.
- API: both requests with their permissions and logging; no password in the log; after a username
  change, the old username can't sign in and the new one can, and the existing token still works;
  after an own-password change, the returned token works, an older token is refused, the old
  password can't sign in; a wrong current password is refused and counted.
- Database: two accounts renamed to the same username at once, one refused; activity filtered by
  account across a username change.
- Browser: change a username on Accounts and sign in with it; an Admin changes their own password,
  stays signed in, and the old password no longer signs in; **Activity** after a username change
  shows entries from before and after it.

## Left to the builder

- Wording and layout of the dialogs, matching the existing **Name** and **Password** dialogs.

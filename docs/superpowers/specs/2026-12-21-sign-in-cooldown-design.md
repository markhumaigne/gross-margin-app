# Sign-in cooldown: design

Size: small change. API sign-in, the deployment's nginx, README. No database or page changes.
Issue: markhumaigne/gross-margin-app#33.

## Intent

The staging site (accounts.itech.ph) is public, and nothing limits sign-in attempts: not the API,
not the app's nginx, not Traefik. Repeated failed sign-ins for one username should pause that
username for a while, then unpause on their own. Ordinary sign-ins stay exactly as they are.

## Goals

- 5 failed sign-ins for one username within 15 minutes start a 15-minute cooldown for it. The
  5th failure already gets the cooldown answer below, so nobody has to fail again to learn it.
- The username is trimmed and compared without regard to case, the same rule the account lookup
  uses, so `admin`, `Admin` and ` ADMIN ` share one count.
- Unknown usernames are counted the same way and get the same answers, so the cooldown never shows
  whether an account exists.
- During the cooldown every attempt for that username is refused without checking the password,
  even the right one: HTTP 429, `Retry-After` in seconds, message
  "Too many unsuccessful sign-ins. Try again in N minutes." (N rounded up; "1 minute" when under).
- The cooldown ends on its own and the next attempt starts a fresh count. It is not extended by
  attempts made during it. A successful sign-in clears the count. Other usernames are unaffected.
- nginx (deployment only) limits `POST /api/auth/login` per visitor address, read from Traefik's
  `X-Forwarded-For`: 30 at once, then one every 2 seconds, so an office on one connection can
  sign in together. Its refusal is a 429 JSON `{ "message": "Too many sign-in attempts from this
  network. Try again in a minute." }` with `Retry-After: 60`, which the sign-in page shows as is.
- Every refused attempt is still logged as `auth.sign-in-failed`, against the account when the
  username matches one, with the message the person saw as the reason (as today), so the entry
  that started a cooldown reads "Try again in 15 minutes". Passwords and tokens never reach the
  log.

## Non-goals

- The API does not count failures per network address (decided: left out of this issue).
- No change to the sign-in page, the activity log's actions, or the inactive/resigned messages.
- The username typed is still logged as tried, even if someone types a password there (existing
  behaviour).
- Traefik, shared with n8n, is not changed.

## Approaches

- **A (picked):** per-username cooldown in the API, kept in memory; per-address cap in the app's
  own nginx, sized for a shared office. The API stays keyed on usernames only, so one person's
  typos never pause anyone else on the same connection.
- **B:** A plus a per-address failure count in the API. Catches one password tried across many
  usernames, but the API would have to trust forwarded addresses through Traefik and nginx.
  Left out by decision.
- **C:** counts in a database table. Survives restarts and several API processes, but needs a
  migration and writes on every attempt; the app already runs one API process ("One API only").

## Design

- `SignInLimiter` (backend/src/auth): an injectable service with a replaceable clock (`now()`).
  `check(username)` returns the seconds left in a cooldown or null; `failed(username)` records a
  failure; `succeeded(username)` clears it. Failures are kept as timestamps per key and those
  older than 15 minutes are dropped. The map is capped (10,000 keys, oldest dropped first) and
  pruned of expired keys, so random usernames cannot fill memory.
- `AuthService.signIn`: after the existing missing-field check, if the username is cooling down,
  look up the account only to attribute the log entry, log it, and throw 429. Otherwise as today;
  an invalid username or password also records a failure, and the failure that reaches the limit
  answers 429 instead of 401. Inactive and resigned answers are unchanged and do not count (the
  password was right).
- `signInLimitedMessage(seconds)` lives in shared/accounts next to `SIGN_IN_MESSAGES`.
- nginx: `real_ip_header X-Forwarded-For`, `set_real_ip_from` the private ranges, `real_ip_recursive
  on`; `limit_req_zone` keyed on `$binary_remote_addr`; `location = /api/auth/login` with
  `limit_req ... burst=30 nodelay`, `limit_req_status 429` and a named error page returning the
  JSON message.
- README: Sign-in section, the Docker deployment notes and the API table.

## Tests

Unit (fake clock, mock accounts): threshold on the 5th failure; the 6th attempt with the right
password is refused with 429 and `Retry-After`; expiry after 15 minutes and successful recovery;
a success clears the count; separate counts for unrelated usernames; case and space variants share
a count; known and unknown usernames get identical refusals; log entries carry no password or
token. nginx: `nginx -t` and a burst against the config in the `nginx:stable-alpine` image.

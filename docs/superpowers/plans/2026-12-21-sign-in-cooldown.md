# Sign-in cooldown Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pause a username for 15 minutes after 5 failed sign-ins, and cap sign-in requests per visitor address in the deployment's nginx, without changing ordinary sign-in.

**Architecture:** An in-memory `SignInLimiter` (one API process) keyed on the trimmed, lowercased username, with a replaceable clock. `AuthService.signIn` consults it before checking the password and answers 429 with `Retry-After`. nginx reads the visitor's address from Traefik's `X-Forwarded-For` and rate-limits `POST /api/auth/login` per address.

**Tech Stack:** NestJS 11 / Express 5, supertest, the repo's own `test()` harness (`npm test -w backend`), nginx:stable-alpine.

**Spec:** `docs/superpowers/specs/2026-12-21-sign-in-cooldown-design.md`

## Global Constraints

- 5 failures within 15 minutes start a 15-minute cooldown; the cooldown is not extended by attempts during it.
- Key: `username.trim().toLowerCase()`, clipped to 100 characters.
- Unknown and known usernames are counted and answered identically (status, body, `Retry-After`).
- Cooldown answer: HTTP 429, `Retry-After: <seconds>`, message `Too many unsuccessful sign-ins. Try again in N minutes.` (N = seconds / 60 rounded up; `1 minute` singular).
- Every refused attempt is logged as `auth.sign-in-failed`, `result: 'refused'`, reason = the message the person saw. No password or token in any log entry.
- nginx: 30 at once, then one every 2 seconds per address (`rate=30r/m burst=30 nodelay`); refusal 429 JSON `{"message":"Too many sign-in attempts from this network. Try again in a minute."}`, `Retry-After: 60`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; subjects `feat: … (#33)` / `docs: … (#33)`.

## Review Focus

1. Parallel attempts: a burst of wrong passwords sent at once must not get more than 5 password checks. A failure is counted before the password is checked and forgotten on success (Task 1 test "an attempt counts before its result is known").
2. The right password during a cooldown is refused without being checked, and is not counted (Task 2 test "the right password is refused during the cooldown").
3. A very long username must not grow memory without bound: keys are clipped and the map is capped at 10,000 keys (Task 1 test "keys are clipped and the map stays bounded").
4. Inactive or resigned account with the right password: answers unchanged (403) and clears the count (Task 2 test "an inactive account with the right password is not counted").
5. A missing password (400) is not counted (Task 2 test "a missing password does not count").

---

### Task 1: SignInLimiter

**Files:**
- Create: `backend/src/auth/sign-in-limiter.ts`
- Test: `backend/src/auth/sign-in-limiter.spec.ts`

**Interfaces:**
- Produces:
  - `export const SIGN_IN_LIMIT = { failures: 5, windowMs: 900_000, cooldownMs: 900_000, maxKeys: 10_000, keyLength: 100 } as const`
  - `export function signInKey(username: string): string` — trim, lowercase, first 100 chars.
  - `@Injectable() export class SignInLimiter` with
    - `now: () => number` (defaults to `Date.now`; tests replace it)
    - `retryAfter(username: string): number` — whole seconds left in the cooldown (rounded up), 0 when the username may try. An ended cooldown is forgotten, so the next attempt starts a fresh count.
    - `failed(username: string): void` — counts one failure; the 5th within the window starts the cooldown and clears the count; ignored during a cooldown. Called *before* the password is checked.
    - `succeeded(username: string): void` — forgets the username's failures and any cooldown.

- [ ] **Step 1: Write the failing tests** (`sign-in-limiter.spec.ts`, using `test` from `shared/testing/harness`, a `let clock = 0; limiter.now = () => clock`):
  - `the 5th failure starts a 15-minute cooldown`: 4× `failed('admin')` → `retryAfter('admin') === 0`; 5th → `900`.
  - `the cooldown ends on its own and the count starts again`: after 5 failures, `clock += 899_001` → `retryAfter === 1`; `clock += 999` → `0`; then 4 failures → still `0`.
  - `failures older than 15 minutes are not counted`: 4 failures at 0, `clock = 900_001`, 1 failure → `0`.
  - `attempts during a cooldown do not extend it`: 5 failures, `clock += 60_000`, `failed('admin')` → `retryAfter === 840`.
  - `success clears the count`: 4 failures, `succeeded('ADMIN')`, 4 failures → `0`.
  - `an attempt counts before its result is known`: 5× `failed` with no `succeeded` → `retryAfter > 0`; `succeeded` → `0`.
  - `case and surrounding spaces share one count`: `failed` with `'admin'`, `'Admin'`, `' ADMIN '`, `'aDmIn\t'`, `'ADMIN'` → `retryAfter('admin') === 900`.
  - `unrelated usernames keep their own counts`: 5× `failed('admin')`, 4× `failed('nobody')` → `retryAfter('nobody') === 0`, `retryAfter('productteam') === 0`.
  - `keys are clipped and the map stays bounded`: `signInKey(' X'.repeat(300)).length === 100`; 10,001 distinct usernames each `failed` once → the first username's count is gone (5 more failures needed: 4 → `0`), and the internal size never exceeds 10,000 (expose `get size(): number` for this check).

- [ ] **Step 2: Run** `npm test -w backend` — Expected: the new checks FAIL (module not found).

- [ ] **Step 3: Implement** `SignInLimiter` in `sign-in-limiter.ts`: `Map<string, { failures: number[]; until: number }>` kept in least-recently-touched order (delete then set on each write). On write when over `maxKeys`, first drop entries whose cooldown has ended and whose failures are all outside the window, then the oldest until at the cap.

- [ ] **Step 4: Run** `npm test -w backend` — Expected: all checks PASS (132 + 9).

- [ ] **Step 5: Commit** `feat: count failed sign-ins per username and pause it after five (#33)`.

### Task 2: Sign-in answers 429 during a cooldown

**Files:**
- Modify: `shared/accounts/user-accounts.ts` (next to `SIGN_IN_MESSAGES`)
- Modify: `backend/src/auth/auth.service.ts`, `backend/src/auth/auth.controller.ts`, `backend/src/app.module.ts`
- Test: `backend/src/auth/auth.spec.ts`

**Interfaces:**
- Consumes: `SignInLimiter`, `SIGN_IN_LIMIT` from Task 1.
- Produces:
  - `export function signInLimitedMessage(seconds: number): string` in `shared/accounts/user-accounts.ts`.
  - `export class SignInLimitedException extends HttpException` in `auth.service.ts`, status 429, message `signInLimitedMessage(seconds)`, `readonly retryAfter: number` (seconds).
  - `AuthController.login` sets `Retry-After` from `SignInLimitedException.retryAfter` (via `@Res({ passthrough: true })`) and rethrows.

`signIn` order: missing-field check (unchanged, not counted) → if `limiter.retryAfter(u)` > 0: look up the account only to name the log entry, log, throw `SignInLimitedException` (no password check) → `limiter.failed(u)` → lookup + bcrypt → on invalid: `retryAfter(u)` decides 429 (limited message) or 401 (invalid); log with that message → on a right password: `limiter.succeeded(u)`, then the inactive/resigned checks and success as today.

- [ ] **Step 1: Write the failing tests** in `auth.spec.ts` (reuse `withApp`, `knowAccount`, `captureActivity`; fake clock `app.get(SignInLimiter).now = () => clock`):
  - `the 5th failed sign-in starts a cooldown with a retry time`: 4× wrong → 401 `SIGN_IN_MESSAGES.invalid`; 5th → 429, `body.message === 'Too many unsuccessful sign-ins. Try again in 15 minutes.'`, header `retry-after === '900'`.
  - `the right password is refused during the cooldown`: after 5 wrong, `clock += 60_000`; right password → 429, message `…Try again in 14 minutes.`, `retry-after === '840'`; then `clock += 840_000` → right password → 200 with a token (successful recovery).
  - `a successful sign-in clears the count`: 4 wrong, right → 200, 4 wrong → all 401.
  - `known and unknown usernames get the same refusals`: 5 wrong for `'admin'` and 5 for `'nobody'`; every pair of responses has equal status, `body` and `retry-after`.
  - `capitals and spaces share one cooldown`: wrong as `'admin'`, `'Admin'`, `' ADMIN '`, `'admin '`, `'ADMIN'` → last is 429; `'productteam'` account (second `knowAccount`-style stub covering both) still signs in → 200.
  - `a missing password does not count`: 5× `{ username: 'admin', password: '' }` → 400 each; then wrong → 401.
  - `an inactive account with the right password is not counted`: inactive account, 6× right password → 403 `SIGN_IN_MESSAGES.inactive` each.
  - `refused attempts are logged without passwords or tokens`: 5 wrong with password `'Guess-Pw-1'`, 1 right during cooldown, expire, right → 200; `logged` has 6 `auth.sign-in-failed` entries (`refused`, actor id `u-1`), reasons `[invalid×4, 'Too many unsuccessful sign-ins. Try again in 15 minutes.', '…in 15 minutes.']`, then `auth.signed-in`; `JSON.stringify(logged)` includes neither `'Guess-Pw-1'`, `'Admin123!'`, nor the returned token.
  - Existing test `sign-in messages match the old mock login` stays green unchanged.

- [ ] **Step 2: Run** `npm test -w backend` — Expected: new checks FAIL (no 429; `SignInLimiter` not provided).

- [ ] **Step 3: Implement** `signInLimitedMessage`, `SignInLimitedException`, the `signIn` order above, the controller header, and register `SignInLimiter` in `AppModule.providers`.

- [ ] **Step 4: Run** `npm test -w backend` and `npm run build -w backend` — Expected: all checks PASS, build clean.

- [ ] **Step 5: Commit** `feat: sign-in pauses a username after five failures and says when to try again (#33)`.

### Task 3: nginx per-address cap and README

**Files:**
- Modify: `deploy/nginx.conf`, `README.md`

- [ ] **Step 1: Add to `deploy/nginx.conf`** (http context, the file is `conf.d/default.conf`): `set_real_ip_from 10.0.0.0/8; 172.16.0.0/12; 192.168.0.0/16; 127.0.0.0/8` (one directive each), `real_ip_header X-Forwarded-For; real_ip_recursive on;`, `limit_req_zone $binary_remote_addr zone=sign_in:10m rate=30r/m;`. In the server: `location = /api/auth/login` with `limit_req zone=sign_in burst=30 nodelay; limit_req_status 429; error_page 429 = @sign_in_limited;` and the same proxy settings as `/api/`; `location @sign_in_limited` returns 429 with `Retry-After: 60`, `Content-Type: application/json`, the JSON message from Global Constraints. `X-Forwarded-For` to the API stays `$proxy_add_x_forwarded_for`.

- [ ] **Step 2: Verify in the real image:** start `nginx:stable-alpine` with the config and a stub upstream (alias `gross-margin-api`) on a throwaway Docker network; `nginx -t` → `syntax is ok`; send 40 POSTs with `X-Forwarded-For: 203.0.113.7` → 30 reach the stub, the rest 429 with the JSON body and `Retry-After: 60`; a POST with `X-Forwarded-For: 203.0.113.8` → reaches the stub; `/api/health` unaffected. Remove the containers and network.

- [ ] **Step 3: README:** the Sign-in paragraph (cooldown rules and message), the Docker deployment notes (nginx cap, real address from Traefik, Traefik untouched, counts kept in memory: a restart clears them), the activity log Sign-in row (cooldown refusals), and the API table row for `POST /api/auth/login` (429 + `Retry-After`).

- [ ] **Step 4: Commit** `feat: nginx caps sign-in attempts per address; README (#33)`.

# Architecture

The app has three parts:

- `shared/`: framework-free TypeScript that both the API and the browser use.
- `backend/`: the NestJS API with Prisma and Postgres.
- `frontend/`: the Angular app.

The code is organised by feature, and each feature has a folder with the same name in every part. To work on a feature, open that folder in each part. Its checks sit next to the code they test.

## Features

| Feature | What it covers | Shared rules | API | Screens | Browser tests |
| --- | --- | --- | --- | --- | --- |
| Price books | Price books and their entries, Price IDs, Support, access by type and Price ID, ZenPOS import | `shared/price-books/` | `backend/src/price-books/` | `frontend/src/app/features/price-books/` | `e2e/price-books/` |
| Accounts | Roles and permissions, user accounts, the Accounting Head and Product Head, sign-in, first-time setup (`db:setup`) | `shared/accounts/` | `backend/src/accounts/`, `backend/src/auth/` | `frontend/src/app/features/accounts/` | `e2e/accounts/` |
| Activity log | What is logged, who sees which entries, filters, export, retention | `shared/activity/` | `backend/src/activity/` | `frontend/src/app/features/activity/` | `e2e/activity/` |
| Calculator | Sales Report upload, bank rates and configuration, gross margin, the Excel download | `shared/calculator/` | `backend/src/calculator/` | `frontend/src/app/features/calculator/` | `e2e/calculator/` |

Every feature also uses:

| Folder | What it holds |
| --- | --- |
| `shared/common/` | Money, dates and the `Result` type |
| `shared/testing/` | The test harness and the loader that finds checks |
| `backend/src/auth/` | Sign-in, tokens, the auth guard and permissions |
| `backend/src/database/` | Prisma client, row mappers, advisory locks, the approved database access (`access-model.ts`, compared with a database by `backend/src/access-check.ts`), the demo seed for development and tests |
| `backend/src/logging/` | The API's logger, which leaves the messages of unexpected errors out of its log |
| `backend/src/requests/` | Request size limits per operation and the interceptor that reads request bodies after the auth guard (all but sign-in's) |
| `backend/src/workbooks/` | The memory budget for workbooks, the `.xlsx` reader that keeps to it, and the queue that runs `@WorkbookJob()` routes one at a time |
| `backend/src/` (top level) | `main.ts`, `create-app.ts`, `app.module.ts`, `env.ts`, the health check, and `setup.ts`, the first-time setup command |
| `frontend/src/app/core/` | The shell, the sign-in and access-denied pages, auth service, guards, interceptor, API and download helpers |
| `backend/test/`, `frontend/test/` | Test runners and helpers |

## Finding the code behind something

**A screen.** The routes are in `frontend/src/app/app.routes.ts`.

| Route | Component |
| --- | --- |
| `/login` | `core/login.component.ts` |
| `/calculator` | `features/calculator/dashboard.component.ts` |
| `/price-books` | `features/price-books/price-book-list.component.ts` |
| `/price-books/new`, `/price-books/:id`, `/price-books/:id/edit` | `features/price-books/price-book-editor.component.ts` |
| `/accounts` | `features/accounts/accounts.component.ts` |
| `/users` | `features/accounts/users.component.ts` |
| `/activity` | `features/activity/activity.component.ts` |
| `/forbidden` | `core/forbidden.component.ts` |

**An API route.**

| Route | Controller |
| --- | --- |
| `/api/auth/*` | `backend/src/auth/auth.controller.ts` |
| `/api/users/*` | `backend/src/accounts/accounts.controller.ts` |
| `/api/pricing`, `/api/price-books/*` | `backend/src/price-books/pricing.controller.ts` |
| `/api/activity/*` | `backend/src/activity/activity.controller.ts` |
| `/api/excel/*`, `/api/config/*` | `backend/src/calculator/excel/excel.controller.ts` |
| `/api/health` | `backend/src/health.controller.ts` |

**A rule.** The rule itself (who may do what, how a value is validated or calculated) is in `shared/<feature>/`. The controller checks the request, and the service applies the rule inside a transaction and logs the action.

For example, Support on PS price books involves:

- `shared/price-books/support.ts` (the rule);
- `backend/src/price-books/pricing.service.ts` (saving);
- `frontend/src/app/features/price-books/price-book-editor.component.ts` (the screen);
- `frontend/src/app/features/calculator/sales-report.ts` (Support in the calculator).

## Dependency rules

- `shared/` imports only `shared/`. It runs in both Node and the browser.
- `backend/` and `frontend/` import `shared/`, never each other. Checks may use the demo data in `frontend/src/app/features/*/sample-*.ts`.
- `frontend/src/app/core/` never imports from `features/`. Features may import `core/` and each other:
  - the calculator and the accounts page use the price book services;
  - price books use the calculator's spreadsheet reader.
- Frontend code that a check loads stays free of Angular, because checks run in Node. This covers sample files, the sales report and the spreadsheet reader. That is why `core/downloads.ts` describes the download response by its shape instead of importing Angular's `HttpResponse`.
- In the API, every feature uses `auth/` and `database/`, and records its actions through `activity/activity-log.service.ts`.
- A price book route with a Price ID in its address needs `@AimedAtPriceBook('…')` (`price-books/price-book-attempts.ts`). It makes the sign-in guard refuse and log a Price ID outside the person's access.

## Names

- Feature folders have the same name in every part: `price-books`, `accounts`, `activity`, `calculator`.
- Files are kebab-case with a type suffix: `.component.ts` and `.html`, `.service.ts`, `.controller.ts`, `.repository.ts`, `.schemas.ts`.
- The price book API is `/api/pricing`, so its backend files are named `pricing.*`.
- Request and response types are in `shared/price-books/api.ts` and `shared/accounts/api.ts`. The calculator's are in `shared/calculator/models.ts`, and the activity log's are in `shared/activity/activity.ts`. Demo seeds are in `shared/<feature>/seed.ts`.

## Checks

| Kind | File | Runs with |
| --- | --- | --- |
| Unit | `<file>.spec.ts` beside `<file>.ts` | `npm test` |
| Needs the test database | `<file>.db.spec.ts` beside `<file>.ts` | `npm run test:db -w backend` |
| Browser | `e2e/<feature>/<topic>.spec.ts` | `npm run test:e2e` |
| The production build opens | `e2e-build/sign-in-page.spec.ts` | `npm run test:build`, after `npm run build` |

- The runners find check files on their own, so a new check needs no registering:
  - `backend/test/unit.ts` loads `*.spec.ts` in `backend/src/` and `backend/scripts/`;
  - `backend/test/db.ts` loads the `*.db.spec.ts` files;
  - `frontend/test/run.ts` loads `shared/**/*.spec.ts` and `frontend/src/**/*.spec.ts`.
- Write a check with `test(name, fn)` from `shared/testing/harness.ts`. `expectOk` and `expectFail` unwrap a `Result`.
- Backend helpers:
  - `backend/test/helpers.ts` builds sales and workbooks, and signs requests in (`authorize`). It also captures log entries (`captureActivity`).
  - `backend/test/db-helpers.ts` gives a freshly seeded test database (`freshDb`).
- Frontend checks run under ts-node, so they cover framework-free code, not Angular components. The browser tests cover the screens.
- `npm run build -w backend` uses `tsconfig.build.json`, which leaves checks out of `dist`.

## Adding code

- **To an existing feature:** put the file in that feature's folder, in the part where it runs, and put its check beside it. Put a rule both sides need in `shared/<feature>/`.
- **A new feature:**
  1. Create a folder with one name in `shared/`, `backend/src/`, `frontend/src/app/features/` and `e2e/`.
  2. Register its controller and services in `backend/src/app.module.ts`.
  3. Add its screens to `frontend/src/app/app.routes.ts`.
  4. Add a row to the tables above.

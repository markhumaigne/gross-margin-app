# Request size limits by operation: design

Size: medium change. API request reading, the deployment's nginx, one frontend message, README.
No database changes. Issue: markhumaigne/gross-margin-app#34.

## Intent

Today one JSON parser with a 101 MB limit runs for every API route, before the sign-in guard, and
nginx allows 101 MB everywhere. So anyone, signed in or not, can make the API read and parse a
101 MB body on any route, and a request over a limit gets a message that doesn't say what to do.
Each operation should get the allowance its data needs, bodies should be read only after the
request is known to be allowed, and the large exports and imports people use today must keep
working.

## Limits

| Operation                              | Routes                                                         | API     | nginx |
| -------------------------------------- | -------------------------------------------------------------- | ------- | ----- |
| Ordinary JSON (the default)            | every route not below                                          | 100 KB  | 128k  |
| Create, save or import a price book    | `POST /api/price-books`, `PUT /api/price-books/:id`, `POST /api/price-books/import` | 10 MB | 11m |
| Export calculator settings             | `POST /api/config/export`                                      | 1 MB    | 2m    |
| Download a calculated report           | `POST /api/excel/export`                                       | 100 MB  | 101m  |
| Upload a workbook (one file)           | `POST /api/excel/preview`, `POST /api/config/import`           | 10 MB   | 11m   |
| Calculate: workbook + options field    | `POST /api/excel/calculate`                                    | 10 MB + 8 MB | 19m |

Why these sizes:

- 100 KB: the largest ordinary request is a Price ID access list at its cap (2,000 IDs, sent twice
  with `expected`), about 92 KB even at the 20-character schema maximum.
- 10 MB: a price book at its 20,000-product cap is about 7 MB to save and 4 MB to import, measured
  from the sample ZenPOS exports.
- 1 MB: settings at their schema caps with realistic names; the defaults are 3.5 KB.
- 100 MB: unchanged. Calculate already refuses a result over 100 MB; it now measures exactly what
  the browser posts back (`{ result, exportToken }`), so every result it returns can be downloaded.
- 8 MB options: PS Support is every Support entry of every PS book that isn't archived; the schema
  allows 100,000 entries (about 7 MB) plus settings. The old 1 MB field limit held about 14,000.
- nginx allows a little more than the API on each route, so the API, which knows the operation,
  is the one that refuses, with a message naming what to do. nginx's own 413, for anything larger,
  is JSON with a general message.

## Design

- `backend/src/requests/request-limits.ts`: `RequestLimits` (one number per kind above),
  `DEFAULT_REQUEST_LIMITS`, `formatBytes`, and `tooLargeMessage(kind, limits)`: what was too large,
  the limit, and a step the person can take.
- `backend/src/requests/request-body.ts`: `@JsonBody(kind)` and `@WorkbookUpload(field)` route
  decorators, and `RequestBodyInterceptor`, the only place that reads bodies. Interceptors run after
  guards, so a request without a valid session or permission is refused before any of its body is
  read. Routes without a decorator get the small JSON limit. Over a limit: 413 with
  `tooLargeMessage`; invalid JSON: 400 "The request is not valid JSON."
- The global `json({ limit: '101mb' })` and Nest's `FileInterceptor` go away. Multer runs inside the
  interceptor with the workbook and options limits.
- `createApplication(quiet, limits)` and `AppModule.withLimits(limits)`: tests pass small limits;
  `ExcelController` reads the report limit for its calculate-time check.
- Frontend `readableError`: a 413 without an API message (nginx, or anything else in front) shows a
  general message with a recovery step, instead of "Http failure response ...".
- nginx: `client_max_body_size` per location (nested in `/api/`, `$api` set at server level) and a
  JSON `error_page 413`.

## Non-goals

- Workbook processing budgets (expanded size, concurrency) are issue #35.
- Traefik, shared with n8n, is not changed.
- No env settings for limits: production uses the defaults, so nginx and the API stay in step.

## Tests

Backend, with small limits: both sides of every boundary (a body padded to exactly the limit is
read, one byte more is 413 with its message); each price book route and the settings export get
their own allowance; uploads and JSON have separate limits; unauthenticated and unpermitted
requests over a limit get 401/403, never 413 or 400; invalid JSON is a JSON 400; Calculate refuses a
result the download couldn't carry; the normal preview, calculate, download, settings round trip,
price book create, save and import still work. Defaults: the largest ordinary request, a
20,000-product price book and 100,000 Support entries fit. Frontend: the 413 fallback message.
nginx: `nginx -t` and requests on both sides of each location's limit in `nginx:stable-alpine`.
Browser tests: the existing price book import/save and report download suites.

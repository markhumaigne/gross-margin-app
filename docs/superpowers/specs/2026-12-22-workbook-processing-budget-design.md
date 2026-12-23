# Workbook processing budget: design

Size: medium change. API workbook reading, a queue for workbook jobs, two calculator messages, README.
No database changes. Issue: markhumaigne/gross-margin-app#35.

## Intent

A workbook is small as a file and large in memory. Today a Sales Report over about 22,000 rows
passes every check, calculates, and then stops the whole API with "JavaScript heap out of memory"
on download. Three things make that possible:

- The 100 MB expanded limit adds up the sizes the ZIP headers declare. SheetJS expands whatever is
  there: a 300 KB upload that declares 0 bytes expands to 300 MB.
- Nothing relates a workbook's cells, or the Excel report built from it, to the memory the API has.
- Any number of workbooks can be in memory at once. Three 16,000-row reports together stop the API,
  though each one alone is fine.

A workbook that doesn't fit should be refused before it does harm, with how to split it, and the
next one should work.

## Measurements

Smallest heap that completes each step, for synthetic ZenPOS-shaped reports (22 to 82 columns,
5,000 to 43,000 rows), less about 25 MB for the libraries:

| Step             | Example                                            | Heap   | Cost used                       |
| ---------------- | -------------------------------------------------- | ------ | ------------------------------- |
| Read .xlsx       | 43,000 rows, 30 MB expanded, 2.07 million elements | 200 MB | expanded bytes + 96 per element |
| Read .xls        | 22,000 rows, 8.1 MB                                | 295 MB | 36 per byte of the file         |
| Build the report | 22,000 rows, 319,000 report cells                  | 295 MB | 1,024 per report cell           |
| Receive a result | 43,000 cash rows, 46 MB of JSON, no report cells   | 167 MB | 4 per byte of the result        |

These agree with the README's figures from the container: 22,000 rows work at 768 MB, 31,000 don't.

## Design

- `backend/src/workbooks/workbook-limits.ts`: `workbookLimitsFor(heapLimit)`. The budget is the heap
  limit less 64 MB for the API, so it follows `API_MEMORY_LIMIT`, and a developer machine keeps
  today's limits. Also the costs above and the messages.
- `workbook-reader.ts`: lists the parts of an .xlsx from its central directory and expands the XML
  ones 4 KB of input at a time, counting real bytes and elements, and stops at the first chunk over.
  SheetJS then reads an uncompressed copy of exactly what was counted. A part is an interface
  (`name`, `read()` in chunks), so a test can pass a mock.
- `ExcelService.load(file, purpose)`: the one way in for Sales Reports and settings workbooks; only
  the guidance differs. Over a limit is 413, which the activity log records as refused.
- Calculate refuses (413) a result whose Excel report would not fit, with the number of parts. It
  checks the cells before writing the result out as JSON, which takes memory too.
- `workbook-jobs.ts`: `@WorkbookJob()` routes run one at a time; 8 may wait, for up to 60 seconds,
  then 503. The interceptor runs before the one that parses bodies, so a waiting upload isn't
  processed yet. A place is held until the work has ended and its response is sent or the client is gone.
- Leaving while in line: Node notices that a client has left only once it has read all it sent, and by
  itself it reads 64 KB. So a waiting request is read ahead and put back on its turn, while the
  waiting ones declare at most 32 MB together. One that doesn't fit (a large report download) stays
  unread, and keeps its place in line until its turn or the 60 seconds are over.
- A database that stops answering: the activity log's calls outside a transaction, the only ones a
  job waits for, end with a 503 after a minute (`backend/src/database/answer.ts`), so a connection
  that dropped silently doesn't keep everyone else out. Reading up to 100,000 entries for an export
  gets 5 minutes, as long as nginx waits. Two alternatives were rejected. A limit on
  the whole job frees the place while slow work may still be running, so two jobs could be in memory.
  A query timeout on the connection could return a transaction's connection to the pool without its
  rollback.
- Frontend: choosing another file cancels the upload it replaces, so it doesn't hold the only place.

## Approaches considered

- **A budget counted while reading, in the API process (chosen).** Small, keeps the parsing and
  calculation code as it is, and gives a precise message. The costs are estimates, on the safe side.
- **A worker thread with a heap limit.** A hard limit, and it would keep the API responsive during a
  long parse. But calculation and export would have to move too, results would be copied between
  threads, and running out only says "too large" after the time is spent. Worth it if reports must
  grow, or if the pauses become a problem.
- **A fixed row limit.** Simple, but rows cost very different amounts (one matched and flagged needs
  31 report cells, a cash sale none), so it would refuse reports that work today or miss some that
  don't.

## Non-goals

- Making the Excel report cheaper to build, so larger ones fit.
- The browser's own reading of price book files.
- A hard guarantee against files crafted by a signed-in user to defeat the estimate, such as an .xls
  with overlapping streams.

## Tests

Backend, with small limits: a mock reader stops at the byte limit, releases its part and never opens
the next; false ZIP sizes; SheetJS reads the same from the copy as from the original; the queue's
order, full line, wait and cancellation; a cancelled upload; a refusal, then a small workbook through
preview, calculate, download and settings import. Browser: a too-large report's message, then a small
one; replacing a file cancels its upload.

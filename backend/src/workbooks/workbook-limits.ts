import { getHeapStatistics } from 'node:v8';

const MB = 1024 * 1024;

/** What the API needs for itself beside a workbook job; idle, it uses about 40 MB. */
const API_MEMORY = 64 * MB;

/**
 * What each step of a workbook job needs from the heap, in bytes, measured with ZenPOS-shaped
 * Sales Reports of 5,000 to 43,000 rows (README, "Workbook memory"). Estimates, on the safe side.
 */
export const MEMORY_COST = {
  /** An XML element of an .xlsx once read, beside its text; a filled cell is usually two. */
  xmlElement: 96,
  /** Each byte of an .xls file: it is not compressed, but its cells take far more once read. */
  xlsByte: 36,
  /** A cell of the calculated Excel report while it is built. */
  reportCell: 1024,
  /** Each byte of a calculated result while it is sent, received or signed. */
  resultByte: 4,
} as const;

/** What one workbook may use, and how many may be worked on at once. */
export interface WorkbookLimits {
  /** Heap for one workbook job, in bytes, estimated with MEMORY_COST as its contents are read. */
  memory: number;
  /** Bytes the parts of an .xlsx really expand to, whatever size its ZIP headers declare. */
  expandedBytes: number;
  /** Files inside an .xlsx. */
  zipEntries: number;
  /** Workbook jobs that run at once. `memory` is for one, so more need a larger heap. */
  jobs: number;
  /** Jobs that may wait for their turn; more are refused. */
  waitingJobs: number;
  /** The longest a job waits for its turn, in milliseconds. */
  waitMs: number;
  /** What waiting requests may keep in memory together, in bytes, outside the heap. */
  waitingBytes: number;
  /** The longest a job may hold its place, in milliseconds. */
  jobMs: number;
}

/**
 * The limits for an API with `heapLimit` bytes of heap. Node sizes its heap to the container, so
 * raising API_MEMORY_LIMIT also raises the largest report that fits.
 */
export function workbookLimitsFor(heapLimit: number): WorkbookLimits {
  return {
    memory: Math.max(64 * MB, heapLimit - API_MEMORY),
    expandedBytes: 100 * MB,
    zipEntries: 2000,
    jobs: 1,
    waitingJobs: 8,
    waitMs: 60_000,
    waitingBytes: 32 * MB,
    // Far longer than the largest report takes: only a job that is stuck gets there.
    jobMs: 120_000,
  };
}

export const defaultWorkbookLimits = (): WorkbookLimits =>
  workbookLimitsFor(getHeapStatistics().heap_size_limit);

/** Nest token for the limits in use: defaultWorkbookLimits(), or smaller ones in tests. */
export const WORKBOOK_LIMITS = 'WORKBOOK_LIMITS';

/** Reading stopped because the workbook goes over its limits. */
export class WorkbookTooLargeError extends Error {}

/** What an uploaded workbook is for; a refusal gives the guidance that fits it. */
export type WorkbookPurpose = 'sales' | 'settings';

/** What to do about a settings workbook that is too large, as a file or once read. */
export const SETTINGS_WORKBOOK_ADVICE =
  'Import the file from Export settings, or a workbook with only the Configuration Settings worksheet.';

/** The message for a workbook over the budget: what is wrong and what to do. */
export function tooMuchDataMessage(
  purpose: WorkbookPurpose,
  format: 'xlsx' | 'xls' = 'xlsx',
): string {
  const problem = 'This workbook holds more data than the server can process at once.';
  if (purpose === 'settings') return `${problem} ${SETTINGS_WORKBOOK_ADVICE}`;
  if (format === 'xls')
    return `${problem} Save it as .xlsx, which needs less memory, or split the Sales Report into shorter date ranges, and upload it again.`;
  return `${problem} Split the Sales Report into shorter date ranges, for example half the dates in each file, remove worksheets and columns you don't need, and upload each part.`;
}

/** The message for a Sales Report whose Excel report would need `needed` of `available` bytes. */
export function reportTooLargeMessage(rows: number, needed: number, available: number): string {
  const parts = Math.max(2, Math.ceil(needed / available));
  const each = Math.ceil(rows / parts).toLocaleString('en-US');
  return `This Sales Report has ${rows.toLocaleString('en-US')} rows, and its Excel report would need more memory than the server has. Split the Sales Report into ${parts} shorter date ranges (about ${each} rows each), then upload and calculate each one.`;
}

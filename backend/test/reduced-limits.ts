import { DEFAULT_REQUEST_LIMITS, RequestLimits } from '../src/requests/request-limits';
import { WorkbookLimits, workbookLimitsFor } from '../src/workbooks/workbook-limits';

const KB = 1024;

/**
 * Small limits for checking refusals from end to end with small synthetic workbooks. A Sales
 * Report of a few rows fits all of them, from preview to importing its settings back.
 */
export const REDUCED_REQUEST_LIMITS: RequestLimits = {
  ...DEFAULT_REQUEST_LIMITS,
  settingsExport: 16 * KB,
  reportDownload: 64 * KB,
  workbook: 96 * KB,
  calculateOptions: 32 * KB,
};

/** Reading fits about 500 rows, and the Excel report to download about 70. */
export const REDUCED_WORKBOOK_LIMITS: WorkbookLimits = {
  ...workbookLimitsFor(0),
  memory: 1500 * KB,
  expandedBytes: 400 * KB,
};

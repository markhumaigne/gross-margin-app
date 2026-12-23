import { SETTINGS_WORKBOOK_ADVICE, WorkbookPurpose } from '../workbooks/workbook-limits';

const KB = 1024;
const MB = 1024 * KB;

/**
 * The largest request body each kind of operation accepts, in bytes. Ordinary requests get a
 * small default; only the operations that carry a price book, settings, a calculated report or a
 * workbook get more. deploy/nginx.conf allows a little more than each of these, so the API, which
 * knows the operation, is the one that refuses, with a message that says what to do.
 */
export interface RequestLimits {
  /**
   * Any JSON request without a larger allowance: accounts, price book switches. Sign-in has its
   * own 10 KB parser, in create-app.ts.
   */
  json: number;
  /** Creating, saving or importing a price book (at most 20,000 products). */
  priceBook: number;
  /** Exporting the calculator settings to a workbook. */
  settingsExport: number;
  /** Downloading a calculated report: the browser posts the result and its signature back. */
  reportDownload: number;
  /** One uploaded workbook: a Sales Report or a settings workbook. */
  workbook: number;
  /** The JSON options sent with the Sales Report on Calculate: settings and PS Support. */
  calculateOptions: number;
}

export type LimitKind = keyof RequestLimits;

export const DEFAULT_REQUEST_LIMITS: RequestLimits = {
  // The largest ordinary request, a Price ID access list at its cap, is under 100 KB.
  json: 100 * KB,
  // A price book at its 20,000-product cap is about 7 MB to save and 4 MB to import.
  priceBook: 10 * MB,
  // Settings at their caps with realistic names; the defaults are 3.5 KB.
  settingsExport: 1 * MB,
  // Calculate refuses a result that would not fit, so every result it returns can be downloaded.
  reportDownload: 100 * MB,
  workbook: 10 * MB,
  // 100,000 PS Support entries (the most Calculate accepts) are about 7 MB, plus the settings.
  calculateOptions: 8 * MB,
};

/** Nest token for the limits in use: DEFAULT_REQUEST_LIMITS, or smaller ones in tests. */
export const REQUEST_LIMITS = 'REQUEST_LIMITS';

/** "512 bytes", "1.5 KB", "100 KB", "10 MB". */
export function formatBytes(bytes: number): string {
  const unit = (size: number, name: string) => `${Math.round(size * 10) / 10} ${name}`;
  if (bytes >= MB) return unit(bytes / MB, 'MB');
  if (bytes >= KB) return unit(bytes / KB, 'KB');
  return `${bytes} bytes`;
}

/**
 * The message for a request over its limit: what was too large, the limit, and what to do. For a
 * workbook, that depends on its `purpose`: a settings workbook can't be split into date ranges.
 */
export function tooLargeMessage(
  kind: LimitKind,
  limits: RequestLimits,
  purpose: WorkbookPurpose = 'sales',
): string {
  const size = formatBytes(limits[kind]);
  switch (kind) {
    case 'json':
      return `This request is too large (over ${size}). Reload the page and try again.`;
    case 'priceBook':
      return `This price book is too large to send (over ${size}). Remove products it doesn't need, or move some to another price book, and try again.`;
    case 'settingsExport':
      return `These settings are too large to export (over ${size}). Remove payment methods, aliases or patterns you don't use, and export again.`;
    case 'reportDownload':
      return `This report is too large to download (over ${size}). Split the Sales Report into shorter date ranges and calculate each one.`;
    case 'workbook':
      if (purpose === 'settings')
        return `This workbook is larger than ${size}. ${SETTINGS_WORKBOOK_ADVICE}`;
      return `This workbook is larger than ${size}. Save it as .xlsx, or split the Sales Report into shorter date ranges, and upload each part.`;
    case 'calculateOptions':
      return `The settings and PS Support sent with Calculate are too large (over ${size}). Archive PS price books that are over, or remove settings you don't use, and calculate again.`;
  }
}

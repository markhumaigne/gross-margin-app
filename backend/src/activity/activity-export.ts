import ExcelJS from 'exceljs';
import {
  ACTIVITY_RESULT_LABELS,
  ActivityChange,
  ActivityEntry,
  ActivityFilter,
  actionLabel,
  formatManilaTime,
} from '../../../shared/domain/activity';
import { ROLE_LABELS } from '../../../shared/domain/roles';

/** Text that a spreadsheet could read as a formula is kept as text (usernames are untrusted). */
const safe = (value: string): string => (/^[\s]*[=+\-@\t\r']/.test(value) ? "'" + value : value);

const shown = (value: string | null): string => value ?? '(none)';

export function changeLine(change: ActivityChange): string {
  const where = change.item ? `${change.field} (${change.item})` : change.field;
  return `${where}: ${shown(change.before)} → ${shown(change.after)}`;
}

const FILTER_LABELS: Record<keyof ActivityFilter, string> = {
  person: 'Person',
  role: 'Role',
  action: 'Action',
  record: 'Record',
  from: 'From',
  to: 'To',
  result: 'Result',
};

function filterValue(key: keyof ActivityFilter, value: string): string {
  if (key === 'role') return ROLE_LABELS[value as keyof typeof ROLE_LABELS] ?? value;
  if (key === 'action') return actionLabel(value);
  if (key === 'result') return ACTIVITY_RESULT_LABELS[value as 'succeeded' | 'refused'] ?? value;
  return value;
}

/** "Person: admin; From: 2026-11-01", or "None" when nothing is filtered. */
export function describeFilter(filter: ActivityFilter): string {
  const parts = (Object.keys(FILTER_LABELS) as (keyof ActivityFilter)[])
    .filter((key) => filter[key])
    .map((key) => `${FILTER_LABELS[key]}: ${filterValue(key, filter[key] as string)}`);
  return parts.length ? parts.join('; ') : 'None';
}

/** The filtered activity log as a workbook: one row per entry, plus a sheet about the export. */
export async function activityWorkbook(
  entries: readonly ActivityEntry[],
  filter: ActivityFilter,
  exportedBy: string,
  exportedAt: Date,
): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.creator = 'Ledger';
  book.created = exportedAt;
  const sheet = book.addWorksheet('Activity log', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [
    { header: 'Date and time (Philippine time)', key: 'when', width: 26 },
    { header: 'Date and time (UTC)', key: 'utc', width: 26 },
    { header: 'Username', key: 'username', width: 18 },
    { header: 'Name', key: 'name', width: 24 },
    { header: 'Role', key: 'role', width: 18 },
    { header: 'Action', key: 'action', width: 30 },
    { header: 'Records', key: 'records', width: 28 },
    { header: 'Summary', key: 'summary', width: 40 },
    { header: 'Result', key: 'result', width: 12 },
    { header: 'Reason', key: 'reason', width: 40 },
    { header: 'Changes (before → after)', key: 'changes', width: 70 },
    { header: 'Details', key: 'details', width: 50 },
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.autoFilter = { from: 'A1', to: 'L1' };
  for (const entry of entries) {
    const omitted = Number(entry.details['changesOmitted'] ?? 0);
    const changes = entry.changes.map(changeLine);
    if (omitted > 0) changes.push(`…and ${omitted} more`);
    const row = sheet.addRow({
      when: formatManilaTime(entry.occurredAt),
      utc: entry.occurredAt,
      username: safe(entry.actorUsername),
      name: safe(entry.actorName),
      role: entry.actorRole ? (ROLE_LABELS[entry.actorRole] ?? entry.actorRole) : '',
      action: actionLabel(entry.action),
      records: safe(entry.targets.join(', ')),
      summary: safe(entry.summary),
      result: ACTIVITY_RESULT_LABELS[entry.result] ?? entry.result,
      reason: safe(entry.reason ?? ''),
      changes: safe(changes.join('\n')),
      details: safe(
        Object.entries(entry.details)
          .filter(([key]) => key !== 'changesOmitted')
          .map(([key, value]) => `${key}: ${value}`)
          .join('\n'),
      ),
    });
    row.alignment = { vertical: 'top', wrapText: true };
  }

  const about = book.addWorksheet('Export');
  about.columns = [
    { header: 'Item', key: 'item', width: 22 },
    { header: 'Value', key: 'value', width: 70 },
  ];
  about.getRow(1).font = { bold: true };
  about.addRows([
    { item: 'Exported by', value: safe(exportedBy) },
    {
      item: 'Exported at',
      value: formatManilaTime(exportedAt.toISOString()) + ' (Philippine time)',
    },
    { item: 'Filters', value: safe(describeFilter(filter)) },
    { item: 'Entries', value: entries.length },
  ]);
  return Buffer.from(await book.xlsx.writeBuffer());
}

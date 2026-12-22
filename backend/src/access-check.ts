/**
 * Compares the database's roles, grants and row level security with the approved access
 * (database/access-model.ts), for the database owner's review. It only reads system catalogs, in a
 * read-only transaction, and changes nothing.
 *
 *   npm run db:access -w backend
 *   docker compose exec api node dist/backend/src/access-check.js
 *
 * The exit code is 0 when nothing differs. The report describes a live database, so keep it private.
 */
import { config } from 'dotenv';
import {
  AccessReview,
  AccessSnapshot,
  API_ROLE,
  describeAccess,
  reviewAccess,
} from './database/access-model';
import { accessSnapshot } from './database/access-snapshot';

function table(header: string[], rows: string[][]): string[] {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  return [header, ...rows].map((row) =>
    ('  ' + row.map((cell, i) => cell.padEnd(widths[i])).join('  ')).trimEnd(),
  );
}

const list = (items: readonly string[]): string[] =>
  items.length === 0 ? ['  None.'] : items.map((item) => '  - ' + item);

/** The evidence, then what differs and what needs an approved exception. */
export function accessReport(db: AccessSnapshot, review: AccessReview, date: string): string {
  return [
    `Database access review, ${date}. Keep this report private.`,
    `PostgreSQL ${db.version}, schema ${db.schema}. Read-only: nothing was changed.`,
    '',
    'Sign-ins',
    `  API (DATABASE_URL): ${db.apiLogin}`,
    `  Migrations (DIRECT_URL): ${db.migrationLogin ?? 'not set here'}`,
    '',
    'Tables',
    ...table(
      ['Table', 'Owner', 'RLS', 'Policies'],
      db.tables.map((t) => [
        t.name,
        t.owner,
        t.rls ? 'on' : 'OFF',
        db.policies
          .filter((p) => p.table === t.name)
          .map((p) => `${p.name} (${p.command} to ${p.roles.join(', ')})`)
          .join('; ') || 'none',
      ]),
    ),
    '',
    'Access of every role but the owner',
    ...list(
      [...new Set(db.access.map((a) => a.role))].map(
        (role) => `${role}: ${describeAccess(db.access.filter((a) => a.role === role))}`,
      ),
    ),
    '',
    `Differences from the approved access: ${review.differences.length}`,
    ...list(review.differences),
    '',
    `Platform access to approve as exceptions: ${review.exceptions.length}`,
    ...list(review.exceptions),
    '',
    review.differences.length === 0
      ? `Result: matches the approved access. The API's role is ${API_ROLE}.`
      : 'Result: differs from the approved access. See "Database roles" in the README.',
  ].join('\n');
}

export async function runAccessCheck(
  env: Record<string, string | undefined>,
  io: { output: NodeJS.WritableStream; errors: NodeJS.WritableStream },
): Promise<number> {
  const url = env['DATABASE_URL']?.trim();
  if (!url) {
    io.errors.write(
      'DATABASE_URL is not set. Add it to backend/.env (README, "Database setup").\n',
    );
    return 1;
  }
  try {
    const db = await accessSnapshot(url, env['DIRECT_URL']?.trim() || undefined);
    const review = reviewAccess(db);
    io.output.write(accessReport(db, review, new Date().toISOString().slice(0, 10)) + '\n');
    return review.differences.length === 0 ? 0 : 1;
  } catch (error) {
    // The message only: a connection error object can carry the connection string.
    io.errors.write(
      'Access check failed: ' + (error instanceof Error ? error.message : String(error)) + '\n',
    );
    return 1;
  }
}

if (require.main === module) {
  config({ quiet: true });
  void runAccessCheck(process.env, { output: process.stdout, errors: process.stderr }).then(
    (code) => {
      process.exitCode = code;
    },
  );
}

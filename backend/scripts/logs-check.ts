/**
 * Checks what every log keeps, away from production: starts the app from deploy/compose.yaml with a
 * throwaway database and a Traefik that logs every request, uses it with made-up records (sign-ins,
 * a Sales Report, an account, the activity log, and failures), and then looks for those records in
 * each log. README, "Logs". It needs Docker, and takes about a minute once the images are built.
 *
 *   npm run logs:check
 *   npm run logs:check -- --no-build     with the images of the run before
 *
 * The exit code is 0 when no log holds something it shouldn't.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';

const PROJECT = 'gross-margin-logs';
const mark = 'zq' + randomBytes(4).toString('hex');
const secret = (name: string) => `${mark}-${name}-${randomBytes(12).toString('hex')}`;

const PASSWORDS = {
  admin: secret('admin-pw'),
  wrong: secret('wrong-pw'),
  // Typed into a username field by mistake. Accounts refuses more than 32 characters unlogged.
  misplaced: `${mark}!${randomBytes(8).toString('hex')}`,
  newAccount: secret('new-pw'),
  apiRole: secret('api-role-pw'),
  owner: secret('owner-pw'),
  authSecret: secret('auth-secret'),
};
const REPORT = {
  product: `${mark} laptop`,
  customer: `${mark} customer`,
  branch: `${mark} branch`,
};
const FILE = `${mark} december.xlsx`;
const USERNAMES = { admin: `${mark}.admin`, other: `${mark}.staff`, unknown: `${mark}.nobody` };
const ACCOUNT_ID = randomUUID();

const API_DB = `postgresql://gross_margin_api:${PASSWORDS.apiRole}@db:5432/postgres`;
const OWNER_DB = `postgresql://postgres:${PASSWORDS.owner}@db:5432/postgres`;

/** What a log may hold; everything else is a problem. */
const ALLOWED: Record<string, string[]> = {
  // The approved record of who did what to which file.
  'activity log': ['file', 'usernames'],
  // It has its own settings. The app's addresses hold no more than an account's id.
  traefik: ['queries'],
};

/** What the test adds to deploy/compose.yaml. */
const OVERRIDE = `
services:
  db:
    image: postgres:17-alpine
    environment: { POSTGRES_PASSWORD: '${PASSWORDS.owner}' }
    healthcheck: { test: [CMD, pg_isready, -U, postgres, -h, 127.0.0.1], interval: 1s, retries: 60 }
  traefik:
    image: traefik:v3
    # The access log is off unless it is turned on; on is the worst case.
    command: --entrypoints.web.address=:80 --providers.file.filename=/routes.yaml --accesslog=true
    ports: ['127.0.0.1::80']
    networks: [traefik]
    configs: [{ source: routes, target: /routes.yaml }]
  migrate: { image: ${PROJECT}-migrate, depends_on: { db: { condition: service_healthy } } }
  api: { image: ${PROJECT}-api, healthcheck: { interval: 2s } }
  web: { image: ${PROJECT}-web }
configs:
  routes:
    content: |
      http:
        routers: { app: { rule: 'PathPrefix(\`/\`)', service: app } }
        services: { app: { loadBalancer: { servers: [{ url: 'http://web:80' }] } } }
networks:
  traefik: { external: false, name: ${PROJECT}-traefik }
`;

const folder = mkdtempSync(join(tmpdir(), PROJECT + '-'));
const override = join(folder, 'compose.logs.yaml');
const compose = (args: string[], input = ''): string =>
  execFileSync(
    'docker',
    [
      'compose',
      '-p',
      PROJECT,
      '-f',
      join(__dirname, '../../deploy/compose.yaml'),
      '-f',
      override,
      ...args,
    ],
    {
      input,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        COMPOSE_DISABLE_ENV_FILE: '1',
        APP_DOMAIN: 'localhost',
        TRAEFIK_NETWORK: PROJECT + '-traefik',
        DATABASE_URL: API_DB,
        DIRECT_URL: OWNER_DB,
        AUTH_SECRET: PASSWORDS.authSecret,
      },
    },
  );
const sql = (statement: string): string =>
  compose(['exec', '-T', 'db', 'psql', '-U', 'postgres', '-At'], statement);

function salesReport(): Blob {
  const book = XLSX.utils.book_new();
  const rows = [
    // prettier-ignore
    ['Product ID', 'Date', 'Branch', 'TM-INV#', 'Product Name', 'Qty', 'Price', 'Unit Cost', 'Discount', 'Net Total', 'Payment'],
    // prettier-ignore
    ['000123', 46296, REPORT.branch, '0001', REPORT.product, 1, 30000, 25000, 0, 30000, `BDO 3 MOS ${REPORT.customer}`],
  ];
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Sales Report');
  return new Blob([XLSX.write(book, { type: 'array', bookType: 'xlsx' })]);
}

/** Uses the app as people do, and as they do by mistake. Returns the session tokens it was given. */
async function useTheApp(site: string): Promise<string[]> {
  const tokens: string[] = [];
  const call = async (
    status: number,
    path: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
  ): Promise<Response> => {
    const form = body instanceof FormData;
    const response = await fetch(site + path, {
      method,
      headers: {
        ...(tokens.length ? { Authorization: 'Bearer ' + tokens[0] } : {}),
        ...(body === undefined || form ? {} : { 'Content-Type': 'application/json' }),
        // The Activity log page as Accounts links to it: with the account's id.
        Referer: `${site}/activity?account=${ACCOUNT_ID}`,
      },
      body: form ? body : typeof body === 'string' ? body : JSON.stringify(body),
    });
    if (response.status !== status)
      throw new Error(`${path} answered ${response.status} instead of ${status}.`);
    return response;
  };
  const signIn = (status: number, username: string, password: string) =>
    call(status, '/api/auth/login', { username, password });

  await signIn(401, USERNAMES.admin, PASSWORDS.wrong);
  await signIn(401, USERNAMES.unknown, PASSWORDS.wrong);
  await signIn(401, PASSWORDS.misplaced, 'x');
  await call(400, '/api/auth/login', `{"username":"x","password":${PASSWORDS.wrong}}`);
  const session = await signIn(200, USERNAMES.admin, PASSWORDS.admin);
  tokens.push(((await session.json()) as { token: string }).token);

  const upload = (field: string, options?: unknown) => {
    const form = new FormData();
    if (options) form.append('options', JSON.stringify(options));
    form.append(field, salesReport(), FILE);
    return form;
  };
  const preview = await call(201, '/api/excel/preview', upload('file'));
  const [sheet] = ((await preview.json()) as { sheets: Record<string, unknown>[] }).sheets;
  const calculated = await call(
    201,
    '/api/excel/calculate',
    upload('sales', {
      sales: { sheet: sheet.name, headerRow: sheet.headerRow, mapping: sheet.suggestedMapping },
      configuration: await (await call(200, '/api/config/defaults')).json(),
    }),
  );
  await call(201, '/api/excel/export', await calculated.json());

  const account = { username: USERNAMES.other, displayName: 'Synthetic Person', role: 'admin' };
  const created = await call(201, '/api/users', { ...account, password: PASSWORDS.newAccount });
  const users = (await created.json()) as { id: string; username: string }[];
  const other = users.find((u) => u.username === USERNAMES.other);
  const misplaced = { username: PASSWORDS.misplaced };
  await call(400, '/api/users', { ...account, ...misplaced, password: PASSWORDS.newAccount });
  await call(400, `/api/users/${other?.id}/username`, misplaced, 'PATCH');
  await call(200, '/activity?account=' + ACCOUNT_ID);
  await call(200, '/api/activity/search', { person: USERNAMES.other, record: FILE });
  await call(200, '/api/activity/export', { person: USERNAMES.admin });

  // Failures: a character Postgres refuses, then no database, then no API.
  await call(500, '/api/activity/search', { record: FILE + '\0' });
  compose(['stop', '-t', '1', 'db']);
  await signIn(500, USERNAMES.admin, PASSWORDS.admin);
  await call(500, '/api/activity/search', { person: USERNAMES.other, record: FILE });
  compose(['stop', '-t', '1', 'api']);
  await call(502, '/api/activity/search', { person: USERNAMES.other, record: FILE });
  return tokens;
}

/** How often `text` holds one of `values`, as they are or as an address writes them. */
const count = (text: string, values: readonly string[]): number =>
  [...new Set(values.flatMap((v) => [v, encodeURIComponent(v), encodeURI(v).replace(/%20/g, '+')]))]
    .map((value) => text.split(value).length - 1)
    .reduce((sum, n) => sum + n, 0);

async function main(): Promise<void> {
  writeFileSync(override, OVERRIDE);
  if (!process.argv.includes('--no-build')) {
    console.log('Building the images...');
    compose(['build', '--quiet']);
  }
  console.log('Starting the app with a throwaway database...');
  compose(['up', '-d', '--no-build', '--wait', 'web', 'traefik']);
  sql(`ALTER ROLE gross_margin_api LOGIN PASSWORD '${PASSWORDS.apiRole}';`);
  const setup = ['--username', USERNAMES.admin, '--name', 'Synthetic Admin', '--password-stdin'];
  compose(['exec', '-T', 'api', 'node', 'dist/backend/src/setup.js', ...setup], PASSWORDS.admin);
  const site = 'http://' + compose(['port', 'traefik', '80']).trim();

  console.log('Using it with made-up records...\n');
  const tokens = await useTheApp(site);
  const logs: [name: string, text: string][] = ['traefik', 'web', 'api', 'migrate', 'db'].map(
    (service) => [service, compose(['logs', '--no-color', '--no-log-prefix', service])],
  );
  compose(['start', '--wait', 'db']);
  logs.push(['activity log', sql('SELECT row_to_json(a) FROM activity_log a;')]);

  const hash = /\$2[aby]\$\d\d\$/g;
  const query = /"[A-Z]+ [^" ]*\?/g;
  let problems = 0;
  console.log(
    ['Log', 'Lines', 'Secrets', 'Report', 'File name', 'Usernames', 'Queries'].join('\t'),
  );
  for (const [name, text] of logs) {
    const found = {
      secrets:
        count(text, [...Object.values(PASSWORDS), ...tokens]) + (text.match(hash)?.length ?? 0),
      report: count(text, Object.values(REPORT)),
      file: count(text, [FILE]),
      usernames: count(text, Object.values(USERNAMES)),
      // Requests logged with what follows the "?" in their address.
      queries: text.match(query)?.length ?? 0,
    };
    const lines = text.split('\n').filter(Boolean).length;
    console.log([name, lines, ...Object.values(found)].join('\t'));
    const allowed = ALLOWED[name] ?? [];
    problems += Object.entries(found).filter(
      ([kind, n]) => n > 0 && !allowed.includes(kind),
    ).length;
    if (lines === 0) throw new Error(`The ${name} log is empty, so there was nothing to check.`);
  }
  console.log(problems ? `\n${problems} to look into.` : '\nNothing is where it should not be.');
  if (problems) process.exitCode = 1;
}

main()
  .finally(() => {
    try {
      compose(['down', '--volumes', '--timeout', '1']);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  })
  .catch((error: Error & { stderr?: string }) => {
    console.error(error.stderr || error.message);
    process.exitCode = 1;
  });

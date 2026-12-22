import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from '../../../shared/testing/harness';
import {
  AccessSnapshot,
  API_ROLE,
  API_SEQUENCES,
  API_TABLES,
  reviewAccess,
  RoleFacts,
  TablePrivilege,
} from './access-model';

const role = (name: string, over: Partial<RoleFacts> = {}): RoleFacts => ({
  name,
  login: true,
  superuser: false,
  bypassRls: false,
  createRole: false,
  createDb: false,
  replication: false,
  memberOf: [],
  ...over,
});

/** A database that matches the approved access. */
const approved = (over: Partial<AccessSnapshot> = {}): AccessSnapshot => ({
  version: '17.0',
  schema: 'public',
  apiLogin: API_ROLE,
  migrationLogin: 'postgres',
  tables: Object.keys(API_TABLES).map((name) => ({ name, owner: 'postgres', rls: true })),
  policies: Object.entries(API_TABLES)
    .filter(([, privileges]) => privileges.length > 0)
    .map(([table]) => ({
      table,
      name: 'api_access',
      command: 'ALL',
      permissive: true,
      roles: [API_ROLE],
    })),
  functions: [],
  access: [
    ...Object.entries(API_TABLES)
      .filter(([, privileges]) => privileges.length > 0)
      .map(([object, privileges]) => ({
        role: API_ROLE,
        object,
        kind: 'table' as const,
        privileges: [...privileges],
      })),
    ...Object.entries(API_SEQUENCES).map(([object, privileges]) => ({
      role: API_ROLE,
      object,
      kind: 'sequence' as const,
      privileges: [...privileges],
    })),
  ],
  roles: [role(API_ROLE)],
  apiCanCreate: false,
  defaults: [],
  ...over,
});

const differences = (over: Partial<AccessSnapshot>) => reviewAccess(approved(over)).differences;

test('a database with the approved access has nothing to report', () => {
  assert.deepEqual(reviewAccess(approved()), { differences: [], exceptions: [] });
  // In the API's container only DATABASE_URL is set.
  assert.deepEqual(differences({ migrationLogin: null }), []);
});

test('the review finds an API that signs in as the owner of the tables', () => {
  assert.deepEqual(differences({ apiLogin: 'postgres' }), [
    `The API signs in as postgres, not ${API_ROLE} (DATABASE_URL).`,
    'The API and the migrations share one login, postgres.',
  ]);
  assert.deepEqual(differences({ migrationLogin: 'someone' }), [
    "The migrations sign in as someone, which doesn't own every table.",
  ]);
});

test('the review finds uncovered tables, missing row level security and foreign policies', () => {
  const { tables, policies } = approved();
  assert.deepEqual(
    differences({ tables: [...tables, { name: 'exports', owner: 'postgres', rls: false }] }),
    ['exports is not in the access model.', 'Row level security is off on exports.'],
  );
  assert.deepEqual(differences({ tables: tables.filter((t) => t.name !== '_prisma_migrations') }), [
    'Table _prisma_migrations is missing. Apply the migrations first.',
  ]);
  assert.deepEqual(differences({ functions: ['all_users'] }), [
    'Function all_users is not in the access model.',
  ]);
  assert.deepEqual(differences({ policies: policies.filter((p) => p.table !== 'users') }), [
    `users has no policy that lets in ${API_ROLE}.`,
  ]);
  const open = { table: 'users', name: 'read', command: 'SELECT', permissive: true };
  assert.deepEqual(differences({ policies: [...policies, { ...open, roles: ['public'] }] }), [
    'Policy read on users lets in public.',
  ]);
});

test('the review finds every power the API role should not have', () => {
  const powers = role(API_ROLE, {
    superuser: true,
    bypassRls: true,
    createRole: true,
    createDb: true,
    replication: true,
    memberOf: ['postgres'],
  });
  assert.equal(differences({ roles: [powers], apiCanCreate: true }).length, 7);
  assert.deepEqual(differences({ roles: [role(API_ROLE, { login: false })] }), [
    `${API_ROLE} can't sign in yet. Set its password (README, "Database roles").`,
  ]);
  assert.ok(differences({ roles: [], access: [] }).some((d) => d.includes('does not exist')));
});

test('the review finds privileges the API has too many or too few of', () => {
  const access = approved().access.map((a) =>
    a.object === 'activity_log'
      ? { ...a, privileges: ['SELECT', 'INSERT', 'UPDATE'] }
      : a.object === 'activity_log_id_seq'
        ? { ...a, privileges: ['USAGE', 'UPDATE'] }
        : a,
  );
  assert.deepEqual(differences({ access }), [
    `${API_ROLE} has UPDATE on activity_log, which it doesn't need.`,
    `${API_ROLE} is missing DELETE on activity_log.`,
    `${API_ROLE} has UPDATE on activity_log_id_seq, which it doesn't need.`,
  ]);
  const migrations = {
    role: API_ROLE,
    object: '_prisma_migrations',
    kind: 'table' as const,
    privileges: ['SELECT'],
  };
  assert.deepEqual(differences({ access: [...approved().access, migrations] }), [
    `${API_ROLE} has SELECT on _prisma_migrations, which it doesn't need.`,
  ]);
});

test('other roles are differences; the platform and superusers need an approved exception', () => {
  const reads = (name: string) => ({
    role: name,
    object: 'users',
    kind: 'table' as const,
    privileges: ['SELECT'],
  });
  const review = reviewAccess(
    approved({
      access: [
        ...approved().access,
        reads('service_role'),
        reads('analyst'),
        reads('supabase_read_only_user'),
        reads('root'),
      ],
      roles: [
        role(API_ROLE),
        role('service_role', { bypassRls: true }),
        role('analyst'),
        role('supabase_read_only_user', { bypassRls: true }),
        role('root', { superuser: true }),
      ],
      defaults: [
        { creator: 'postgres', objects: 'tables', grantee: 'postgres' },
        { creator: 'postgres', objects: 'tables', grantee: 'anon' },
        { creator: 'supabase_admin', objects: 'tables', grantee: 'anon' },
      ],
    }),
  );
  assert.deepEqual(review.differences, [
    'service_role (bypasses row level security) has access to 1 table.',
    'analyst has access to 1 table.',
    'New objects (tables) that postgres creates will be open to anon.',
  ]);
  assert.deepEqual(review.exceptions, [
    'supabase_read_only_user (bypasses row level security) has access to 1 table.',
    'root (superuser) has access to 1 table.',
    'New objects (tables) that supabase_admin creates will be open to anon.',
  ]);
});

// The access model, the migrations and the API's own queries have to agree. These checks read the
// files, so they run on every pull request without a database.

const BACKEND = path.join(__dirname, '..', '..');
const schemaPrisma = readFileSync(path.join(BACKEND, 'prisma', 'schema.prisma'), 'utf8');
const MIGRATIONS = path.join(BACKEND, 'prisma', 'migrations');
const migrations = readdirSync(MIGRATIONS, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => readFileSync(path.join(MIGRATIONS, d.name, 'migration.sql'), 'utf8'))
  .join('\n')
  .replace(/^\s*--.*$/gm, '');

/** Prisma's name for each model, such as priceBook, with its table. */
const tableOf = new Map(
  [...schemaPrisma.matchAll(/^model (\w+) \{[\s\S]*?@@map\("(\w+)"\)/gm)].map(
    ([, model, table]) => [model[0].toLowerCase() + model.slice(1), table],
  ),
);
const sorted = (access: Readonly<Record<string, readonly string[]>>) =>
  Object.fromEntries(
    Object.entries(access)
      .filter(([, privileges]) => privileges.length > 0)
      .map(([name, privileges]) => [name, [...privileges].sort()] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );

test('the access model covers every table of the schema, each with row level security', () => {
  assert.deepEqual(
    [...tableOf.values(), '_prisma_migrations'].sort(),
    Object.keys(API_TABLES).sort(),
  );
  for (const table of Object.keys(API_TABLES))
    assert.match(migrations, new RegExp(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`), table);
});

test('the migrations grant the API role what the access model says, no more and no less', () => {
  const tables: Record<string, string[]> = {};
  const sequences: Record<string, string[]> = {};
  for (const [, privileges, sequence, object] of migrations.matchAll(
    new RegExp(`^GRANT ([A-Z, ]+?) ON (SEQUENCE )?"(\\w+)" TO "${API_ROLE}";`, 'gm'),
  ))
    (sequence ? sequences : tables)[object] = privileges.split(', ');
  assert.deepEqual(sorted(tables), sorted(API_TABLES));
  assert.deepEqual(sorted(sequences), sorted(API_SEQUENCES));

  const policies = [
    ...migrations.matchAll(
      new RegExp(`^CREATE POLICY "\\w+" ON "(\\w+)" FOR ALL TO "${API_ROLE}"`, 'gm'),
    ),
  ].map(([, table]) => table);
  assert.deepEqual(policies.sort(), Object.keys(sorted(API_TABLES)).sort());
});

test('the API queries need exactly the privileges in the access model', () => {
  const needs: Record<string, TablePrivilege[]> = {
    find: ['SELECT'],
    count: ['SELECT'],
    aggregate: ['SELECT'],
    groupBy: ['SELECT'],
    create: ['SELECT', 'INSERT'],
    update: ['SELECT', 'UPDATE'],
    upsert: ['SELECT', 'INSERT', 'UPDATE'],
    delete: ['SELECT', 'DELETE'],
  };
  const query = new RegExp(
    `\\.(${[...tableOf.keys()].join('|')})\\s*\\.(${Object.keys(needs).join('|')})\\w*\\(`,
    'g',
  );
  const src = path.join(BACKEND, 'src');
  const used: Record<string, Set<string>> = {};
  for (const file of readdirSync(src, { recursive: true }) as string[]) {
    // The demo seed signs in as the owner (DIRECT_URL).
    if (!file.endsWith('.ts') || /\.spec\.ts$|^generated|[\\/]seed\.ts$/.test(file)) continue;
    const text = readFileSync(path.join(src, file), 'utf8');
    for (const match of text.matchAll(query)) {
      const [, model, method] = match;
      const call = text.slice(match.index, text.indexOf(';', match.index));
      // An upsert that updates nothing is a SELECT and an INSERT.
      const kind = method === 'upsert' && /update: \{\}/.test(call) ? 'create' : method;
      for (const privilege of needs[kind]) (used[tableOf.get(model)!] ??= new Set()).add(privilege);
    }
  }
  assert.deepEqual(
    sorted(Object.fromEntries(Object.entries(used).map(([t, p]) => [t, [...p]]))),
    sorted(API_TABLES),
  );
});

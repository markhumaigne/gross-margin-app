/**
 * The approved database access (issue #37): which role may do what to which table. The migrations
 * grant it, and `npm run db:access -w backend` compares a live database with it. Change it here and
 * in a new migration together; a check fails when the two, or the API's own queries, disagree.
 */

/** The role the API signs in as. The migrations use another one, which owns the tables. */
export const API_ROLE = 'gross_margin_api';

export const TABLE_PRIVILEGES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
  'MAINTAIN',
] as const;
export type TablePrivilege = (typeof TABLE_PRIVILEGES)[number];

/** Every table of the app, with what the API may do to it. No other role but the owner has any. */
export const API_TABLES: Readonly<Record<string, readonly TablePrivilege[]>> = {
  users: ['SELECT', 'INSERT', 'UPDATE'],
  price_type_grants: ['SELECT', 'INSERT', 'DELETE'],
  price_book_grants: ['SELECT', 'INSERT', 'DELETE'],
  price_books: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  price_book_entries: ['SELECT', 'INSERT', 'DELETE'],
  activity_log: ['SELECT', 'INSERT', 'DELETE'],
  activity_log_settings: ['SELECT'],
  _prisma_migrations: [],
};

export const API_SEQUENCES: Readonly<Record<string, readonly string[]>> = {
  activity_log_id_seq: ['USAGE'],
};

export interface RoleFacts {
  name: string;
  login: boolean;
  superuser: boolean;
  bypassRls: boolean;
  createRole: boolean;
  createDb: boolean;
  replication: boolean;
  memberOf: string[];
}

/** What a role can do to one table or sequence, itself or as a role it belongs to. */
export interface EffectiveAccess {
  role: string;
  object: string;
  kind: 'table' | 'sequence';
  privileges: string[];
}

/** The access settings of a database, read from its catalogs. Holds no table contents. */
export interface AccessSnapshot {
  version: string;
  schema: string;
  /** The roles that DATABASE_URL and DIRECT_URL sign in as; null when DIRECT_URL isn't set. */
  apiLogin: string;
  migrationLogin: string | null;
  tables: { name: string; owner: string; rls: boolean }[];
  policies: {
    table: string;
    name: string;
    command: string;
    permissive: boolean;
    roles: string[];
  }[];
  /** Functions of the schema that can be called directly: not trigger or extension functions. */
  functions: string[];
  /** Everyone's access but the owner's. */
  access: EffectiveAccess[];
  /** The API's role (when it exists) and every role in `access`. */
  roles: RoleFacts[];
  /** Whether the API's role can create objects in the schema. */
  apiCanCreate: boolean;
  /** Privileges that objects created later will give away. */
  defaults: { creator: string; objects: string; grantee: string }[];
}

export interface AccessReview {
  /** Where the database differs from the approved access. */
  differences: string[];
  /** Access the hosting platform keeps for itself: the database owner approves it or not. */
  exceptions: string[];
}

/** Superusers and the roles Supabase runs its own services with; their names are reserved. */
const isPlatform = (role: RoleFacts | undefined, name: string): boolean =>
  role?.superuser === true || name.startsWith('supabase_');

const without = (from: readonly string[], those: readonly string[]): string[] =>
  from.filter((p) => !those.includes(p));

const isAll = (privileges: readonly string[]): boolean =>
  without(TABLE_PRIVILEGES, [...privileges, 'MAINTAIN']).length === 0;

/** One role's access in a line: objects with the same privileges are named together. */
export function describeAccess(access: readonly EffectiveAccess[]): string {
  const byPrivileges = new Map<string, string[]>();
  for (const { object, privileges } of access) {
    const key = isAll(privileges) ? 'every privilege' : privileges.join(', ');
    byPrivileges.set(key, [...(byPrivileges.get(key) ?? []), object]);
  }
  return [...byPrivileges].map(([key, objects]) => `${key} on ${objects.join(', ')}`).join('; ');
}

function reviewTables(db: AccessSnapshot): string[] {
  const found: string[] = [];
  const names = db.tables.map((t) => t.name);
  for (const name of without(Object.keys(API_TABLES), names))
    found.push(`Table ${name} is missing. Apply the migrations first.`);
  for (const name of without(names, Object.keys(API_TABLES)))
    found.push(`${name} is not in the access model.`);
  for (const name of db.functions) found.push(`Function ${name} is not in the access model.`);
  for (const { name, rls } of db.tables)
    if (!rls) found.push(`Row level security is off on ${name}.`);
  const owners = [...new Set(db.tables.map((t) => t.owner))];
  if (owners.length > 1) found.push(`The tables have several owners: ${owners.join(', ')}.`);

  for (const { table, name, roles } of db.policies) {
    const others = without(roles, [API_ROLE]);
    if (others.length > 0) found.push(`Policy ${name} on ${table} lets in ${others.join(', ')}.`);
  }
  for (const [table, privileges] of Object.entries(API_TABLES)) {
    if (privileges.length === 0 || !names.includes(table)) continue;
    const policy = db.policies.some(
      (p) => p.table === table && p.permissive && p.command === 'ALL' && p.roles.includes(API_ROLE),
    );
    if (!policy) found.push(`${table} has no policy that lets in ${API_ROLE}.`);
  }
  return found;
}

function reviewApiRole(db: AccessSnapshot): string[] {
  const role = db.roles.find((r) => r.name === API_ROLE);
  if (!role) return [`Role ${API_ROLE} does not exist. Apply the migrations first.`];

  const found: string[] = [];
  if (!role.login)
    found.push(`${API_ROLE} can't sign in yet. Set its password (README, "Database roles").`);
  const powers = [
    role.superuser && 'is a superuser',
    role.bypassRls && 'bypasses row level security',
    role.createRole && 'can create roles',
    role.createDb && 'can create databases',
    role.replication && 'can replicate the database',
    role.memberOf.length > 0 && `belongs to ${role.memberOf.join(', ')}`,
    db.apiCanCreate && `can create objects in ${db.schema}`,
    db.tables.some((t) => t.owner === API_ROLE) && 'owns tables',
  ];
  for (const power of powers) if (power) found.push(`${API_ROLE} ${power}.`);

  const compare = (
    kind: EffectiveAccess['kind'],
    approved: Readonly<Record<string, readonly string[]>>,
    present: readonly string[],
  ) => {
    const actual = (object: string) =>
      db.access.find((a) => a.role === API_ROLE && a.kind === kind && a.object === object)
        ?.privileges ?? [];
    for (const object of present) {
      const extra = without(actual(object), approved[object] ?? []);
      const missing = without(approved[object] ?? [], actual(object));
      if (extra.length > 0)
        found.push(`${API_ROLE} has ${extra.join(', ')} on ${object}, which it doesn't need.`);
      if (missing.length > 0)
        found.push(`${API_ROLE} is missing ${missing.join(', ')} on ${object}.`);
    }
  };
  compare(
    'table',
    API_TABLES,
    db.tables.map((t) => t.name),
  );
  const sequences = db.access.filter((a) => a.kind === 'sequence').map((a) => a.object);
  compare('sequence', API_SEQUENCES, [...new Set([...Object.keys(API_SEQUENCES), ...sequences])]);
  return found;
}

function reviewLogins(db: AccessSnapshot): string[] {
  const found: string[] = [];
  if (db.apiLogin !== API_ROLE)
    found.push(`The API signs in as ${db.apiLogin}, not ${API_ROLE} (DATABASE_URL).`);
  if (db.migrationLogin !== null) {
    if (db.migrationLogin === db.apiLogin)
      found.push(`The API and the migrations share one login, ${db.apiLogin}.`);
    if (db.tables.some((t) => t.owner !== db.migrationLogin))
      found.push(`The migrations sign in as ${db.migrationLogin}, which doesn't own every table.`);
  }
  return found;
}

/** Compares a database with the approved access. */
export function reviewAccess(db: AccessSnapshot): AccessReview {
  const differences = [...reviewLogins(db), ...reviewTables(db), ...reviewApiRole(db)];
  const exceptions: string[] = [];
  const owners = db.tables.map((t) => t.owner);

  for (const name of [...new Set(db.access.map((a) => a.role))]) {
    if (name === API_ROLE) continue;
    const role = db.roles.find((r) => r.name === name);
    const note = role?.superuser
      ? ' (superuser)'
      : role?.bypassRls
        ? ' (bypasses row level security)'
        : '';
    const count = db.access.filter((a) => a.role === name && a.kind === 'table').length;
    const line = `${name}${note} has access to ${count} ${count === 1 ? 'table' : 'tables'}.`;
    (isPlatform(role, name) ? exceptions : differences).push(line);
  }
  for (const creator of [...new Set(db.defaults.map((d) => d.creator))]) {
    const given = db.defaults.filter((d) => d.creator === creator && d.grantee !== creator);
    if (given.length === 0) continue;
    const objects = [...new Set(given.map((d) => d.objects))].join(', ');
    const grantees = [...new Set(given.map((d) => d.grantee))].join(', ');
    const line = `New objects (${objects}) that ${creator} creates will be open to ${grantees}.`;
    (owners.includes(creator) ? differences : exceptions).push(line);
  }
  return { differences, exceptions };
}

import { Client } from 'pg';
import { schemaOf } from '../env';
import { AccessSnapshot, API_ROLE, TABLE_PRIVILEGES } from './access-model';

type Query = Pick<Client, 'query'>;

/** A connection for catalog queries: pg does not understand Prisma's `schema` parameter. */
function clientFor(connectionString: string): Client {
  const url = new URL(connectionString);
  url.searchParams.delete('schema');
  return new Client({ connectionString: url.toString() });
}

async function onConnection<T>(url: string, run: (client: Client) => Promise<T>): Promise<T> {
  const client = clientFor(url);
  await client.connect();
  try {
    // The server itself refuses any write in this transaction.
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return await run(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

/**
 * Access of every role but the owner. "Can" includes what a role may do after SET ROLE to a role it
 * belongs to, and privileges on single columns. A superuser belongs to every role.
 */
const TABLE_ACCESS = `
  SELECT r.rolname::text AS role, c.relname::text AS object,
         array_agg(p.name ORDER BY p.position) AS privileges
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN pg_roles r
  CROSS JOIN unnest($2::text[]) WITH ORDINALITY AS p(name, position)
  WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND r.oid <> c.relowner
    AND r.rolname !~ '^pg_'
    AND EXISTS (
      SELECT 1 FROM pg_roles x
      WHERE pg_has_role(r.oid, x.oid, 'MEMBER')
        AND CASE WHEN p.name IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
              THEN has_any_column_privilege(x.oid, c.oid, p.name)
              ELSE has_table_privilege(x.oid, c.oid, p.name) END)
  GROUP BY 1, 2 ORDER BY 1, 2`;

const SEQUENCE_ACCESS = `
  SELECT r.rolname::text AS role, c.relname::text AS object,
         array_agg(p.name ORDER BY p.position) AS privileges
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN pg_roles r
  CROSS JOIN unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) WITH ORDINALITY AS p(name, position)
  WHERE n.nspname = $1 AND c.relkind = 'S' AND r.oid <> c.relowner
    AND r.rolname !~ '^pg_'
    AND EXISTS (
      SELECT 1 FROM pg_roles x
      WHERE pg_has_role(r.oid, x.oid, 'MEMBER') AND has_sequence_privilege(x.oid, c.oid, p.name))
  GROUP BY 1, 2 ORDER BY 1, 2`;

/** Reads who can do what in one schema. Only catalogs: no table's rows. */
export async function readAccess(
  db: Query,
  schema: string,
): Promise<Omit<AccessSnapshot, 'apiLogin' | 'migrationLogin'>> {
  const rows = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows;

  const [server] = await rows(
    `SELECT current_setting('server_version') AS version,
            current_setting('server_version_num')::int AS number`,
  );
  // MAINTAIN is new in PostgreSQL 17; asking an older server about it is an error.
  const privileges = TABLE_PRIVILEGES.filter((p) => p !== 'MAINTAIN' || server.number >= 170000);

  const tables = await rows(
    `SELECT c.relname::text AS name, pg_get_userbyid(c.relowner)::text AS owner,
            c.relrowsecurity AS rls
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f') ORDER BY 1`,
    [schema],
  );
  const policies = await rows(
    `SELECT tablename::text AS table, policyname::text AS name, cmd AS command,
            permissive = 'PERMISSIVE' AS permissive, roles::text[] AS roles
     FROM pg_policies WHERE schemaname = $1 ORDER BY 1, 2`,
    [schema],
  );
  const functions = await rows(
    `SELECT p.proname::text AS name
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = $1 AND p.prorettype::regtype::text NOT IN ('trigger', 'event_trigger')
       AND NOT EXISTS (SELECT 1 FROM pg_depend d
         WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
     ORDER BY 1`,
    [schema],
  );
  const tableAccess = await rows(TABLE_ACCESS, [schema, privileges]);
  const sequenceAccess = await rows(SEQUENCE_ACCESS, [schema]);
  const access: AccessSnapshot['access'] = [
    ...tableAccess.map((a) => ({ ...a, kind: 'table' as const })),
    ...sequenceAccess.map((a) => ({ ...a, kind: 'sequence' as const })),
  ];
  const roles = await rows(
    `SELECT r.rolname::text AS name, r.rolcanlogin AS login, r.rolsuper AS superuser,
            r.rolbypassrls AS "bypassRls", r.rolcreaterole AS "createRole",
            r.rolcreatedb AS "createDb", r.rolreplication AS replication,
            ARRAY(SELECT g.rolname::text FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
                  WHERE m.member = r.oid ORDER BY 1) AS "memberOf"
     FROM pg_roles r WHERE r.rolname::text = ANY($1::text[]) ORDER BY 1`,
    [[API_ROLE, ...access.map((a) => a.role)]],
  );
  const creator = await rows(
    `SELECT 1 FROM pg_roles r CROSS JOIN pg_namespace n
     WHERE r.rolname = $1 AND n.nspname = $2 AND has_schema_privilege(r.oid, n.oid, 'CREATE')`,
    [API_ROLE, schema],
  );
  const defaults = await rows(
    `SELECT pg_get_userbyid(d.defaclrole)::text AS creator,
            CASE d.defaclobjtype WHEN 'r' THEN 'tables' WHEN 'S' THEN 'sequences'
              ELSE 'functions' END AS objects,
            CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END AS grantee
     FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
     WHERE d.defaclobjtype IN ('r', 'S', 'f')
       AND (d.defaclnamespace = 0
         OR d.defaclnamespace = (SELECT oid FROM pg_namespace WHERE nspname = $1))
     GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
    [schema],
  );
  return {
    version: server.version,
    schema,
    tables,
    policies,
    functions: functions.map((f) => f.name),
    access,
    roles,
    apiCanCreate: creator.length > 0,
    defaults,
  };
}

const signedInAs = async (db: Query): Promise<string> =>
  (await db.query('SELECT session_user::text AS name')).rows[0].name;

/** The access settings of the database that DATABASE_URL points at, with who signs in to it. */
export async function accessSnapshot(
  databaseUrl: string,
  directUrl: string | undefined,
): Promise<AccessSnapshot> {
  const read = await onConnection(databaseUrl, async (client) => ({
    ...(await readAccess(client, schemaOf(databaseUrl))),
    apiLogin: await signedInAs(client),
  }));
  return { ...read, migrationLogin: directUrl ? await onConnection(directUrl, signedInAs) : null };
}

import assert from 'node:assert/strict';
import { Client } from 'pg';
import { test } from '../../../shared/testing/harness';
import { freshDb } from '../../test/db-helpers';
import { TEST_DB } from '../../test/db-settings';
import { API_ROLE, reviewAccess } from './access-model';
import { readAccess } from './access-snapshot';

/** Runs as the tables' owner in a transaction that is always rolled back. */
async function asOwner(run: (client: Client) => Promise<void>): Promise<void> {
  const url = new URL(TEST_DB.directUrl);
  url.searchParams.delete('schema');
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL search_path TO "${TEST_DB.schema}"`);
    await run(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

test('the migrations give the test schema the approved access', async () => {
  await asOwner(async (client) => {
    const review = async () => {
      const db = await readAccess(client, TEST_DB.schema);
      // Who signs in, and whether the role can yet, is up to each database's owner.
      const roles = db.roles.map((r) => ({ ...r, login: true }));
      return reviewAccess({ ...db, roles, apiLogin: API_ROLE, migrationLogin: null }).differences;
    };
    assert.deepEqual(await review(), []);

    await client.query(`GRANT UPDATE ("reason") ON "activity_log" TO "${API_ROLE}"`);
    await client.query('ALTER TABLE "users" DISABLE ROW LEVEL SECURITY');
    assert.deepEqual(await review(), [
      'Row level security is off on users.',
      `${API_ROLE} has UPDATE on activity_log, which it doesn't need.`,
    ]);
  });
});

test("the API role can do the API's work and nothing else", async () => {
  await (await freshDb()).$disconnect();
  await asOwner(async (client) => {
    await client.query(`GRANT "${API_ROLE}" TO CURRENT_USER`);
    await client.query(`SET LOCAL ROLE "${API_ROLE}"`);

    const seen = await client.query('SELECT count(*)::int AS n FROM "users"');
    assert.equal(seen.rows[0].n, 5);
    await client.query(`UPDATE "users" SET "active" = false WHERE "id" = 'u-4'`);
    await client.query(
      `INSERT INTO "activity_log" ("actor_username", "actor_name", "action", "summary", "result")
       VALUES ('admin', 'Demo Admin', 'test', 'api role', 'succeeded')`,
    );
    // The foreign keys clear a deleted book's rows and grants.
    await client.query(`DELETE FROM "price_books" WHERE "id" = 'PL000013'`);

    for (const refused of [
      'DELETE FROM "users"',
      'TRUNCATE "price_books" CASCADE',
      `UPDATE "activity_log" SET "summary" = 'rewritten'`,
      'UPDATE "activity_log_settings" SET "retention_days" = 1',
      'ALTER TABLE "activity_log" DISABLE TRIGGER "activity_log_append_only"',
      'ALTER TABLE "users" DISABLE ROW LEVEL SECURITY',
      'DROP TABLE "users"',
      'SELECT * FROM "_prisma_migrations"',
      'CREATE TABLE "extra" ("id" INTEGER)',
    ]) {
      await client.query('SAVEPOINT before');
      await assert.rejects(
        client.query(refused),
        (e: { code?: string }) => e.code === '42501',
        refused,
      );
      await client.query('ROLLBACK TO SAVEPOINT before');
    }
  });
});

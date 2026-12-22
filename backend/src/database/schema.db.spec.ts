import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { Client } from 'pg';
import { test } from '../../../shared/testing/harness';
import { freshDb, ownerDb } from '../../test/db-helpers';
import { dateValue, isoDate } from './mappers';
import { seedIfEmpty } from './seed';
import { TEST_DB } from '../../test/db-settings';

const code = (e: unknown): unknown => (e as { code?: unknown }).code;
const user = (over: Record<string, unknown>) => ({
  id: 'x-1',
  username: 'extra',
  displayName: 'Extra',
  passwordHash: '$2b$12$placeholder',
  role: 'admin',
  ...over,
});

test('migrations enable RLS on every table and drop the product catalog', async () => {
  const { directUrl, schema } = TEST_DB;
  const url = new URL(directUrl);
  url.searchParams.delete('schema');
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const { rows } = await client.query(
      "SELECT relname, relrowsecurity FROM pg_class WHERE relnamespace = $1::regnamespace AND relname IN ('users','price_books','price_book_entries','_prisma_migrations','activity_log','activity_log_settings','price_type_grants','price_book_grants')",
      [schema],
    );
    assert.equal(rows.length, 8);
    assert.ok(rows.every((r) => r.relrowsecurity === true));
    const products = await client.query(
      "SELECT 1 FROM pg_class WHERE relnamespace = $1::regnamespace AND relname = 'products'",
      [schema],
    );
    assert.equal(products.rows.length, 0);
  } finally {
    await client.end();
  }
});

test('a calendar date round-trips without shifting', async () => {
  const db = await freshDb();
  try {
    await db.priceBook.create({
      data: {
        id: 'PL000099',
        name: 'Date check',
        effectiveDate: dateValue('2026-11-30'),
        active: true,
        updatedAt: new Date(),
        updatedBy: 'test',
      },
    });
    const row = await db.priceBook.findUniqueOrThrow({ where: { id: 'PL000099' } });
    assert.equal(isoDate(row.effectiveDate), '2026-11-30');
  } finally {
    await db.$disconnect();
  }
});

test('only one Accounting Head can exist', async () => {
  const db = await freshDb();
  try {
    await assert.rejects(
      db.user.create({ data: user({ role: 'accounting-head' }) }),
      (e) => code(e) === 'P2002',
    );
  } finally {
    await db.$disconnect();
  }
});

test('the database refuses a second Product Head', async () => {
  const db = await freshDb();
  try {
    await assert.rejects(
      db.user.create({ data: user({ role: 'product-head' }) }),
      (e) => code(e) === 'P2002',
    );
  } finally {
    await db.$disconnect();
  }
});

test('the role check accepts the new roles and refuses product-team', async () => {
  const db = await freshDb();
  try {
    await db.user.create({ data: user({ id: 'x-1', username: 'pm', role: 'product-manager' }) });
    await db.user.create({ data: user({ id: 'x-2', username: 'pa', role: 'product-assistant' }) });
    await assert.rejects(
      db.user.create({ data: user({ id: 'x-3', username: 'old', role: 'product-team' }) }),
    );
  } finally {
    await db.$disconnect();
  }
});

test('the database refuses a resigned account that is active', async () => {
  const db = await freshDb();
  try {
    await assert.rejects(db.user.create({ data: user({ resignedAt: new Date(), active: true }) }));
    await db.user.create({ data: user({ resignedAt: new Date(), active: false }) });
  } finally {
    await db.$disconnect();
  }
});

test('grants accept only PL, PS and PI types', async () => {
  const db = await freshDb();
  try {
    await db.priceTypeGrant.create({ data: { userId: 'u-1', priceType: 'PS' } });
    await assert.rejects(db.priceTypeGrant.create({ data: { userId: 'u-1', priceType: 'PX' } }));
  } finally {
    await db.$disconnect();
  }
});

test('deleting a price book or an account removes its grants', async () => {
  const db = await freshDb();
  try {
    await db.user.create({ data: user({ role: 'product-manager' }) });
    await db.priceBookGrant.create({ data: { userId: 'x-1', priceBookId: 'PL000013' } });
    await db.priceBookGrant.create({ data: { userId: 'x-1', priceBookId: 'PL000030' } });
    await db.priceTypeGrant.create({ data: { userId: 'x-1', priceType: 'PI' } });
    await db.priceBook.delete({ where: { id: 'PL000013' } });
    assert.deepEqual(
      (await db.priceBookGrant.findMany({ where: { userId: 'x-1' } })).map((g) => g.priceBookId),
      ['PL000030'],
    );
    // Not something the API can do: it keeps every account.
    await ownerDb().user.delete({ where: { id: 'x-1' } });
    assert.equal(await db.priceBookGrant.count({ where: { userId: 'x-1' } }), 0);
    assert.equal(await db.priceTypeGrant.count({ where: { userId: 'x-1' } }), 0);
  } finally {
    await db.$disconnect();
  }
});

test('usernames are unique regardless of case', async () => {
  const db = await freshDb();
  try {
    await assert.rejects(
      db.user.create({ data: user({ username: 'ADMIN' }) }),
      (e) => code(e) === 'P2002',
    );
  } finally {
    await db.$disconnect();
  }
});

test('Support is refused on a non-PS book', async () => {
  const db = await freshDb();
  try {
    await assert.rejects(
      db.priceBookEntry.create({
        data: {
          priceBookId: 'PL000013',
          position: 99,
          productId: 'SUPPORT-CHECK',
          effectiveStart: dateValue('2026-01-01'),
          support: '100.00',
        },
      }),
    );
  } finally {
    await db.$disconnect();
  }
});

test('seed never wipes an existing database', async () => {
  const db = await freshDb();
  try {
    assert.equal(await seedIfEmpty(db), 'skipped');
    assert.equal(await db.user.count(), 5);
  } finally {
    await db.$disconnect();
  }
});

test('seeded accounts store bcrypt hashes, not passwords', async () => {
  const db = await freshDb();
  try {
    const users = await db.user.findMany();
    assert.equal(users.length, 5);
    assert.ok(users.every((u) => u.passwordHash.startsWith('$2')));
    const admin = users.find((u) => u.username === 'admin');
    assert.ok(admin && bcrypt.compareSync('Admin123!', admin.passwordHash));
    assert.ok(users.every((u) => !JSON.stringify(u).includes('Admin123!')));
  } finally {
    await db.$disconnect();
  }
});

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'prisma', 'migrations');
const migrationSql = (name: string): string =>
  readFileSync(path.join(MIGRATIONS_DIR, name, 'migration.sql'), 'utf8');
const BEFORE_PRODUCT_ROLES = [
  '20261126000000_init',
  '20261126120000_rls_prisma_migrations',
  '20261126130000_drop_products',
  '20261201000000_activity_log',
];

/**
 * Applies the migrations before the product roles in a throwaway schema (dropped afterwards), so
 * the product roles migration can run against data the real database might hold.
 */
async function beforeProductRoles(run: (client: Client) => Promise<void>): Promise<void> {
  const url = new URL(TEST_DB.directUrl);
  url.searchParams.delete('schema');
  const client = new Client({ connectionString: url.toString() });
  const schema = 'migration_check_' + Math.random().toString(36).slice(2, 10);
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query('CREATE TABLE "_prisma_migrations" ("id" TEXT)');
    for (const name of BEFORE_PRODUCT_ROLES) await client.query(migrationSql(name));
    await run(client);
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
}

const insertAccount = (client: Client, id: string, username: string, role: string) =>
  client.query(
    `INSERT INTO "users" ("id", "username", "display_name", "password_hash", "role", "updated_at")
     VALUES ($1, $2, $2, 'x', $3, now())`,
    [id, username, role],
  );

test('the migration makes the one Product Team account the Product Head', async () => {
  await beforeProductRoles(async (client) => {
    await insertAccount(client, 'u-1', 'admin', 'admin');
    await insertAccount(client, 'u-3', 'productteam', 'product-team');
    await client.query(migrationSql('20261202000000_product_roles'));
    const { rows } = await client.query('SELECT "id", "role" FROM "users" ORDER BY "id"');
    assert.deepEqual(rows, [
      { id: 'u-1', role: 'admin' },
      { id: 'u-3', role: 'product-head' },
    ]);
  });
});

test('the migration stops, changing nothing, with several Product Team accounts', async () => {
  await beforeProductRoles(async (client) => {
    await insertAccount(client, 'u-3', 'productteam', 'product-team');
    await insertAccount(client, 'u-4', 'promo.lead', 'product-team');
    await assert.rejects(
      client.query(migrationSql('20261202000000_product_roles')),
      /Found 2 Product Team accounts \(productteam, promo\.lead\)/,
    );
    const { rows } = await client.query('SELECT "role" FROM "users" ORDER BY "id"');
    assert.deepEqual(rows, [{ role: 'product-team' }, { role: 'product-team' }]);
    const grants = await client.query("SELECT to_regclass('price_type_grants') AS t");
    assert.equal(grants.rows[0].t, null);
  });
});

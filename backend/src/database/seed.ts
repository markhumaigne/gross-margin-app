import bcrypt from 'bcryptjs';
import type { Prisma, PrismaClient } from '../generated/prisma/client';
import { SEED_PRICE_BOOKS } from '../../../shared/price-books/seed';
import { SEED_USERS } from '../../../shared/accounts/seed';
import { lock, TX_OPTIONS, USERS_LOCK } from './locks';
import { bookToRows } from './mappers';

export const BCRYPT_COST = 12;
let hashed: Promise<string[]> | undefined;

/** Hashes once per process: cost 12 is deliberately slow and tests reseed before every test. */
const seedHashes = (): Promise<string[]> =>
  (hashed ??= Promise.all(SEED_USERS.map((u) => bcrypt.hash(u.password, BCRYPT_COST))));

async function insertSeed(db: Prisma.TransactionClient, hashes: string[]): Promise<void> {
  await db.user.createMany({
    data: SEED_USERS.map((u, i) => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      passwordHash: hashes[i],
      role: u.role,
      active: u.active,
      resignedAt: u.resignedAt ? new Date(u.resignedAt) : null,
    })),
  });
  const rows = SEED_PRICE_BOOKS.map(bookToRows);
  await db.priceBook.createMany({ data: rows.map((r) => r.book) });
  await db.priceBookEntry.createMany({ data: rows.flatMap((r) => r.entries) });
  await db.priceTypeGrant.createMany({
    data: SEED_USERS.flatMap((u) =>
      (u.access?.types ?? []).map((priceType) => ({ userId: u.id, priceType })),
    ),
  });
  await db.priceBookGrant.createMany({
    data: SEED_USERS.flatMap((u) =>
      (u.access?.priceIds ?? []).map((priceBookId) => ({ userId: u.id, priceBookId })),
    ),
  });
}

/**
 * Why the demo seed must not run with these settings, or null. Its passwords are public, so it is
 * for development and test databases only, never production.
 */
export function demoSeedRefusal(env: Record<string, string | undefined>): string | null {
  return env['NODE_ENV']?.trim().toLowerCase() === 'production'
    ? 'The demo seed does not run with NODE_ENV=production: its passwords are public. ' +
        'Create the first Admin with "npm run db:setup -w backend" instead.'
    : null;
}

/**
 * Development only (`npm run db:seed:demo`): seeds the demo data only into an empty database;
 * existing accounts are never touched.
 */
export async function seedIfEmpty(db: PrismaClient): Promise<'seeded' | 'skipped'> {
  const hashes = await seedHashes();
  return db.$transaction(async (tx) => {
    await lock(tx, USERS_LOCK);
    if ((await tx.user.count()) > 0) return 'skipped';
    await insertSeed(tx, hashes);
    return 'seeded';
  }, TX_OPTIONS);
}

async function clear(tx: Prisma.TransactionClient): Promise<void> {
  await lock(tx, USERS_LOCK);
  await tx.priceBookEntry.deleteMany();
  await tx.priceBook.deleteMany();
  await tx.user.deleteMany();
}

/** Test schema only: callers must have passed testDatabase(). Prisma queries, never TRUNCATE. */
export async function resetAndSeed(db: PrismaClient): Promise<void> {
  const hashes = await seedHashes();
  await db.$transaction(async (tx) => {
    await clear(tx);
    await insertSeed(tx, hashes);
  }, TX_OPTIONS);
}

/**
 * Test schema only, as resetAndSeed: no accounts and no price books, like a new installation
 * after its migrations.
 */
export async function resetToEmpty(db: PrismaClient): Promise<void> {
  await db.$transaction(clear, TX_OPTIONS);
}

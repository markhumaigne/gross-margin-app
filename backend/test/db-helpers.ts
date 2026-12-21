import { config } from 'dotenv';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createPrismaClient } from '../src/database/prisma.service';
import { resetAndSeed, resetToEmpty } from '../src/database/seed';
import { TEST_DB } from './db-settings';

config({ quiet: true });

/** A client for the test schema, reset to the demo seed. Refuses unless testDatabase() passes. */
export async function freshDb(): Promise<PrismaClient> {
  const db = createPrismaClient(TEST_DB.databaseUrl);
  await resetAndSeed(db);
  return db;
}

/**
 * A client for the test schema with no accounts or price books, like a new installation after its
 * migrations. The activity log is append-only, so its older entries stay.
 */
export async function emptyDb(): Promise<PrismaClient> {
  const db = createPrismaClient(TEST_DB.databaseUrl);
  await resetToEmpty(db);
  return db;
}

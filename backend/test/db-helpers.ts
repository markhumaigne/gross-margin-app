import { config } from 'dotenv';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createPrismaClient } from '../src/database/prisma.service';
import { resetAndSeed, resetToEmpty } from '../src/database/seed';
import { TEST_DB } from './db-settings';

config({ quiet: true });

let owner: PrismaClient | undefined;

/**
 * A client that signs in like the migrations do (TEST_DIRECT_URL), for what the API's own role may
 * not do, such as emptying the tables between checks. Shared by all checks: don't disconnect it.
 */
export const ownerDb = (): PrismaClient => (owner ??= createPrismaClient(TEST_DB.directUrl));

/**
 * A client for the test schema, reset to the demo seed. Refuses unless testDatabase() passes. It
 * signs in like the API does, so a check fails when the API lacks a privilege it needs.
 */
export async function freshDb(): Promise<PrismaClient> {
  await resetAndSeed(ownerDb());
  return createPrismaClient(TEST_DB.databaseUrl);
}

/**
 * A client for the test schema with no accounts or price books, like a new installation after its
 * migrations. The activity log is append-only, so its older entries stay.
 */
export async function emptyDb(): Promise<PrismaClient> {
  await resetToEmpty(ownerDb());
  return createPrismaClient(TEST_DB.databaseUrl);
}

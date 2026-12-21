// Development only: `npm run db:seed:demo -w backend`. Adds the demo accounts (README, "Demo
// accounts for development and tests") and three demo price books to an empty database. Their
// passwords are public, so a real installation creates its first Admin with `npm run db:setup`.
import { config } from 'dotenv';
import { createPrismaClient } from '../src/database/prisma.service';
import { demoSeedRefusal, seedIfEmpty } from '../src/database/seed';

config({ quiet: true });

async function main(): Promise<void> {
  const refusal = demoSeedRefusal(process.env);
  if (refusal) throw new Error(refusal);
  const url = process.env['DIRECT_URL'];
  if (!url) throw new Error('DIRECT_URL is not set. Add it to backend/.env.');
  const db = createPrismaClient(url);
  try {
    const outcome = await seedIfEmpty(db);
    console.log(
      outcome === 'seeded'
        ? 'Seeded the demo accounts and price books. Their passwords are public: use this ' +
            'database only for development.'
        : 'Database already has accounts; demo seed skipped.',
    );
  } finally {
    await db.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const SKIPPED_FOLDERS = /(^|[\\/])(node_modules|generated|dist)[\\/]/;

/**
 * Loads the checks that sit next to the code they test, so each registers with the harness.
 * Unit checks are `*.spec.ts`; checks that need the test database are `*.db.spec.ts` and load
 * only for `kind: 'db'`. Files load in path order, so runs are repeatable.
 */
export function loadSpecs(folders: readonly string[], kind: 'unit' | 'db' = 'unit'): void {
  for (const folder of folders) {
    const files = (readdirSync(folder, { recursive: true }) as string[]).sort();
    for (const file of files) {
      if (!file.endsWith('.spec.ts') || SKIPPED_FOLDERS.test(file)) continue;
      if (file.endsWith('.db.spec.ts') !== (kind === 'db')) continue;
      require(join(folder, file));
    }
  }
}

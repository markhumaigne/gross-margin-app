import { join } from 'node:path';
import { runAll } from '../../shared/testing/harness';
import { loadSpecs } from '../../shared/testing/specs';

// Checks next to the code in backend/src and backend/scripts (database checks run in test/db.ts).
loadSpecs([join(__dirname, '../src'), join(__dirname, '../scripts')]);

void runAll();

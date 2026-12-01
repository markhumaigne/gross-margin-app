import { join } from 'node:path';
import { runAll } from '../../shared/testing/harness';
import { loadSpecs } from '../../shared/testing/specs';
import './mappers.test';
import './auth.test';
import './accounts.test';
import './activity.test';

// Checks next to the code in backend/src (database checks run in test/db.ts).
loadSpecs([join(__dirname, '../src')]);

void runAll();

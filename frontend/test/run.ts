import { join } from 'node:path';
import { runAll } from '../../shared/testing/harness';
import { loadSpecs } from '../../shared/testing/specs';
import './core.test';
import './activity.test';
import './user-accounts.test';
import './sales-report.test';
import './price-match.test';
import './sample-export.test';

// Checks next to the code: shared rules and framework-free frontend code.
loadSpecs([join(__dirname, '../../shared'), join(__dirname, '../src')]);

void runAll();

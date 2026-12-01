import { join } from 'node:path';
import { runAll } from '../../shared/testing/harness';
import { loadSpecs } from '../../shared/testing/specs';

// Checks next to the code: shared rules and framework-free frontend code.
loadSpecs([join(__dirname, '../../shared'), join(__dirname, '../src')]);

void runAll();

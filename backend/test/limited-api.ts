import 'reflect-metadata';
import { createApplication } from '../src/create-app';
import { requireRuntimeEnv } from '../src/env';
import { REDUCED_REQUEST_LIMITS, REDUCED_WORKBOOK_LIMITS } from './reduced-limits';

/**
 * The API with small limits, for the browser checks of e2e/calculator/workbook-limits.spec.ts.
 * Only playwright.config.ts starts it, with the test database; it reads no .env file itself.
 */
async function start() {
  requireRuntimeEnv();
  const app = await createApplication(true, REDUCED_REQUEST_LIMITS, REDUCED_WORKBOOK_LIMITS);
  await app.listen(Number(process.env['PORT']), '127.0.0.1');
}
void start();

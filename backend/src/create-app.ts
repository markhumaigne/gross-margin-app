import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { json } from 'express';
import { AppModule } from './app.module';
import { trustedProxies } from './env';
import { SafeLogger } from './logging/safe-logger';
import { DEFAULT_REQUEST_LIMITS, RequestLimits } from './requests/request-limits';
import { defaultWorkbookLimits, WorkbookLimits } from './workbooks/workbook-limits';
/**
 * The API. Request bodies are read only after the sign-in guard, by RequestBodyInterceptor, each
 * up to its operation's limit, and workbooks are processed in turn within `workbookLimits`; tests
 * pass small ones. The public sign-in is the exception: its body is read below, up to 10 KB, and
 * the interceptor then leaves it as it is.
 */
export async function createApplication(
  quiet = false,
  limits: RequestLimits = DEFAULT_REQUEST_LIMITS,
  workbookLimits: WorkbookLimits = defaultWorkbookLimits(),
) {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.withLimits(limits, workbookLimits),
    {
      bodyParser: false,
      logger: quiet ? false : new SafeLogger(),
    },
  );
  // Whose word to take for a visitor's address (requests/visitor-address.ts).
  app.set('trust proxy', trustedProxies());
  // A username and a password are small; the public sign-in never reads a large body.
  // (Express matches this path without regard to case or a trailing slash, as it does the route.)
  app.use('/api/auth/login', json({ limit: '10kb' }));
  app.use(
    (
      _request: unknown,
      response: { setHeader: (key: string, value: string) => void },
      next: () => void,
    ) => {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      next();
    },
  );
  return app;
}

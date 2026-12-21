import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DEFAULT_REQUEST_LIMITS, RequestLimits } from './requests/request-limits';
/**
 * The API. Request bodies are read only after the sign-in guard, by RequestBodyInterceptor, each
 * up to its operation's limit; tests pass small `limits`.
 */
export async function createApplication(
  quiet = false,
  limits: RequestLimits = DEFAULT_REQUEST_LIMITS,
) {
  const app = await NestFactory.create(AppModule.withLimits(limits), {
    bodyParser: false,
    ...(quiet ? { logger: false as const } : {}),
  });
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

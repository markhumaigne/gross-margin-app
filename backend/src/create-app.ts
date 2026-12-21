import { NestFactory } from '@nestjs/core';
import { json } from 'express';
import { AppModule } from './app.module';
export async function createApplication(quiet = false) {
  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
    ...(quiet ? { logger: false as const } : {}),
  });
  // A username and a password are small; the public sign-in never reads a large body.
  // (Express matches this path without regard to case or a trailing slash, as it does the route.)
  app.use('/api/auth/login', json({ limit: '10kb' }));
  // The export request posts the calculated result back; keep this above MAX_RESULT_BYTES.
  app.use(json({ limit: '101mb' }));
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

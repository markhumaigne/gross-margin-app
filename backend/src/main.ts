import 'reflect-metadata';
import { config } from 'dotenv';
import { ActivityCleanupService } from './activity/activity-cleanup.service';
import { createApplication } from './create-app';
import { listenHost, requireRuntimeEnv } from './env';
import { describeError } from './logging/safe-logger';
async function bootstrap() {
  config({ quiet: true });
  requireRuntimeEnv();
  // Node would print the whole error before it stops, with what its message quotes.
  process.on('uncaughtException', (error) => {
    console.error('Stopped by an unexpected error: ' + describeError(error));
    process.exit(1);
  });
  const app = await createApplication();
  const host = listenHost();
  const port = Number(process.env.PORT || 3000);
  await app.listen(port, host);
  // Deletes activity log entries older than the retention setting, now and every six hours.
  app.get(ActivityCleanupService).start();
  console.log('Bank rate API ready at http://' + host + ':' + port);
}
void bootstrap();

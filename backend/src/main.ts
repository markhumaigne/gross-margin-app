import 'reflect-metadata';
import { config } from 'dotenv';
import { ActivityCleanupService } from './activity/activity-cleanup.service';
import { createApplication } from './create-app';
import { requireRuntimeEnv } from './env';
async function bootstrap() {
  config({ quiet: true });
  requireRuntimeEnv();
  const app = await createApplication();
  await app.listen(Number(process.env.PORT || 3000), '127.0.0.1');
  // Deletes activity log entries older than the retention setting, now and every six hours.
  app.get(ActivityCleanupService).start();
  console.log('Bank rate API ready at http://127.0.0.1:' + Number(process.env.PORT || 3000));
}
void bootstrap();

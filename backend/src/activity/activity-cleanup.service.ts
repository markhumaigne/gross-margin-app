import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ActivityLogService } from './activity-log.service';

/** How often the running API deletes expired activity log entries. */
export const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * The scheduled cleanup: deletes activity log entries older than the retention setting when the
 * API starts and every six hours while it runs. main.ts starts it; tests never do. (Supabase
 * pg_cron can run the same delete instead; see README.)
 */
@Injectable()
export class ActivityCleanupService implements OnModuleDestroy {
  private readonly logger = new Logger('ActivityCleanup');
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly activity: ActivityLogService) {}

  start(): void {
    if (this.timer) return;
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), CLEANUP_INTERVAL_MS);
    this.timer.unref();
  }

  async runOnce(): Promise<number> {
    try {
      const deleted = await this.activity.purgeExpired();
      if (deleted > 0) this.logger.log(`Deleted ${deleted} expired activity log entries.`);
      return deleted;
    } catch (error) {
      this.logger.error(
        'Could not delete expired activity log entries: ' +
          (error instanceof Error ? error.message : String(error)),
      );
      return 0;
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

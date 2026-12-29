import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ActivityEntry,
  ActivityFilter,
  ActivityPage,
  ActivityPerson,
  validateActivityFilter,
} from '../../../shared/activity/activity';
import { seesAccessAttempts } from '../../../shared/accounts/roles';
import { manilaFileStamp } from '../../../shared/common/dates';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import { CurrentUser } from '../auth/permissions';
import { WorkbookJob } from '../workbooks/workbook-jobs';
import { activityWorkbook, describeFilter } from './activity-export';
import { ActivityLogService, actorOf } from './activity-log.service';

type SearchBody = Record<string, unknown> | undefined;

function parseFilter(body: SearchBody): ActivityFilter {
  const filter = validateActivityFilter(body ?? {});
  if (typeof filter === 'string') throw new BadRequestException(filter);
  return filter;
}

function parsePage(value: unknown): number {
  if (value === undefined || value === '') return 1;
  const page = Number(value);
  if (!Number.isInteger(page) || page < 1 || page > 100_000)
    throw new BadRequestException('The page number is not valid.');
  return page;
}

/**
 * Every signed-in user may read the activity log; what each one sees is limited by role in
 * ActivityLogService. There is no route that writes, edits or deletes entries.
 * The filters hold usernames and file names, so they come in the body: every proxy on the way may
 * write a request's address to its log.
 */
@Controller('api/activity')
export class ActivityController {
  constructor(private readonly activity: ActivityLogService) {}

  @Post('search')
  @HttpCode(200)
  list(@CurrentUser() viewer: UserAccount, @Body() body: SearchBody): Promise<ActivityPage> {
    return this.activity.list(viewer, parseFilter(body), parsePage(body?.['page']));
  }

  @Get('people')
  people(@CurrentUser() viewer: UserAccount): Promise<ActivityPerson[]> {
    return this.activity.people(viewer);
  }

  @Post('export')
  @HttpCode(200)
  @WorkbookJob()
  async export(
    @CurrentUser() viewer: UserAccount,
    @Body() body: SearchBody,
    @Res() response: Response,
  ): Promise<void> {
    const filter = parseFilter(body);
    const now = new Date();
    const entries = await this.activity.entriesForExport(viewer, filter);
    const person = filter.account
      ? (await this.activity.people(viewer)).find((p) => p.accountId === filter.account)
      : undefined;
    const accountLabel = person ? `${person.name} (${person.username})` : undefined;
    const buffer = await activityWorkbook(
      entries,
      filter,
      viewer.displayName,
      now,
      accountLabel,
      seesAccessAttempts(viewer.role),
    );
    const fileName = `Activity_Log_${manilaFileStamp(now)}.xlsx`;
    await this.activity.record({
      actor: actorOf(viewer),
      action: 'activity.exported',
      targets: [fileName],
      summary: `${fileName} · ${entries.length} entries`,
      details: {
        fileName,
        rows: entries.length,
        filters: describeFilter(filter, accountLabel),
      },
    });
    response.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    response.setHeader('Cache-Control', 'no-store');
    response.send(buffer);
  }

  @Get(':id')
  find(@CurrentUser() viewer: UserAccount, @Param('id') id: string): Promise<ActivityEntry> {
    return this.activity.find(viewer, id);
  }
}

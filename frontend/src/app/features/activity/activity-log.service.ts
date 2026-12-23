import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  ActivityEntry,
  ActivityFilter,
  ActivityPage,
  ActivityPerson,
  activitySearch,
} from '../../../../../shared/activity/activity';
import { Result } from '../../../../../shared/common/result';
import { saveDownload } from '../../core/downloads';
import { apiResult } from '../../core/api-result';

/**
 * Reads the activity log. The browser can only read it: entries are written by the server as
 * part of each action, and there is no API to add, edit or delete them. Filters are sent in the
 * body, because proxies write addresses to their logs.
 */
@Injectable({ providedIn: 'root' })
export class ActivityLogService {
  private readonly http = inject(HttpClient);

  list(filter: ActivityFilter, page: number): Promise<Result<ActivityPage>> {
    return apiResult(
      firstValueFrom(
        this.http.post<ActivityPage>('/api/activity/search', activitySearch(filter, page)),
      ),
    );
  }

  people(): Promise<Result<ActivityPerson[]>> {
    return apiResult(firstValueFrom(this.http.get<ActivityPerson[]>('/api/activity/people')));
  }

  entry(id: string): Promise<Result<ActivityEntry>> {
    return apiResult(
      firstValueFrom(this.http.get<ActivityEntry>(`/api/activity/${encodeURIComponent(id)}`)),
    );
  }

  /** Downloads the filtered list as an Excel workbook (the export itself is logged). */
  async export(filter: ActivityFilter): Promise<Result<void>> {
    const result = await apiResult(
      firstValueFrom(
        this.http.post('/api/activity/export', activitySearch(filter), {
          responseType: 'blob',
          observe: 'response',
        }),
      ),
    );
    if (!result.ok) return result;
    saveDownload(result.value, 'Activity_Log.xlsx');
    return { ok: true, value: undefined };
  }
}

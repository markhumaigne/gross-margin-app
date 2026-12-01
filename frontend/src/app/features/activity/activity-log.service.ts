import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  ActivityEntry,
  ActivityFilter,
  ActivityPage,
  ActivityPerson,
  activityQuery,
} from '../../../../../shared/activity/activity';
import { Result } from '../../../../../shared/domain/result';
import { saveDownload } from '../../services/excel-api.service';
import { apiResult } from '../../core/api-result';

/**
 * Reads the activity log. The browser can only read it: entries are written by the server as
 * part of each action, and there is no API to add, edit or delete them.
 */
@Injectable({ providedIn: 'root' })
export class ActivityLogService {
  private readonly http = inject(HttpClient);

  list(filter: ActivityFilter, page: number): Promise<Result<ActivityPage>> {
    return apiResult(
      firstValueFrom(
        this.http.get<ActivityPage>('/api/activity', { params: activityQuery(filter, page) }),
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
        this.http.get('/api/activity/export', {
          params: activityQuery(filter),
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

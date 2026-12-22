import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom, Observable, takeUntil } from 'rxjs';
import {
  CalculationResponse,
  Configuration,
  PriceSupport,
  ReportUpload,
  WorkbookPreview,
} from './models';
@Injectable({ providedIn: 'root' })
export class ExcelApiService {
  private readonly http = inject(HttpClient);
  defaults() {
    return firstValueFrom(this.http.get<Configuration>('/api/config/defaults'));
  }
  /** `cancelled` stops the upload when it emits, so the server can take the next workbook. */
  preview(file: File, headerRow: number | undefined, cancelled: Observable<void>) {
    const data = new FormData();
    data.append('file', file);
    return firstValueFrom(
      this.http
        .post<WorkbookPreview>(
          `/api/excel/preview${headerRow ? '?headerRow=' + headerRow : ''}`,
          data,
        )
        .pipe(takeUntil(cancelled)),
    );
  }
  calculate(
    sales: ReportUpload,
    configuration: Configuration,
    priceSupport: readonly PriceSupport[] = [],
  ) {
    const data = new FormData();
    data.append('sales', sales.file);
    data.append('options', JSON.stringify({ sales: sales.selection, configuration, priceSupport }));
    return firstValueFrom(this.http.post<CalculationResponse>('/api/excel/calculate', data));
  }
  import(file: File) {
    const data = new FormData();
    data.append('file', file);
    return firstValueFrom(this.http.post<Configuration>('/api/config/import', data));
  }
  exportConfig(configuration: Configuration) {
    return firstValueFrom(
      this.http.post('/api/config/export', configuration, {
        responseType: 'blob',
        observe: 'response',
      }),
    );
  }
  exportReport(calculation: CalculationResponse) {
    return firstValueFrom(
      this.http.post('/api/excel/export', calculation, {
        responseType: 'blob',
        observe: 'response',
      }),
    );
  }
}

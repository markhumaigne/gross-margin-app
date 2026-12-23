import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  PayloadTooLargeException,
  Post,
  Query,
  Res,
  UploadedFile,
} from '@nestjs/common';
import { Response } from 'express';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { z } from 'zod';
import { ACTIVITY_ACTIONS, ActivityAction } from '../../../../shared/activity/activity';
import { manilaFileStamp } from '../../../../shared/common/dates';
import type { UserAccount } from '../../../../shared/accounts/user-accounts';
import {
  Calculation,
  Configuration,
  PriceSupport,
  Selection,
} from '../../../../shared/calculator/models';
import { ActivityDraft, ActivityLogService, actorOf } from '../../activity/activity-log.service';
import { count, peso } from '../../activity/describe';
import { CalculationService } from '../calculation/calculation.service';
import { ConfigService } from '../config/config.service';
import { ExcelService, FIELDS } from './excel.service';
import { ExcelExportService } from './excel-export.service';
import { CurrentUser, RequirePermission } from '../../auth/permissions';
import { JsonBody, WorkbookUpload } from '../../requests/request-body';
import { REQUEST_LIMITS, RequestLimits, tooLargeMessage } from '../../requests/request-limits';
import { WorkbookJob } from '../../workbooks/workbook-jobs';
import {
  reportTooLargeMessage,
  WORKBOOK_LIMITS,
  WorkbookLimits,
} from '../../workbooks/workbook-limits';

/** PS Support sent by the browser (price books live there); ₱ per unit with up to 2 decimals. */
const priceSupportSchema = z
  .array(
    z
      .object({
        priceId: z.string().trim().max(20),
        productId: z.string().trim().min(1).max(100),
        support: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),
      })
      .strict(),
  )
  .max(100000);

const selectionSchema = z
  .object({
    sheet: z.string().min(1).max(200),
    headerRow: z.number().int().min(1).max(50),
    mapping: z
      .record(z.string(), z.string().max(200))
      .refine((v) => Object.keys(v).length <= Object.keys(FIELDS).length),
    costBasis: z.enum(['auto', 'unit', 'line']).optional(),
    paymentScope: z.enum(['invoice', 'line']).optional(),
  })
  .strict();

/** How many rows of each kind a bank configuration has (for the activity log). */
const configCounts = (c: Configuration) => ({
  paymentMethods: c.paymentMethods.length,
  banks: c.banks.length,
  branches: c.branches.length,
  aliases: c.aliases.length,
  patterns: c.patterns.length,
});

/**
 * Every calculator action is logged with its file name, row count and totals, never the sales rows.
 * A refused action (HTTP 4xx) is logged as refused; a successful one is logged before its
 * response is sent, so nothing reaches the browser unlogged.
 */
@Controller('api')
@RequirePermission('calculator')
export class ExcelController {
  private readonly secret = randomBytes(32);
  constructor(
    private readonly excel: ExcelService,
    private readonly calculator: CalculationService,
    private readonly exporter: ExcelExportService,
    private readonly config: ConfigService,
    private readonly activity: ActivityLogService,
    @Inject(REQUEST_LIMITS) private readonly limits: RequestLimits,
    @Inject(WORKBOOK_LIMITS) private readonly workbookLimits: WorkbookLimits,
  ) {}
  @Get('config/defaults') defaults() {
    return this.config.defaults();
  }
  @Post('excel/preview')
  @WorkbookJob()
  @WorkbookUpload('file')
  async preview(
    @CurrentUser() actor: UserAccount,
    @UploadedFile() file: Express.Multer.File,
    @Query('headerRow') headerRow?: string,
  ) {
    const fileName = file?.originalname ?? '';
    const base = this.entry(actor, 'calculator.file-uploaded', fileName);
    const preview = await this.activity.refusable(base, async () =>
      this.excel.preview(file, headerRow ? Number(headerRow) : undefined),
    );
    const rows = preview.sheets.reduce((total, sheet) => total + sheet.recordCount, 0);
    await this.activity.record({
      ...base,
      summary: `${fileName} · ${count(rows)} rows`,
      details: {
        fileName,
        sheets: preview.sheets.length,
        rows,
        ...(headerRow ? { headerRow: Number(headerRow) } : {}),
      },
    });
    return preview;
  }
  @Post('config/import')
  @WorkbookJob()
  @WorkbookUpload('file', 'settings')
  async import(@CurrentUser() actor: UserAccount, @UploadedFile() file: Express.Multer.File) {
    const fileName = file?.originalname ?? '';
    const base = this.entry(actor, 'calculator.config-imported', fileName);
    const imported = await this.activity.refusable(base, async () => this.exporter.import(file));
    await this.activity.record({ ...base, details: { fileName, ...configCounts(imported) } });
    return imported;
  }
  @Post('config/export')
  @WorkbookJob()
  @JsonBody('settingsExport')
  async configExport(
    @CurrentUser() actor: UserAccount,
    @Body() body: unknown,
    @Res() response: Response,
  ) {
    const fileName = 'Bank_Rate_Configuration.xlsx';
    const base = this.entry(actor, 'calculator.config-exported', fileName);
    const { buffer, configuration } = await this.activity.refusable(base, async () => {
      const configuration = this.config.validate(body);
      return { buffer: await this.exporter.configuration(configuration), configuration };
    });
    await this.activity.record({ ...base, details: { fileName, ...configCounts(configuration) } });
    this.download(response, buffer, fileName);
  }
  @Post('excel/calculate')
  @WorkbookJob()
  @WorkbookUpload('sales')
  async calculate(
    @CurrentUser() actor: UserAccount,
    @UploadedFile() file: Express.Multer.File,
    @Body('options') options: string,
  ) {
    const fileName = file?.originalname ?? '';
    const base = this.entry(actor, 'calculator.calculated', fileName);
    const { response, rows, sheet } = await this.activity.refusable(base, async () => {
      let input: { sales: Selection; configuration?: unknown; priceSupport?: PriceSupport[] };
      try {
        input = z
          .object({
            sales: selectionSchema,
            configuration: z.unknown().optional(),
            priceSupport: priceSupportSchema.optional(),
          })
          .strict()
          .parse(JSON.parse(options));
      } catch {
        throw new BadRequestException(
          'Provide valid worksheet selections, column mappings, and configuration.',
        );
      }
      const c = this.config.validate(input.configuration);
      const sales = this.excel.parse(file, input.sales);
      const result = this.calculator.calculate(sales, c, input.priceSupport ?? []);
      // Building the Excel report takes the most memory, so what could not be built is refused here:
      // by its cells before the result is written out as JSON, which takes memory too, then by that.
      const refuseOverMemory = (resultBytes: number) => {
        const { memory } = this.workbookLimits;
        const needed = this.exporter.reportMemory(result, resultBytes);
        if (needed > memory)
          throw new PayloadTooLargeException(reportTooLargeMessage(sales.length, needed, memory));
      };
      refuseOverMemory(0);
      const response = { result, exportToken: this.sign(result) };
      // The browser posts exactly this back to download the report, so it must fit that limit.
      const size = Buffer.byteLength(JSON.stringify(response));
      if (size > this.limits.reportDownload)
        throw new BadRequestException(tooLargeMessage('reportDownload', this.limits));
      refuseOverMemory(size);
      return {
        response,
        rows: sales.length,
        sheet: input.sales.sheet,
      };
    });
    const totals = response.result.summary;
    await this.activity.record({
      ...base,
      summary: `${fileName} · ${count(rows)} rows · gross margin ${peso(totals.grossMargin)}`,
      details: {
        fileName,
        sheet,
        rows,
        sales: peso(totals.sales),
        charges: peso(totals.charges),
        subsidies: peso(totals.subsidies),
        grossMargin: peso(totals.grossMargin),
        processedItems: totals.processedItems,
        reviewCount: totals.reviewCount,
      },
    });
    return response;
  }
  @Post('excel/export')
  @WorkbookJob()
  @JsonBody('reportDownload')
  async export(
    @CurrentUser() actor: UserAccount,
    @Body() body: { result?: Calculation; exportToken?: string },
    @Res() response: Response,
  ) {
    const base = this.entry(actor, 'calculator.report-downloaded', '');
    const { buffer, fileName, result } = await this.activity.refusable(base, async () => {
      if (
        !body?.result ||
        typeof body.exportToken !== 'string' ||
        !/^[a-f0-9]{64}$/.test(body.exportToken)
      )
        throw new BadRequestException('Calculate successfully before downloading a report.');
      const expected = Buffer.from(this.sign(body.result), 'hex'),
        received = Buffer.from(body.exportToken, 'hex');
      if (!timingSafeEqual(expected, received))
        throw new BadRequestException(
          'Calculation has changed or the server restarted. Calculate again before downloading.',
        );
      return {
        buffer: await this.exporter.report(body.result),
        fileName: `Sales_Bank_Rate_Deductions_${manilaFileStamp()}.xlsx`,
        result: body.result,
      };
    });
    const salesFiles = [...new Set(result.items.map((item) => item.source?.file).filter(Boolean))];
    await this.activity.record({
      ...base,
      targets: [fileName, ...salesFiles],
      summary: `${fileName} · ${count(result.items.length)} rows`,
      details: {
        fileName,
        salesFile: salesFiles.join(', '),
        rows: result.items.length,
        sales: peso(result.summary.sales),
        grossMargin: peso(result.summary.grossMargin),
      },
    });
    this.download(response, buffer, fileName);
  }
  /** The log entry of a calculator action on one file, before its outcome is known. */
  private entry(actor: UserAccount, action: ActivityAction, fileName: string): ActivityDraft {
    return {
      actor: actorOf(actor),
      action,
      targets: fileName ? [fileName] : [],
      summary: fileName || ACTIVITY_ACTIONS[action].label,
    };
  }
  private sign(result: Calculation) {
    return createHmac('sha256', this.secret).update(JSON.stringify(result)).digest('hex');
  }
  private download(response: Response, buffer: Buffer, name: string) {
    response.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    response.setHeader('Cache-Control', 'no-store');
    response.send(buffer);
  }
}

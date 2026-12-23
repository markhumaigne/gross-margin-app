import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ActivityCleanupService } from './activity/activity-cleanup.service';
import { ActivityController } from './activity/activity.controller';
import { ActivityLogService } from './activity/activity-log.service';
import { AccountsController } from './accounts/accounts.controller';
import { AccountsRepository } from './accounts/accounts.repository';
import { AccountsService } from './accounts/accounts.service';
import { OwnPasswordService } from './accounts/own-password.service';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { SignInLimiter } from './auth/sign-in-limiter';
import { TokenService } from './auth/token.service';
import { PricingController } from './price-books/pricing.controller';
import { PricingRepository } from './price-books/pricing.repository';
import { PricingService } from './price-books/pricing.service';
import { PrismaService } from './database/prisma.service';
import { ExcelController } from './calculator/excel/excel.controller';
import { ExcelService } from './calculator/excel/excel.service';
import { ExcelExportService } from './calculator/excel/excel-export.service';
import { CalculationService } from './calculator/calculation/calculation.service';
import { ConfigService } from './calculator/config/config.service';
import { HealthController } from './health.controller';
import { RequestBodyInterceptor } from './requests/request-body';
import { REQUEST_LIMITS, RequestLimits } from './requests/request-limits';
import { WorkbookJobInterceptor, WorkbookJobs } from './workbooks/workbook-jobs';
import { WORKBOOK_LIMITS, WorkbookLimits } from './workbooks/workbook-limits';
@Module({
  controllers: [
    ExcelController,
    AuthController,
    AccountsController,
    PricingController,
    ActivityController,
    HealthController,
  ],
  providers: [
    ExcelService,
    ExcelExportService,
    CalculationService,
    ConfigService,
    PrismaService,
    TokenService,
    AccountsRepository,
    AccountsService,
    OwnPasswordService,
    PricingRepository,
    PricingService,
    AuthService,
    SignInLimiter,
    ActivityLogService,
    ActivityCleanupService,
    WorkbookJobs,
    { provide: APP_GUARD, useClass: AuthGuard },
    // Interceptors run after the guard, in this order: a workbook job waits for its turn, and only
    // then is a request's body parsed. So refused requests are never in memory, and waiting ones
    // only up to `waitingBytes` together.
    { provide: APP_INTERCEPTOR, useClass: WorkbookJobInterceptor },
    { provide: APP_INTERCEPTOR, useClass: RequestBodyInterceptor },
  ],
})
export class AppModule {
  /** The module with its request size and workbook limits (see createApplication). */
  static withLimits(limits: RequestLimits, workbookLimits: WorkbookLimits): DynamicModule {
    return {
      module: AppModule,
      providers: [
        { provide: REQUEST_LIMITS, useValue: limits },
        { provide: WORKBOOK_LIMITS, useValue: workbookLimits },
      ],
    };
  }
}

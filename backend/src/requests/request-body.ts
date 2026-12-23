import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  HttpException,
  Inject,
  Injectable,
  NestInterceptor,
  PayloadTooLargeException,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { json, Request, RequestHandler, Response } from 'express';
import multer, { memoryStorage, MulterError } from 'multer';
import type { WorkbookPurpose } from '../workbooks/workbook-limits';
import { LimitKind, REQUEST_LIMITS, RequestLimits, tooLargeMessage } from './request-limits';

const BODY_KEY = 'request:body';

/** The larger JSON allowances a route can ask for; every other route gets `json`. */
type JsonKind = Extract<LimitKind, 'priceBook' | 'settingsExport' | 'reportDownload'>;

type BodyRule = { json: JsonKind } | { workbook: string; purpose: WorkbookPurpose };

/** This route's JSON body may be as large as its kind's limit instead of the small default. */
export const JsonBody = (kind: JsonKind) => SetMetadata(BODY_KEY, { json: kind } as BodyRule);

/**
 * This route takes one .xlsx or .xls workbook in the multipart field `field` (`@UploadedFile()`),
 * plus text fields such as Calculate's options (`@Body()`). `purpose` picks the advice given when
 * the file is too large.
 */
export const WorkbookUpload = (field: string, purpose: WorkbookPurpose = 'sales') =>
  SetMetadata(BODY_KEY, { workbook: field, purpose } as BodyRule);

/**
 * The only place request bodies are read, apart from the public sign-in's (10 KB, create-app.ts).
 * Interceptors run after the sign-in guard, so a request without a valid session or the route's
 * permission is refused before any of its body is read.
 * Each route reads up to the limit of its kind of operation; over it, the answer is 413 with a
 * message that says what to do.
 */
@Injectable()
export class RequestBodyInterceptor implements NestInterceptor {
  private readonly json: Record<'json' | JsonKind, RequestHandler>;
  private readonly workbooks: multer.Multer;

  constructor(
    private readonly reflector: Reflector,
    @Inject(REQUEST_LIMITS) private readonly limits: RequestLimits,
  ) {
    const parser = (kind: 'json' | JsonKind) => json({ limit: limits[kind] });
    this.json = {
      json: parser('json'),
      priceBook: parser('priceBook'),
      settingsExport: parser('settingsExport'),
      reportDownload: parser('reportDownload'),
    };
    this.workbooks = multer({
      storage: memoryStorage(),
      limits: {
        fileSize: limits.workbook,
        // busboy refuses a field that reaches fieldSize; multer allows for that on fileSize only.
        fieldSize: limits.calculateOptions + 1,
        files: 1,
        fields: 8,
      },
      fileFilter: (_request, file, accept) => {
        if (/\.xlsx?$/i.test(file.originalname)) accept(null, true);
        else accept(new BadRequestException('Upload an .xlsx or .xls file.'));
      },
    });
  }

  async intercept(context: ExecutionContext, next: CallHandler) {
    if (context.getType() !== 'http') return next.handle();
    const rule = this.reflector.getAllAndOverride<BodyRule | undefined>(BODY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    if (rule && 'workbook' in rule) {
      await read(this.workbooks.single(rule.workbook), request, response, (error) =>
        this.uploadRefusal(error, rule.purpose),
      );
    } else {
      const kind = rule?.json ?? 'json';
      await read(this.json[kind], request, response, (error) => this.jsonRefusal(error, kind));
    }
    return next.handle();
  }

  private tooLarge(kind: LimitKind, purpose?: WorkbookPurpose) {
    return new PayloadTooLargeException(tooLargeMessage(kind, this.limits, purpose));
  }

  private jsonRefusal(error: unknown, kind: 'json' | JsonKind): unknown {
    const { type, status, message } = (error ?? {}) as {
      type?: string;
      status?: number;
      message?: string;
    };
    if (type === 'entity.too.large') return this.tooLarge(kind);
    if (type === 'entity.parse.failed')
      return new BadRequestException('The request is not valid JSON.');
    // Other refusals of the body itself (an unsupported charset, an aborted upload) keep theirs.
    if (status && status >= 400 && status < 500) return new HttpException(message ?? '', status);
    return error;
  }

  private uploadRefusal(error: unknown, purpose: WorkbookPurpose): unknown {
    if (error instanceof HttpException) return error;
    if (error instanceof MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') return this.tooLarge('workbook', purpose);
      if (error.code === 'LIMIT_FIELD_VALUE') return this.tooLarge('calculateOptions');
      return new BadRequestException(error.message);
    }
    // busboy found the multipart body malformed or cut short.
    return new BadRequestException('The upload could not be read. Choose the file and try again.');
  }
}

/** Runs an Express body reader and settles when it is done; a failure becomes `refusal(error)`. */
function read(
  reader: RequestHandler,
  request: Request,
  response: Response,
  refusal: (error: unknown) => unknown,
): Promise<void> {
  return new Promise((resolve, reject) =>
    reader(request, response, (error?: unknown) => (error ? reject(refusal(error)) : resolve())),
  );
}

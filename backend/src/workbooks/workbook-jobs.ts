import {
  CallHandler,
  ExecutionContext,
  Inject,
  Injectable,
  NestInterceptor,
  ServiceUnavailableException,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { finalize } from 'rxjs';
import { WORKBOOK_LIMITS, WorkbookLimits } from './workbook-limits';

const JOB_KEY = 'workbook:job';

/** This route reads or builds a workbook, so it waits for its turn (WorkbookJobInterceptor). */
export const WorkbookJob = () => SetMetadata(JOB_KEY, true);

export const SERVER_BUSY =
  'The server is working on other workbooks right now. Wait a minute and try again.';

/** The places for workbook jobs: `limits.jobs` run at once and the rest wait in line. */
@Injectable()
export class WorkbookJobs {
  private running = 0;
  private readonly line: (() => void)[] = [];

  constructor(@Inject(WORKBOOK_LIMITS) private readonly limits: WorkbookLimits) {}

  /**
   * Resolves when it is this job's turn, with the function that gives the place to the next one.
   * Rejects (503) when the line is full, the wait is too long, or `client` leaves first.
   */
  async enter(client: AbortSignal): Promise<() => void> {
    if (client.aborted) throw new ServiceUnavailableException('The request was cancelled.');
    if (this.running < this.limits.jobs) {
      this.running++;
      return this.place();
    }
    if (this.line.length >= this.limits.waitingJobs)
      throw new ServiceUnavailableException(SERVER_BUSY);
    return new Promise((resolve, reject) => {
      const stopWaiting = () => {
        clearTimeout(timer);
        client.removeEventListener('abort', cancelled);
      };
      const turn = () => {
        stopWaiting();
        resolve(this.place());
      };
      const giveUp = (message: string) => {
        stopWaiting();
        this.line.splice(this.line.indexOf(turn), 1);
        reject(new ServiceUnavailableException(message));
      };
      const cancelled = () => giveUp('The request was cancelled.');
      const timer = setTimeout(() => giveUp(SERVER_BUSY), this.limits.waitMs);
      client.addEventListener('abort', cancelled);
      this.line.push(turn);
    });
  }

  private place(): () => void {
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const next = this.line.shift();
      if (next) next();
      else this.running--;
    };
  }
}

/** A client that stops reading its download gives the place back after this long. */
const SEND_MS = 30_000;

/**
 * Runs `@WorkbookJob()` routes in turn. Registered before RequestBodyInterceptor, so the uploads
 * and results of waiting jobs are not in memory yet: they are read once their turn comes. The
 * place is kept until the work has ended, well or not, and its response is sent or the client is
 * gone; a client that leaves does not free it while the work is still going on.
 */
@Injectable()
export class WorkbookJobInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly jobs: WorkbookJobs,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    if (!this.reflector.get<boolean | undefined>(JOB_KEY, context.getHandler()))
      return next.handle();
    const http = context.switchToHttp();
    const response = http.getResponse<Response>();
    const client = new AbortController();
    response.once('close', () => client.abort());
    if (response.destroyed) client.abort(); // left during the sign-in check, before this listened
    const leave = await this.jobs.enter(client.signal).catch(async (refusal) => {
      await discardBody(http.getRequest<Request>());
      throw refusal;
    });
    return next.handle().pipe(
      finalize(() => {
        if (client.signal.aborted) return leave();
        const stalled = setTimeout(leave, SEND_MS);
        client.signal.addEventListener('abort', () => {
          clearTimeout(stalled);
          leave();
        });
      }),
    );
  }
}

/**
 * Reads a refused request to its end without keeping it. Answering while the proxy is still sending
 * an upload could cut the connection, and the person would see its error instead of ours.
 */
function discardBody(request: Request): Promise<void> {
  return new Promise((resolve) => {
    if (request.readableEnded || request.destroyed) return resolve();
    request.once('end', resolve).once('close', resolve).resume();
  });
}

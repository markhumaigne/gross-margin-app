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
import { finalize, throwError, timeout } from 'rxjs';
import { WORKBOOK_LIMITS, WorkbookLimits } from './workbook-limits';

const JOB_KEY = 'workbook:job';

/** This route reads or builds a workbook, so it waits for its turn (WorkbookJobInterceptor). */
export const WorkbookJob = () => SetMetadata(JOB_KEY, true);

export const SERVER_BUSY =
  'The server is working on other workbooks right now. Wait a minute and try again.';

export const JOB_TOO_LONG =
  'The server could not finish this in time. Wait a minute and try again.';

/** The places for workbook jobs: `limits.jobs` run at once and the rest wait in line. */
@Injectable()
export class WorkbookJobs {
  private running = 0;
  private readonly line: (() => void)[] = [];
  private bytesAhead = 0;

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

  /**
   * Reads what `request` sends while it waits, and returns the function that puts it back for the
   * route to read. Node reads about 64 KB by itself and then stops, and it notices that a client
   * has left only once it has read all that the client sent. A request that doesn't fit in what is
   * left of `limits.waitingBytes` stays unread; if its client leaves, that shows on its turn.
   */
  readAhead(request: Request): () => void {
    const size = Number(request.headers['content-length']);
    const room = this.limits.waitingBytes - this.bytesAhead;
    const fits = size > request.readableHighWaterMark && size <= room;
    if (!fits) return () => undefined;
    this.bytesAhead += size;
    const chunks: Buffer[] = [];
    // Once all has arrived the rest stays in the request: nothing can be put back after its end.
    const read = () => {
      let chunk: Buffer | null;
      while (!request.complete && (chunk = request.read())) chunks.push(chunk);
    };
    request.on('readable', read);
    return () => {
      request.off('readable', read);
      for (const chunk of chunks.reverse()) request.unshift(chunk);
      this.bytesAhead -= size;
    };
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
 * and results of waiting jobs are not parsed until their turn comes, and only `waitingBytes` of
 * them are in memory. The place is kept until the work has ended, well or not, and its response is
 * sent or the client is gone; a client that leaves does not free it while the work is still going
 * on. Work that never ends, such as a write to a database that stopped answering, is given up
 * after `jobMs`, so it can't keep everyone else out.
 */
@Injectable()
export class WorkbookJobInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly jobs: WorkbookJobs,
    @Inject(WORKBOOK_LIMITS) private readonly limits: WorkbookLimits,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    if (!this.reflector.get<boolean | undefined>(JOB_KEY, context.getHandler()))
      return next.handle();
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const client = new AbortController();
    response.once('close', () => client.abort());
    if (response.destroyed) client.abort(); // left during the sign-in check, before this listened
    const putBack = this.jobs.readAhead(request);
    const leave = await this.jobs
      .enter(client.signal)
      .finally(putBack)
      .catch(async (refusal) => {
        await discardBody(request);
        throw refusal;
      });
    return next.handle().pipe(
      timeout({
        first: this.limits.jobMs,
        with: () => throwError(() => new ServiceUnavailableException(JOB_TOO_LONG)),
      }),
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

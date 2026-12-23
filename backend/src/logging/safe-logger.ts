import { ConsoleLogger, LogLevel } from '@nestjs/common';

/** A code such as P2002, 23514 or ECONNREFUSED: never free text. */
const CODE = /^[A-Z0-9_]{2,40}$/i;
/** A line of a stack trace that says where: "at AuthService.signIn (.../auth.service.js:60:32)". */
const FRAME = /^\s+at .*(:\d+:\d+\)?|\((native|<anonymous>|index \d+)\))$/;
const MAX_CAUSES = 3;

interface ErrorCodes {
  code?: unknown;
  /** Prisma: the table, and what the database driver reported. */
  meta?: {
    modelName?: unknown;
    driverAdapterError?: { cause?: { kind?: unknown; originalCode?: unknown } };
  };
}

function framesOf(error: Error): string[] {
  const stack = error.stack ?? '';
  // The stack starts with the message, which can have lines of its own.
  const message = error.message ? stack.indexOf(error.message) : -1;
  const frames = message < 0 ? stack : stack.slice(message + error.message.length);
  return frames.split('\n').filter((line) => FRAME.test(line));
}

/**
 * An unexpected error as a log may keep it: its kind, its codes and where it happened, without its
 * message. Messages quote what was typed or uploaded: Prisma's repeats every value of a query it
 * refuses, a new account's password hash included, and a parser's repeats the text it can't read.
 */
export function describeError(error: unknown, causes = MAX_CAUSES): string {
  if (!(error instanceof Error))
    return `Something other than an error was thrown (${typeof error}).`;
  const { code, meta } = error as ErrorCodes;
  const driver = meta?.driverAdapterError?.cause;
  const codes = [code, meta?.modelName, driver?.kind, driver?.originalCode].filter(
    (value) => typeof value === 'string' && CODE.test(value),
  );
  const lines = [
    [error.name, ...codes, '(message left out: it can quote what was typed or uploaded)'].join(' '),
    ...framesOf(error),
  ];
  if (error.cause instanceof Error && causes > 0)
    lines.push('Caused by: ' + describeError(error.cause, causes - 1));
  return lines.join('\n');
}

/** The API's logger. Nest logs unexpected errors whole; this one passes them through describeError. */
export class SafeLogger extends ConsoleLogger {
  protected override printMessages(
    messages: unknown[],
    context?: string,
    logLevel?: LogLevel,
    writeStreamType?: 'stdout' | 'stderr',
    errorStack?: unknown,
  ): void {
    const safe = messages.map((message) =>
      message instanceof Error ? describeError(message) : message,
    );
    super.printMessages(safe, context, logLevel, writeStreamType, errorStack);
  }
}

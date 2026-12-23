import { Logger, ServiceUnavailableException } from '@nestjs/common';

/** The longest to wait for one answer from the database; ordinary ones take milliseconds. */
export const DATABASE_ANSWER_MS = 60_000;

/** For a read of up to 100,000 entries; deploy/nginx.conf gives up on the request after as long. */
export const LARGE_READ_MS = 300_000;

export const NO_DATABASE_ANSWER =
  'The database did not answer in time. Wait a minute and try again.';

/**
 * The database's `answer`, or a 503 when it takes too long. A connection that drops silently never
 * answers, and the workbook job waiting for it would keep everyone else's out.
 * The query itself is not cancelled: an entry may still be saved after its request was refused.
 */
export async function answered<T>(answer: Promise<T>, ms = DATABASE_ANSWER_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      new Logger('Database').error(`No answer within ${ms / 1000} seconds.`);
      reject(new ServiceUnavailableException(NO_DATABASE_ANSWER));
    }, ms);
  });
  try {
    return await Promise.race([answer, tooLate]);
  } finally {
    clearTimeout(timer);
  }
}

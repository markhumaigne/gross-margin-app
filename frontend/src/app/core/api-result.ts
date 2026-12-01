import { HttpErrorResponse } from '@angular/common/http';
import { fail, ok, Result } from '../../../../shared/domain/result';

/** Settles an API request into a Result whose error is the readable message. */
export async function apiResult<T>(request: Promise<T>): Promise<Result<T>> {
  try {
    return ok(await request);
  } catch (error) {
    return fail(await readableError(error));
  }
}

/** The message to show for a failed API request. */
export async function readableError(error: unknown): Promise<string> {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 0)
      return 'Cannot reach the local API. Start the NestJS backend on port 3000 and try again.';
    let value = error.error;
    if (value instanceof Blob) {
      try {
        value = JSON.parse(await value.text());
      } catch {
        return 'The Excel download failed. Please calculate again.';
      }
    }
    return Array.isArray(value?.message)
      ? value.message.join('; ')
      : value?.message || error.message;
  }
  return error instanceof Error ? error.message : 'An unexpected error occurred. Please try again.';
}

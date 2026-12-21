/**
 * Shown for a 413 that carries no message of its own: one refused by something in front of the
 * API, such as the proxy. The API's own 413s name the operation and are shown instead.
 */
export const REQUEST_TOO_LARGE =
  'This is more than the server accepts in one request. Split it into smaller parts, such as a Sales Report for a shorter date range, and try again.';

/**
 * The message for a failed API request, from its status and parsed body: the API's message when
 * it sent one, otherwise `fallback`. Framework-free, so it loads in the Node checks.
 */
export function apiErrorMessage(status: number, body: unknown, fallback: string): string {
  const message = (body as { message?: unknown } | null | undefined)?.message;
  if (Array.isArray(message)) return message.join('; ');
  if (typeof message === 'string' && message) return message;
  return status === 413 ? REQUEST_TOO_LARGE : fallback;
}

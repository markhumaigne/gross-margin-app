import { isIP } from 'node:net';
import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/**
 * The visitor's IP address, or null when there is none to record. Express takes it from the
 * connection, or, behind TRUSTED_PROXIES proxies, from the end of X-Forwarded-For, which the
 * nearest proxy writes. What the browser put in that header comes before it and is never used.
 */
export function visitorAddress(request: { ip?: string }): string | null {
  // An IPv4 visitor on an IPv6 socket is "::ffff:127.0.0.1".
  const address = (request.ip ?? '').replace(/^::ffff:(?=\d+\.)/i, '');
  return isIP(address) ? address : null;
}

/** The address `visitorAddress` finds for this request. */
export const VisitorAddress = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | null =>
    visitorAddress(context.switchToHttp().getRequest<{ ip?: string }>()),
);

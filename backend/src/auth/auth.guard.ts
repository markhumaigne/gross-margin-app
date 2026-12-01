import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasPermission, Permission } from '../../../shared/accounts/roles';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import { AccountsRepository } from '../accounts/accounts.repository';
import { ActivityLogService, actorOf } from '../activity/activity-log.service';
import { DENIED_MESSAGES, PERMISSIONS_KEY, PUBLIC_KEY, SIGN_IN_AGAIN } from './permissions';
import { TokenService } from './token.service';

interface AuthedRequest {
  method?: string;
  originalUrl?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  user?: UserAccount;
}

/** "PATCH /api/price-books/PS000015/active", without the query string. */
const routeOf = (request: AuthedRequest): string =>
  `${request.method ?? ''} ${(request.originalUrl ?? request.url ?? '').split('?')[0]}`.trim();

/** Every route needs a signed-in, active user unless it is @Public(). The user is re-read each time. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly accounts: AccountsRepository,
    private readonly activity: ActivityLogService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const header = request.headers['authorization'];
    const token = typeof header === 'string' ? /^Bearer (\S+)$/.exec(header)?.[1] : undefined;
    const session = token ? this.tokens.verify(token) : null;
    const found = session ? await this.accounts.findForSession(session.userId) : null;
    const user = found?.account ?? null;
    // A missing or forged token names no one, so only refusals of a known account are logged.
    if (user && !user.active) await this.refused(user, request, SIGN_IN_AGAIN, 'inactive account');
    if (!user || !user.active) throw new UnauthorizedException(SIGN_IN_AGAIN);
    // A password reset ends every session that started before it.
    if (found?.passwordChangedAt && session!.issuedAt < found.passwordChangedAt.getTime()) {
      await this.refused(user, request, SIGN_IN_AGAIN, 'password reset');
      throw new UnauthorizedException(SIGN_IN_AGAIN);
    }
    request.user = user;

    const required = this.reflector.getAllAndOverride<Permission[] | undefined>(
      PERMISSIONS_KEY,
      targets,
    );
    if (required?.length && !required.some((p) => hasPermission(user.role, p))) {
      const message = DENIED_MESSAGES[required[0]];
      await this.refused(user, request, message, required.join(', '));
      throw new ForbiddenException(message);
    }
    return true;
  }

  private refused(
    user: UserAccount,
    request: AuthedRequest,
    reason: string,
    needed: string,
  ): Promise<void> {
    const route = routeOf(request);
    // A Price ID in the address is the record the refused action was aimed at.
    const priceIds = (route.match(/\b(?:PL|PS|PI)\d{6}\b/gi) ?? []).map((id) => id.toUpperCase());
    return this.activity.record({
      actor: actorOf(user),
      action: 'auth.access-denied',
      targets: [route, ...new Set(priceIds)],
      summary: route,
      result: 'refused',
      reason,
      details: { route, needed },
    });
  }
}

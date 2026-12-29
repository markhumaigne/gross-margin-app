import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasPermission, isProductStaff, Permission } from '../../../shared/accounts/roles';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import { hiddenReason } from '../../../shared/price-books/price-access';
import { AccountsRepository } from '../accounts/accounts.repository';
import { ActivityLogService, actorOf } from '../activity/activity-log.service';
import {
  attemptEntry,
  HiddenPriceBookException,
  PRICE_BOOK_ATTEMPT,
  PRICE_BOOK_REQUEST,
} from '../price-books/price-book-attempts';
import { PricingRepository } from '../price-books/pricing.repository';
import { visitorAddress } from '../requests/visitor-address';
import { DENIED_MESSAGES, PERMISSIONS_KEY, PUBLIC_KEY, SIGN_IN_AGAIN } from './permissions';
import { TokenService } from './token.service';

interface AuthedRequest {
  method?: string;
  originalUrl?: string;
  url?: string;
  ip?: string;
  params?: Record<string, string | undefined>;
  headers: Record<string, string | string[] | undefined>;
  user?: UserAccount;
}

/** "PATCH /api/price-books/PS000015/active", without the query string. */
const routeOf = (request: AuthedRequest): string =>
  `${request.method ?? ''} ${(request.originalUrl ?? request.url ?? '').split('?')[0]}`.trim();

/** A refusal as it is logged, apart from who was refused. */
interface Refusal {
  route: string;
  /** Only for price book requests; null for every other. */
  ipAddress: string | null;
}

/**
 * Every route needs a signed-in, active user unless it is @Public(). The user is re-read each time.
 * A route aimed at one price book also needs that book to be in the person's access: outside it,
 * the answer is the same "not found" as for a Price ID that doesn't exist, and it is logged.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly accounts: AccountsRepository,
    private readonly activity: ActivityLogService,
    private readonly priceBooks: PricingRepository,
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
    const refusal: Refusal = {
      route: routeOf(request),
      ipAddress: this.reflector.getAllAndOverride<boolean>(PRICE_BOOK_REQUEST, targets)
        ? visitorAddress(request)
        : null,
    };
    // A missing or forged token names no one, so only refusals of a known account are logged.
    if (user && !user.active) await this.refused(user, refusal, SIGN_IN_AGAIN, 'inactive account');
    if (!user || !user.active) throw new UnauthorizedException(SIGN_IN_AGAIN);
    // A password reset ends every session that started before it.
    if (found?.passwordChangedAt && session!.issuedAt < found.passwordChangedAt.getTime()) {
      await this.refused(user, refusal, SIGN_IN_AGAIN, 'password reset');
      throw new UnauthorizedException(SIGN_IN_AGAIN);
    }
    request.user = user;

    const required = this.reflector.getAllAndOverride<Permission[] | undefined>(
      PERMISSIONS_KEY,
      targets,
    );
    const denied = !!required?.length && !required.some((p) => hasPermission(user.role, p));
    const tried = this.reflector.get<string | undefined>(PRICE_BOOK_ATTEMPT, context.getHandler());
    const priceId = request.params?.['id'] ?? '';
    const hidden = tried ? await this.hiddenReason(user, priceId) : null;
    // One entry per request: an attempt outside their access, whether or not the permission for
    // it is missing too, or else the missing permission.
    if (tried && hidden) {
      const { route, ipAddress } = refusal;
      const details = { route, ...(denied ? { needed: required.join(', ') } : {}) };
      const actor = actorOf(user);
      await this.activity.record(
        attemptEntry({ actor, tried, priceId, hiddenReason: hidden, details, ipAddress }),
      );
    } else if (denied) {
      await this.refused(user, refusal, DENIED_MESSAGES[required[0]], required.join(', '));
    }
    if (denied) throw new ForbiddenException(DENIED_MESSAGES[required[0]]);
    if (hidden) throw new HiddenPriceBookException(hidden);
    return true;
  }

  /** Only Product Managers and Product Assistants have price books outside their access. */
  private async hiddenReason(user: UserAccount, priceId: string): Promise<string | null> {
    if (!isProductStaff(user.role)) return null;
    return hiddenReason(user, priceId, await this.priceBooks.findArchive(priceId));
  }

  private refused(
    user: UserAccount,
    { route, ipAddress }: Refusal,
    reason: string,
    needed: string,
  ): Promise<void> {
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
      ipAddress,
    });
  }
}

import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { LoginResponse } from '../../../shared/accounts/api';
import {
  checkUsername,
  SIGN_IN_MESSAGES,
  signInLimitedMessage,
} from '../../../shared/accounts/user-accounts';
import { AccountsRepository } from '../accounts/accounts.repository';
import { ActivityActor, ActivityLogService, actorOf } from '../activity/activity-log.service';
import { SignInLimiter } from './sign-in-limiter';
import { TokenService } from './token.service';

/** Compared against when the username is unknown, so that case costs the same as a wrong password. */
const DUMMY_HASH = '$2b$12$bF5rlo/.iwlBygSZ29TB6uLSDV/x78wYVAL4ygzB8VjiSXmV8CR.i';

/** What the log keeps instead of a tried username that no account could have. */
export const NOT_A_USERNAME = '(not a username)';

/** 429 during a sign-in cooldown; `retryAfter` (seconds) becomes the Retry-After header. */
export class SignInLimitedException extends HttpException {
  constructor(readonly retryAfter: number) {
    super(signInLimitedMessage(retryAfter), HttpStatus.TOO_MANY_REQUESTS);
  }
}

@Injectable()
export class AuthService {
  constructor(
    private readonly accounts: AccountsRepository,
    private readonly tokens: TokenService,
    private readonly activity: ActivityLogService,
    private readonly limiter: SignInLimiter,
  ) {}

  async signIn(username: string, password: string): Promise<LoginResponse> {
    if (
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      !username.trim() ||
      !password
    ) {
      if (typeof username === 'string' && username.trim())
        await this.failed(this.unknown(username), SIGN_IN_MESSAGES.missing);
      throw new BadRequestException(SIGN_IN_MESSAGES.missing);
    }
    // During a cooldown the password is not checked; the account is looked up only to log the
    // attempt against it. Known and unknown usernames get the same answer.
    const waiting = this.limiter.retryAfter(username);
    if (waiting > 0) {
      const found = await this.accounts.findForSignIn(username);
      const refusal = new SignInLimitedException(waiting);
      await this.failed(found ? actorOf(found.account) : this.unknown(username), refusal.message);
      throw refusal;
    }
    // Counted before the password is checked, so attempts sent at once cannot slip past the limit;
    // a right password clears the count below. When the password could not be checked (the
    // database did not answer), the attempt is taken back.
    const retract = this.limiter.failed(username);
    const { found, matches } = await this.check(username, password).catch((error: unknown) => {
      retract();
      throw error;
    });
    if (!found || !matches) {
      const wait = this.limiter.retryAfter(username);
      const refusal =
        wait > 0
          ? new SignInLimitedException(wait)
          : new UnauthorizedException(SIGN_IN_MESSAGES.invalid);
      // A known username is logged against that account, so its owner sees the attempt.
      await this.failed(found ? actorOf(found.account) : this.unknown(username), refusal.message);
      throw refusal;
    }
    this.limiter.succeeded(username);
    const account = found.account;
    if (account.resignedAt) {
      await this.failed(actorOf(account), SIGN_IN_MESSAGES.resigned);
      throw new ForbiddenException(SIGN_IN_MESSAGES.resigned);
    }
    if (!account.active) {
      await this.failed(actorOf(account), SIGN_IN_MESSAGES.inactive);
      throw new ForbiddenException(SIGN_IN_MESSAGES.inactive);
    }
    // No token is handed out unless the sign-in is logged.
    await this.activity.record({
      actor: actorOf(account),
      action: 'auth.signed-in',
      targets: [account.username],
      summary: `Signed in as ${account.username}`,
    });
    return { token: this.tokens.sign(account.id), user: account };
  }

  /** The account the username names, if any, and whether the password is its own. */
  private async check(username: string, password: string) {
    const found = await this.accounts.findForSignIn(username);
    const matches = await bcrypt.compare(password, found?.passwordHash ?? DUMMY_HASH);
    return { found, matches };
  }

  /**
   * The username that was tried, for an attempt that matches no account. Text that can't be a
   * username is left out: it is often a password typed into the wrong field.
   */
  private unknown(username: string): ActivityActor {
    const tried = checkUsername(username) === null ? username.trim() : NOT_A_USERNAME;
    return { id: null, username: tried, name: '', role: null };
  }

  private failed(actor: ActivityActor, reason: string): Promise<void> {
    return this.activity.record({
      actor,
      action: 'auth.sign-in-failed',
      targets: [actor.username],
      summary: `Sign-in attempt as ${actor.username}`,
      result: 'refused',
      reason,
    });
  }
}

import { BadRequestException, ForbiddenException, HttpException, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { ChangeOwnPasswordResponse } from '../../../shared/accounts/api';
import {
  canChangeOwnPassword,
  checkPassword,
  OWN_PASSWORD_ADMINS_ONLY,
  UserAccount,
} from '../../../shared/accounts/user-accounts';
import { ActivityLogService, actorOf } from '../activity/activity-log.service';
import { SignInLimitedException } from '../auth/auth.service';
import { SignInLimiter } from '../auth/sign-in-limiter';
import { TokenService } from '../auth/token.service';
import { BCRYPT_COST } from '../database/seed';
import { AccountsRepository } from './accounts.repository';
import { AccountsService } from './accounts.service';

export const CURRENT_PASSWORD_WRONG = 'The current password is not correct.';

/**
 * An Admin changing their own password on Accounts. The current password is checked first, and a
 * wrong one counts as a failed sign-in for the username, so a session left open can't be used to
 * guess it without limit. It also counts against the account itself, so changing the username (which
 * needs no password) does not start a fresh count. The tab that made the change gets a token issued after it; every other
 * session of the account is signed out.
 */
@Injectable()
export class OwnPasswordService {
  /** Wrong current passwords per account id; its own counts, so sign-in input can't reach them. */
  private readonly byAccount = new SignInLimiter();

  constructor(
    private readonly accounts: AccountsService,
    private readonly repository: AccountsRepository,
    private readonly activity: ActivityLogService,
    private readonly limiter: SignInLimiter,
    private readonly tokens: TokenService,
  ) {}

  async change(
    actor: UserAccount,
    currentPassword: string,
    newPassword: string,
  ): Promise<ChangeOwnPasswordResponse> {
    try {
      await this.check(actor, currentPassword, newPassword);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() < 500)
        await this.activity.record({
          actor: actorOf(actor),
          action: 'account.password-changed',
          targets: [actor.username],
          summary: 'Own password',
          result: 'refused',
          reason: error.message,
        });
      throw error;
    }
    // Hashed before the transaction opens, as for a reset.
    const hash = await bcrypt.hash(newPassword, BCRYPT_COST);
    const accounts = await this.accounts.changeOwnPassword(actor, hash);
    // Signed only now, so the token is newer than the change and this tab stays signed in.
    return { token: this.tokens.sign(actor.id), accounts };
  }

  private async check(actor: UserAccount, currentPassword: string, newPassword: string) {
    if (!canChangeOwnPassword(actor)) throw new ForbiddenException(OWN_PASSWORD_ADMINS_ONLY);
    const waiting = this.waiting(actor);
    if (waiting > 0) throw new SignInLimitedException(waiting);
    const problem = checkPassword(newPassword);
    if (problem) throw new BadRequestException(problem);
    // Counted before the check, as sign-in does; taken back if the password could not be checked.
    const retractUsername = this.limiter.failed(actor.username);
    const retractAccount = this.byAccount.failed(actor.id);
    let matches: boolean;
    try {
      const found = await this.repository.findForSignIn(actor.username);
      matches =
        found?.account.id === actor.id &&
        (await bcrypt.compare(currentPassword, found.passwordHash));
    } catch (error) {
      retractUsername();
      retractAccount();
      throw error;
    }
    if (!matches) {
      const wait = this.waiting(actor);
      throw wait > 0
        ? new SignInLimitedException(wait)
        : new BadRequestException(CURRENT_PASSWORD_WRONG);
    }
    this.limiter.succeeded(actor.username);
    this.byAccount.succeeded(actor.id);
  }

  /** Seconds until this account may try again: the longer of its username's and its own pause. */
  private waiting(actor: UserAccount): number {
    return Math.max(this.limiter.retryAfter(actor.username), this.byAccount.retryAfter(actor.id));
  }
}

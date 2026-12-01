import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { LoginResponse } from '../../../shared/accounts/api';
import { SIGN_IN_MESSAGES } from '../../../shared/accounts/user-accounts';
import { AccountsRepository } from '../accounts/accounts.repository';
import { ActivityActor, ActivityLogService, actorOf } from '../activity/activity-log.service';
import { TokenService } from './token.service';

/** Compared against when the username is unknown, so that case costs the same as a wrong password. */
const DUMMY_HASH = '$2b$12$bF5rlo/.iwlBygSZ29TB6uLSDV/x78wYVAL4ygzB8VjiSXmV8CR.i';

@Injectable()
export class AuthService {
  constructor(
    private readonly accounts: AccountsRepository,
    private readonly tokens: TokenService,
    private readonly activity: ActivityLogService,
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
    const found = await this.accounts.findForSignIn(username);
    const matches = await bcrypt.compare(password, found?.passwordHash ?? DUMMY_HASH);
    if (!found || !matches) {
      // A known username is logged against that account, so its owner sees the attempt.
      await this.failed(
        found ? actorOf(found.account) : this.unknown(username),
        SIGN_IN_MESSAGES.invalid,
      );
      throw new UnauthorizedException(SIGN_IN_MESSAGES.invalid);
    }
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

  /** The username that was tried, for an attempt that matches no account. */
  private unknown(username: string): ActivityActor {
    return { id: null, username: username.trim().slice(0, 100), name: '', role: null };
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

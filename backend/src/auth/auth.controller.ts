import { Body, Controller, Get, HttpCode, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { LoginRequest, LoginResponse } from '../../../shared/accounts/api';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import { ActivityLogService, actorOf } from '../activity/activity-log.service';
import { AuthService, SignInLimitedException } from './auth.service';
import { CurrentUser, Public } from './permissions';

@Controller('api/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly activity: ActivityLogService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: Partial<LoginRequest> | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<LoginResponse> {
    try {
      return await this.auth.signIn(body?.username as string, body?.password as string);
    } catch (error) {
      // During a sign-in cooldown: when to try again, in seconds (429 Too Many Requests).
      if (error instanceof SignInLimitedException)
        response.setHeader('Retry-After', String(error.retryAfter));
      throw error;
    }
  }

  /**
   * The browser deletes its token (kept in the tab's sessionStorage); the server keeps no
   * sessions, so there is nothing to revoke, but the sign-out is logged.
   */
  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentUser() user: UserAccount): Promise<void> {
    await this.activity.record({
      actor: actorOf(user),
      action: 'auth.signed-out',
      targets: [user.username],
      summary: `Signed out of ${user.username}`,
    });
  }

  @Get('me')
  me(@CurrentUser() user: UserAccount): UserAccount {
    return user;
  }
}

import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import type { LoginRequest, LoginResponse } from '../../../shared/accounts/api';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import { ActivityLogService, actorOf } from '../activity/activity-log.service';
import { AuthService } from './auth.service';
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
  login(@Body() body: Partial<LoginRequest> | undefined): Promise<LoginResponse> {
    return this.auth.signIn(body?.username as string, body?.password as string);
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

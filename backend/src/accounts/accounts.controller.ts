import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import type {
  ChangeOwnPasswordRequest,
  ChangeOwnPasswordResponse,
  ChangeRoleRequest,
  ChangeUsernameRequest,
  RenameRequest,
  ResetPasswordRequest,
  SetAccessRequest,
  SetActiveRequest,
  TransferAccountingHeadRequest,
  TransferProductHeadRequest,
} from '../../../shared/accounts/api';
import type { NewUserDraft, UserAccount } from '../../../shared/accounts/user-accounts';
import { CurrentUser, RequirePermission } from '../auth/permissions';
import { AccountsService } from './accounts.service';
import { OwnPasswordService } from './own-password.service';

const role = z.enum([
  'admin',
  'accounting-head',
  'product-head',
  'product-manager',
  'product-assistant',
]);
const assignableRole = z.enum(['admin', 'product-manager', 'product-assistant']);
const accessSchema = z
  .object({
    types: z.array(z.enum(['PL', 'PS', 'PI'])).max(3),
    priceIds: z.array(z.string().trim().max(20)).max(2000),
  })
  .strict();

const setAccessSchema = z
  .object({
    types: accessSchema.shape.types,
    priceIds: accessSchema.shape.priceIds,
    expected: accessSchema.optional(),
  })
  .strict();

const draftSchema = z
  .object({
    username: z.string().trim().max(32),
    displayName: z.string().trim().max(100),
    // Not trimmed: sign-in compares the password exactly as typed.
    password: z.string().max(200),
    role,
    access: accessSchema.optional(),
  })
  .strict();
const roleSchema = z.object({ role }).strict();
const activeSchema = z.object({ active: z.boolean() }).strict();
const nameSchema = z.object({ displayName: z.string().max(200) }).strict();
const usernameSchema = z.object({ username: z.string().max(100) }).strict();
const passwordSchema = z.object({ password: z.string().max(200) }).strict();
const ownPasswordSchema = z
  .object({ currentPassword: z.string().max(200), newPassword: z.string().max(200) })
  .strict();
const transferSchema = z
  .object({ newHolderId: z.string().trim().max(100), previousHolderRole: assignableRole })
  .strict();

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new BadRequestException('The request is not valid.');
  return parsed.data;
}

/**
 * Admins and the Product Head. Which accounts each one sees and may change is decided by the
 * account rules (user-accounts.ts) in AccountsService, not here.
 */
@Controller('api/users')
@RequirePermission('users')
export class AccountsController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly ownPassword: OwnPasswordService,
  ) {}

  @Get()
  list(@CurrentUser() actor: UserAccount): Promise<UserAccount[]> {
    return this.accounts.list(actor);
  }

  @Post()
  add(@CurrentUser() actor: UserAccount, @Body() body: NewUserDraft): Promise<UserAccount[]> {
    return this.accounts.add(actor, parse(draftSchema, body));
  }

  @Post('accounting-head')
  transfer(
    @CurrentUser() actor: UserAccount,
    @Body() body: TransferAccountingHeadRequest,
  ): Promise<UserAccount[]> {
    const { newHolderId, previousHolderRole } = parse(transferSchema, body);
    return this.accounts.transferAccountingHead(actor, newHolderId, previousHolderRole);
  }

  @Post('product-head')
  transferProductHead(
    @CurrentUser() actor: UserAccount,
    @Body() body: TransferProductHeadRequest,
  ): Promise<UserAccount[]> {
    const { newHolderId, previousHolderRole } = parse(transferSchema, body);
    return this.accounts.transferProductHead(actor, newHolderId, previousHolderRole);
  }

  @Patch(':id/role')
  changeRole(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: ChangeRoleRequest,
  ): Promise<UserAccount[]> {
    return this.accounts.changeRole(actor, id, parse(roleSchema, body).role);
  }

  @Patch(':id/active')
  setActive(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: SetActiveRequest,
  ): Promise<UserAccount[]> {
    return this.accounts.setActive(actor, id, parse(activeSchema, body).active);
  }

  @Patch(':id/name')
  rename(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: RenameRequest,
  ): Promise<UserAccount[]> {
    return this.accounts.rename(actor, id, parse(nameSchema, body).displayName);
  }

  @Patch(':id/username')
  changeUsername(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: ChangeUsernameRequest,
  ): Promise<UserAccount[]> {
    return this.accounts.changeUsername(actor, id, parse(usernameSchema, body).username);
  }

  /** An Admin's own password. Declared before `:id/password`, so `me` is never read as an id. */
  @Post('me/password')
  @HttpCode(200)
  changeOwnPassword(
    @CurrentUser() actor: UserAccount,
    @Body() body: ChangeOwnPasswordRequest,
  ): Promise<ChangeOwnPasswordResponse> {
    const { currentPassword, newPassword } = parse(ownPasswordSchema, body);
    return this.ownPassword.change(actor, currentPassword, newPassword);
  }

  @Post(':id/password')
  @HttpCode(200)
  resetPassword(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: ResetPasswordRequest,
  ): Promise<UserAccount[]> {
    return this.accounts.resetPassword(actor, id, parse(passwordSchema, body).password);
  }

  @Post(':id/resign')
  @HttpCode(200)
  resign(@CurrentUser() actor: UserAccount, @Param('id') id: string): Promise<UserAccount[]> {
    return this.accounts.resign(actor, id);
  }

  @Put(':id/access')
  setAccess(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: SetAccessRequest,
  ): Promise<UserAccount[]> {
    const { expected, ...access } = parse(setAccessSchema, body);
    return this.accounts.setAccess(actor, id, access, expected);
  }
}

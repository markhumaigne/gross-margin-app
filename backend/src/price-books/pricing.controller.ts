import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import type { SetActiveRequest } from '../../../shared/accounts/api';
import type {
  PriceBookImportRequest,
  PriceBookImportResponse,
  PriceBookWriteResponse,
  SavePriceBookRequest,
  SetArchivedRequest,
  SetLockedRequest,
} from '../../../shared/price-books/api';
import type { PriceBookDraft, PricingSnapshot } from '../../../shared/price-books/price-books';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import { CurrentUser, RequirePermission } from '../auth/permissions';
import { JsonBody } from '../requests/request-body';
import {
  activeSchema,
  archiveSchema,
  draftSchema,
  importSchema,
  lockSchema,
  saveSchema,
} from './pricing.schemas';
import { PricingService } from './pricing.service';

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new BadRequestException('The request is not valid.');
  return parsed.data;
}

@Controller('api')
@RequirePermission('price-books')
export class PricingController {
  constructor(private readonly pricing: PricingService) {}

  @Get('pricing')
  @RequirePermission('price-books', 'calculator')
  snapshot(@CurrentUser() viewer: UserAccount): Promise<PricingSnapshot> {
    return this.pricing.snapshot(viewer);
  }

  @Post('price-books')
  @JsonBody('priceBook')
  create(
    @CurrentUser() actor: UserAccount,
    @Body() body: PriceBookDraft,
  ): Promise<PriceBookWriteResponse> {
    return this.pricing.create(actor, parse(draftSchema, body));
  }

  @Post('price-books/import')
  @RequirePermission('price-book-import')
  @JsonBody('priceBook')
  importBook(
    @CurrentUser() actor: UserAccount,
    @Body() body: PriceBookImportRequest,
  ): Promise<PriceBookImportResponse> {
    const { fileName, book } = parse(importSchema, body);
    return this.pricing.importBook(actor, fileName, book);
  }

  @Put('price-books/:id')
  @JsonBody('priceBook')
  update(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: SavePriceBookRequest,
  ): Promise<PriceBookWriteResponse> {
    const { draft, expectedUpdatedAt } = parse(saveSchema, body);
    return this.pricing.update(actor, id, draft, expectedUpdatedAt);
  }

  @Post('price-books/:id/duplicate')
  duplicate(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
  ): Promise<PriceBookWriteResponse> {
    return this.pricing.duplicate(actor, id);
  }

  @Patch('price-books/:id/active')
  setActive(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: SetActiveRequest,
  ): Promise<PriceBookWriteResponse> {
    return this.pricing.setActive(actor, id, parse(activeSchema, body).active);
  }

  /** Only the Product Head and Admins; everyone else is refused here (and logged by the guard). */
  @Patch('price-books/:id/lock')
  @RequirePermission('price-book-lock')
  setLocked(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: SetLockedRequest,
  ): Promise<PriceBookWriteResponse> {
    return this.pricing.setLocked(actor, id, parse(lockSchema, body).locked);
  }

  /**
   * Archives (a soft delete) or restores a book. Only the Product Head and Admins; everyone else
   * is refused here (and logged by the guard).
   */
  @Patch('price-books/:id/archive')
  @RequirePermission('price-book-archive')
  setArchived(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: SetArchivedRequest,
  ): Promise<PriceBookWriteResponse> {
    return this.pricing.setArchived(actor, id, parse(archiveSchema, body).archived);
  }

  /** Deletes a book for good. Only the Product Head and Admins, like archiving. */
  @Delete('price-books/:id')
  @RequirePermission('price-book-archive')
  remove(@CurrentUser() actor: UserAccount, @Param('id') id: string): Promise<PricingSnapshot> {
    return this.pricing.remove(actor, id);
  }
}

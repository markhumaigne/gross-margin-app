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
import type {
  PriceBook,
  PriceBookDraft,
  PricingSnapshot,
} from '../../../shared/price-books/price-books';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import { CurrentUser, RequirePermission } from '../auth/permissions';
import { JsonBody } from '../requests/request-body';
import { VisitorAddress } from '../requests/visitor-address';
import { AimedAtPriceBook, PriceBookRequests } from './price-book-attempts';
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
@PriceBookRequests()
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
    @VisitorAddress() ip: string | null,
  ): Promise<PriceBookWriteResponse> {
    return this.pricing.create(actor, parse(draftSchema, body), ip);
  }

  @Post('price-books/import')
  @RequirePermission('price-book-import')
  @JsonBody('priceBook')
  importBook(
    @CurrentUser() actor: UserAccount,
    @Body() body: PriceBookImportRequest,
    @VisitorAddress() ip: string | null,
  ): Promise<PriceBookImportResponse> {
    const { fileName, book } = parse(importSchema, body);
    return this.pricing.importBook(actor, fileName, book, ip);
  }

  /**
   * One price book. The price book page asks for it when its address names a Price ID that isn't
   * in the person's list, so that the server hears about it.
   */
  @Get('price-books/:id')
  @AimedAtPriceBook('Open')
  open(@CurrentUser() viewer: UserAccount, @Param('id') id: string): Promise<PriceBook> {
    return this.pricing.open(viewer, id);
  }

  @Put('price-books/:id')
  @AimedAtPriceBook('Edit')
  @JsonBody('priceBook')
  update(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: SavePriceBookRequest,
    @VisitorAddress() ip: string | null,
  ): Promise<PriceBookWriteResponse> {
    const { draft, expectedUpdatedAt } = parse(saveSchema, body);
    return this.pricing.update(actor, id, draft, expectedUpdatedAt, ip);
  }

  @Post('price-books/:id/duplicate')
  @AimedAtPriceBook('Duplicate')
  duplicate(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @VisitorAddress() ip: string | null,
  ): Promise<PriceBookWriteResponse> {
    return this.pricing.duplicate(actor, id, ip);
  }

  @Patch('price-books/:id/active')
  @AimedAtPriceBook('Activate or deactivate')
  setActive(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: SetActiveRequest,
    @VisitorAddress() ip: string | null,
  ): Promise<PriceBookWriteResponse> {
    return this.pricing.setActive(actor, id, parse(activeSchema, body).active, ip);
  }

  /** Only the Product Head and Admins; everyone else is refused here (and logged by the guard). */
  @Patch('price-books/:id/lock')
  @RequirePermission('price-book-lock')
  @AimedAtPriceBook('Lock or unlock')
  setLocked(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: SetLockedRequest,
    @VisitorAddress() ip: string | null,
  ): Promise<PriceBookWriteResponse> {
    return this.pricing.setLocked(actor, id, parse(lockSchema, body).locked, ip);
  }

  /**
   * Archives (a soft delete) or restores a book. Only the Product Head and Admins; everyone else
   * is refused here (and logged by the guard).
   */
  @Patch('price-books/:id/archive')
  @RequirePermission('price-book-archive')
  @AimedAtPriceBook('Archive or restore')
  setArchived(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @Body() body: SetArchivedRequest,
    @VisitorAddress() ip: string | null,
  ): Promise<PriceBookWriteResponse> {
    return this.pricing.setArchived(actor, id, parse(archiveSchema, body).archived, ip);
  }

  /** Deletes a book for good. Only the Product Head and Admins, like archiving. */
  @Delete('price-books/:id')
  @RequirePermission('price-book-archive')
  @AimedAtPriceBook('Delete')
  remove(
    @CurrentUser() actor: UserAccount,
    @Param('id') id: string,
    @VisitorAddress() ip: string | null,
  ): Promise<PricingSnapshot> {
    return this.pricing.remove(actor, id, ip);
  }
}

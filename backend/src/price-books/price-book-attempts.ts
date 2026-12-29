import { NotFoundException, SetMetadata } from '@nestjs/common';
import type { ActivityDraft } from '../activity/activity-log.service';
import { normalizePriceId } from '../../../shared/price-books/price-books';

export const PRICE_BOOK_NOT_FOUND = 'Price book not found.';

/**
 * A Price ID that a Product Manager or Product Assistant can't open. It answers exactly like one
 * that doesn't exist; `reason` tells the two apart, for the activity log only.
 */
export class HiddenPriceBookException extends NotFoundException {
  constructor(readonly reason: string) {
    super(PRICE_BOOK_NOT_FOUND);
  }
}

export const PRICE_BOOK_REQUEST = 'price-books:request';
export const PRICE_BOOK_ATTEMPT = 'price-books:attempt';

/** On a controller: refusals of its requests are logged with the visitor's IP address. */
export const PriceBookRequests = () => SetMetadata(PRICE_BOOK_REQUEST, true);

/**
 * On a route aimed at one Price ID (`:id`): what it does to the price book, as the activity log
 * puts it. The sign-in guard refuses and logs a Price ID outside the person's access before any of
 * the request's body is read, so an attempt with a wrong or missing body is logged too.
 */
export const AimedAtPriceBook = (tried: string) => SetMetadata(PRICE_BOOK_ATTEMPT, tried);

/**
 * The log entry of an attempt at a Price ID outside someone's access, as that person may see it.
 * Only `hiddenReason` tells whether the price book exists; the activity log service gives it to
 * the Admin and the Product Head alone.
 */
export function attemptEntry(
  attempt: Pick<ActivityDraft, 'actor' | 'details' | 'ipAddress'> & {
    tried: string;
    priceId: string;
    hiddenReason: string;
  },
): ActivityDraft {
  const { tried, priceId, ...entry } = attempt;
  const id = normalizePriceId(priceId);
  return {
    ...entry,
    action: 'price-book.not-found',
    targets: [id],
    summary: `${tried} price book ${id}`,
    result: 'refused',
    reason: PRICE_BOOK_NOT_FOUND,
  };
}

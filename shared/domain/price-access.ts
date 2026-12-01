import type { PriceIdPrefix } from './price-books';

/** The three Price ID types, in the order the screens list them. */
export const PRICE_TYPES: readonly PriceIdPrefix[] = ['PS', 'PI', 'PL'];

export const PRICE_TYPE_LABELS: Record<PriceIdPrefix, string> = {
  PS: 'External promotion with supplier support',
  PI: 'Internal promotion',
  PL: 'Managed price',
};

/**
 * What a Product Manager or Product Assistant may work on: every price book of the given types,
 * plus the listed Price IDs.
 */
export interface PriceAccess {
  types: PriceIdPrefix[];
  priceIds: string[];
}

export const NO_ACCESS: PriceAccess = { types: [], priceIds: [] };

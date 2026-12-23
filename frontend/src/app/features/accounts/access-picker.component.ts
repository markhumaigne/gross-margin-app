import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import {
  normalizeAccess,
  PRICE_TYPE_LABELS,
  PRICE_TYPES,
  PriceAccess,
} from '../../../../../shared/price-books/price-access';
import {
  filterPriceBooks,
  PriceBook,
  PriceIdPrefix,
} from '../../../../../shared/price-books/price-books';

/**
 * Chooses what a Product Manager or Product Assistant may work on: Price ID types and/or specific
 * Price IDs. Emits the whole access each time it changes.
 */
@Component({
  selector: 'app-access-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './access-picker.component.html',
})
export class AccessPickerComponent {
  readonly books = input.required<readonly PriceBook[]>();
  readonly value = input.required<PriceAccess>();
  readonly changed = output<PriceAccess>();

  readonly types = PRICE_TYPES;
  readonly labels = PRICE_TYPE_LABELS;
  readonly query = signal('');
  readonly matches = computed(() => filterPriceBooks(this.books(), this.query(), 'all'));
  readonly chosen = computed(() => {
    const byId = new Map(this.books().map((b) => [b.id, b]));
    return this.value().priceIds.map((id) => ({ id, name: byId.get(id)?.name ?? '' }));
  });

  setQuery(event: Event) {
    this.query.set((event.target as HTMLInputElement).value);
  }

  toggleType(type: PriceIdPrefix, event: Event) {
    const on = (event.target as HTMLInputElement).checked;
    const types = this.value().types.filter((t) => t !== type);
    this.emit({ ...this.value(), types: on ? [...types, type] : types });
  }

  toggleId(id: string, on: boolean) {
    const priceIds = this.value().priceIds.filter((p) => p !== id);
    this.emit({ ...this.value(), priceIds: on ? [...priceIds, id] : priceIds });
  }

  checkId(id: string, event: Event) {
    this.toggleId(id, (event.target as HTMLInputElement).checked);
  }

  private emit(access: PriceAccess) {
    this.changed.emit(normalizeAccess(access));
  }
}

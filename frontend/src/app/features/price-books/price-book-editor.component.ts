import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { CurrencyPipe, DatePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { OpenResult, PriceBookService } from './price-book.service';
import { PricingWorkspaceService } from './pricing-workspace.service';
import { isIsoDate, todayInManila } from '../../../../../shared/common/dates';
import { parseMoney } from '../../../../../shared/common/money';
import {
  ManualProductDraft,
  MANUAL_PRODUCT_FIELDS,
} from '../../../../../shared/price-books/manual-products';
import {
  draftFromBook,
  emptyDraft,
  filterEntries,
  isArchived,
  isLocked,
  nextPriceBookId,
  isSupportBook,
  normalizePriceId,
  PRICE_ID_PATTERN,
  PriceBookDraft,
  PriceBookErrors,
  priceIdPrefix,
  PriceIdPrefix,
  validatePriceBook,
} from '../../../../../shared/price-books/price-books';
import { PRICE_TYPE_LABELS } from '../../../../../shared/price-books/price-access';
import { entryStatus, PriceBookEntryDraft } from '../../../../../shared/price-books/pricing';
import {
  marginAfterSupport,
  marginOnCost,
  SupportDraft,
  supportFromDraft,
  validateSupportDraft,
} from '../../../../../shared/price-books/support';
import { ProductPickerComponent } from './product-picker.component';
import { lockNotice } from './lock-notice';
import { archiveNotice, archiveQuestion } from './archive-notice';

type Mode = 'create' | 'edit' | 'view';
type HeaderField = 'id' | 'name' | 'description' | 'effectiveDate' | 'expirationDate';
type EntryField = 'effectiveStart' | 'effectiveEnd' | 'memo';

const NO_ERRORS: PriceBookErrors = { entries: Object.create(null), form: [] };

@Component({
  selector: 'app-price-book-editor',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, RouterLink, MatButtonModule, ProductPickerComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './price-book-editor.component.html',
})
export class PriceBookEditorComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly service = inject(PriceBookService);
  private readonly workspace = inject(PricingWorkspaceService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly today = todayInManila();

  readonly mode = signal<Mode>('view');
  readonly bookId = signal<string | null>(null);
  readonly book = computed(() => {
    const id = this.bookId();
    return id ? this.service.byId(id) : undefined;
  });
  readonly loaded = this.workspace.loaded;
  /** What the server said about opening the book on this page; null when it wasn't asked. */
  readonly answer = signal<OpenResult | 'asking' | null>(null);
  readonly notFound = computed(
    () =>
      this.loaded() && this.mode() !== 'create' && (this.answer() === 'not-found' || !this.book()),
  );
  /** The book's `updatedAt` when it was opened; sent so a newer change by someone else refuses the save. */
  private openedUpdatedAt: string | undefined;
  private opened = false;
  /** Counts the pages opened, so that an answer about an earlier one is dropped. */
  private visit = 0;
  private pendingFocus: string | null = null;
  readonly draft = signal<PriceBookDraft>(emptyDraft(this.today));
  private initialDraft = '';
  readonly attempted = signal(false);
  readonly pickerOpen = signal(false);
  readonly editingProductId = signal<string | null>(null);
  readonly editingEntry = computed(
    () => this.draft().entries.find((e) => e.productId === this.editingProductId()) ?? null,
  );
  readonly manualFields = MANUAL_PRODUCT_FIELDS;
  readonly parseAmount = parseMoney;
  readonly busy = signal(false);
  readonly notice = signal('');
  readonly error = signal('');

  /** The Price ID types this person may create books in (the API enforces the same). */
  readonly createTypes = computed(() => this.service.access().createTypes);
  readonly typeLabels = PRICE_TYPE_LABELS;
  /** e.g. "e.g. PS000123" for someone who may only create PS books. */
  readonly idExample = computed(() => 'e.g. ' + (this.createTypes().at(0) ?? 'PL') + '000123');
  readonly cannotCreate = computed(
    () => this.loaded() && this.mode() === 'create' && this.createTypes().length === 0,
  );
  readonly errors = computed(() => {
    const draft = this.draft();
    const errors = validatePriceBook(
      draft,
      this.service.books(),
      this.mode() === 'edit' ? this.bookId() : null,
    );
    if (this.mode() === 'create' && !draft.autoId && !errors.id) {
      const id = normalizePriceId(draft.id);
      const types = this.createTypes();
      if (PRICE_ID_PATTERN.test(id) && !types.includes(priceIdPrefix(id)))
        return { ...errors, id: `You can create only ${types.join(', ')} price books.` };
    }
    return errors;
  });
  readonly shownErrors = computed(() => (this.attempted() ? this.errors() : NO_ERRORS));
  /** A locked book can't be changed by anyone; even its edit page only shows it. */
  readonly locked = computed(() => this.mode() !== 'create' && isLocked(this.book()));
  /** The Product Head and Admins lock and unlock; the API refuses everyone else. */
  readonly canLock = computed(() => this.service.access().canLock);
  /**
   * An archived book can't be changed until it is restored; even its edit page only shows it.
   * Only the Product Head and Admins ever see one.
   */
  readonly archived = computed(() => this.mode() !== 'create' && isArchived(this.book()));
  readonly canArchive = computed(() => this.service.access().canArchive);
  /** Locked or archived: nothing about the book can change. */
  readonly frozen = computed(() => this.locked() || this.archived());
  readonly editable = computed(() => this.mode() !== 'view' && !this.frozen());
  readonly title = computed(() =>
    this.mode() === 'create'
      ? 'New price book'
      : this.editable()
        ? 'Edit price book'
        : (this.book()?.name ?? 'Price book'),
  );
  /** The Price ID this book has (or will get); PS books carry Support. */
  readonly supportBook = computed(() => {
    if (this.mode() !== 'create') return isSupportBook(this.bookId() ?? '');
    const draft = this.draft();
    return isSupportBook(draft.autoId ? this.nextId() : normalizePriceId(draft.id));
  });
  readonly columnCount = computed(() => (this.editable() ? 17 : 16) + (this.supportBook() ? 2 : 0));
  readonly rows = computed(() =>
    this.draft().entries.map((entry) => {
      const manualNet = parseMoney(entry.manual.netPrice);
      const manualCost = parseMoney(entry.manual.cost);
      const basis =
        manualNet !== null && manualCost !== null ? { price: manualNet, cost: manualCost } : null;
      const supportDraft = entry.support ?? '';
      const support = validateSupportDraft(supportDraft)
        ? undefined
        : supportFromDraft(supportDraft);
      const margin = basis ? marginOnCost(basis.price, basis.cost) : null;
      const afterSupport = basis ? marginAfterSupport(basis.price, basis.cost, support) : null;
      return {
        entry,
        margin,
        afterSupport,
        support,
        supportDraft,
        status: isIsoDate(entry.effectiveStart)
          ? entryStatus(
              { effectiveStart: entry.effectiveStart, effectiveEnd: entry.effectiveEnd || null },
              this.today,
            )
          : null,
        errors: this.shownErrors().entries[entry.productId] ?? [],
      };
    }),
  );
  /** Search inside this price book's products (Product ID or name). */
  readonly productQuery = signal('');
  readonly searching = computed(() => this.productQuery().trim() !== '');
  readonly visibleRows = computed(() => {
    const shown = new Set(filterEntries(this.draft().entries, this.productQuery()));
    return this.rows().filter((row) => shown.has(row.entry));
  });
  readonly productIds = computed(() =>
    this.draft()
      .entries.filter((e) => e.productId !== this.editingProductId())
      .map((e) => e.productId),
  );
  readonly nextId = computed(() =>
    nextPriceBookId(this.service.books(), this.draft().autoPrefix ?? 'PL'),
  );

  updateAutoId(event: Event) {
    const autoId = (event.target as HTMLInputElement).checked;
    this.draft.update((d) => ({ ...d, autoId }));
  }

  updateAutoPrefix(event: Event) {
    const autoPrefix = (event.target as HTMLSelectElement).value as PriceIdPrefix;
    this.draft.update((d) => ({ ...d, autoPrefix }));
  }

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      this.mode.set((this.route.snapshot.data['mode'] as Mode | undefined) ?? 'view');
      this.bookId.set(params.get('id'));
      const state = history.state as { notice?: unknown; focusProduct?: unknown } | null;
      this.notice.set(typeof state?.notice === 'string' ? state.notice : '');
      this.pendingFocus =
        this.mode() === 'edit' && typeof state?.focusProduct === 'string'
          ? state.focusProduct
          : null;
      this.opened = false;
      this.visit++;
      this.answer.set(null);
      this.productQuery.set('');
      void this.workspace.ensureLoaded().then(() => this.open());
    });
    // A failed first load can be retried from the shell; open the book once it arrives.
    effect(() => {
      if (this.loaded()) untracked(() => this.open());
    });
    // Locked or archived while it was open for editing (seen on the next load): show the stored
    // book again, since unsaved changes could not be saved anyway.
    effect(() => {
      if (this.frozen() && this.mode() === 'edit')
        untracked(() => {
          if (this.opened) this.load();
        });
    });
  }

  /** Opens the requested book once price books are loaded (once per route). */
  private open() {
    if (this.opened || !this.loaded()) return;
    this.opened = true;
    // A Product Manager's or Product Assistant's access can change while the app is open, so this
    // browser's copy isn't shown before the server agrees. Asking also logs an attempt outside it.
    if (this.bookId() && (this.notFound() || !this.service.access().all)) void this.ask();
    else this.show();
  }

  /** Asks the server for the book, then shows it, or why it can't be opened. */
  async ask() {
    const id = this.bookId();
    if (!id) return;
    const visit = this.visit;
    this.answer.set('asking');
    const answer = await this.service.open(id);
    if (visit !== this.visit) return;
    this.answer.set(answer);
    if (answer === 'opened') this.show();
  }

  private show() {
    this.load();
    if (this.pendingFocus) this.focusRow(this.pendingFocus);
    this.pendingFocus = null;
  }

  /**
   * Clicking a product opens Edit product with all of its details. While viewing, the book
   * switches to edit mode first. Clicks on the row's own inputs and buttons are left alone.
   */
  openRow(productId: string, event: Event) {
    if ((event.target as HTMLElement).closest('input, select, textarea, button, a')) return;
    if (this.frozen()) return;
    if (this.mode() === 'view') {
      if (!this.bookId()) return;
      void this.router.navigate(['/price-books', this.bookId(), 'edit'], {
        state: { focusProduct: productId },
      });
      return;
    }
    this.openProductPicker(productId);
  }

  private focusRow(productId: string) {
    setTimeout(() => {
      const row = Array.from(
        this.host.nativeElement.querySelectorAll<HTMLElement>('tr[data-product]'),
      ).find((r) => r.dataset['product'] === productId);
      row?.scrollIntoView({ block: 'center' });
      if (this.draft().entries.some((e) => e.productId === productId))
        this.openProductPicker(productId);
    });
  }

  updateField(field: HeaderField, event: Event) {
    const value = (event.target as HTMLInputElement | HTMLTextAreaElement).value;
    this.draft.update((d) => {
      const next = { ...d, [field]: value };
      // Entries still using the book's previous validity dates follow the new ones.
      if (field === 'effectiveDate' || field === 'expirationDate') {
        const entryField = field === 'effectiveDate' ? 'effectiveStart' : 'effectiveEnd';
        next.entries = d.entries.map((e) =>
          e[entryField] === d[field] ? { ...e, [entryField]: value } : e,
        );
      }
      return next;
    });
  }

  updateStatus(event: Event) {
    const active = (event.target as HTMLSelectElement).value === 'active';
    this.draft.update((d) => ({ ...d, active }));
  }

  updateEntry(productId: string, field: EntryField, event: Event) {
    const value = (event.target as HTMLInputElement).value;
    this.draft.update((d) => ({
      ...d,
      entries: d.entries.map((e) => (e.productId === productId ? { ...e, [field]: value } : e)),
    }));
  }

  updateSupport(productId: string, event: Event) {
    const support = (event.target as HTMLInputElement).value;
    this.draft.update((d) => ({
      ...d,
      entries: d.entries.map((e) => (e.productId === productId ? { ...e, support } : e)),
    }));
  }

  setProductQuery(event: Event) {
    this.productQuery.set((event.target as HTMLInputElement).value);
  }

  openProductPicker(productId: string | null = null) {
    this.editingProductId.set(productId);
    this.pickerOpen.set(true);
  }

  saveManualProduct(value: {
    productId: string;
    manual: ManualProductDraft;
    support?: SupportDraft;
    effectiveStart: string;
    effectiveEnd: string;
    memo: string;
  }) {
    this.draft.update((draft) => {
      const existing = draft.entries.find((e) => e.productId === this.editingProductId());
      const entry: PriceBookEntryDraft = {
        ...existing,
        ...value,
        updatedPrice: value.manual.netPrice,
        promoPrice: '',
      };
      return {
        ...draft,
        entries: existing
          ? draft.entries.map((e) => (e === existing ? entry : e))
          : [...draft.entries, entry],
      };
    });
    this.pickerOpen.set(false);
    this.editingProductId.set(null);
    // Keep the product just added or edited in view even if it doesn't match the search.
    const saved = this.draft().entries.find((e) => e.productId === value.productId);
    if (saved && !filterEntries([saved], this.productQuery()).length) this.productQuery.set('');
  }

  removeProduct(productId: string) {
    this.draft.update((d) => ({
      ...d,
      entries: d.entries.filter((e) => e.productId !== productId),
    }));
  }

  async save() {
    if (this.busy()) return;
    this.attempted.set(true);
    const editing = this.mode() === 'edit';
    this.busy.set(true);
    let result;
    try {
      result = await this.service.save(
        this.draft(),
        editing ? this.bookId() : null,
        editing ? this.openedUpdatedAt : undefined,
      );
    } finally {
      this.busy.set(false);
    }
    if (!result.ok) {
      this.notice.set('');
      this.error.set(result.error);
      // Show every product again so a highlighted one isn't hidden by the search.
      if (Object.keys(this.errors().entries).length) this.productQuery.set('');
      return;
    }
    this.initialDraft = JSON.stringify(this.draft());
    void this.router.navigate(['/price-books', result.value.id], {
      state: { notice: `Price book ${result.value.id} saved.` },
    });
  }

  cancel() {
    if (this.isDirty() && !confirm('Discard unsaved changes?')) return;
    void this.router.navigate(
      this.mode() === 'edit' ? ['/price-books', this.bookId()] : ['/price-books'],
    );
  }

  async duplicate() {
    const id = this.bookId();
    if (!id || this.busy()) return;
    this.busy.set(true);
    let result;
    try {
      result = await this.service.duplicate(id);
    } finally {
      this.busy.set(false);
    }
    if (!result.ok) return this.error.set(result.error);
    void this.router.navigate(['/price-books', result.value.id], {
      state: { notice: `${result.value.id} created as an inactive copy of ${id}.` },
    });
  }

  async toggleActive() {
    const book = this.book();
    if (!book || this.busy()) return;
    this.busy.set(true);
    let result;
    try {
      result = await this.service.setActive(book.id, !book.active);
    } finally {
      this.busy.set(false);
    }
    if (!result.ok) return this.error.set(result.error);
    this.load();
    this.error.set('');
    this.notice.set(`${book.id} ${result.value.active ? 'activated' : 'deactivated'}.`);
  }

  async toggleLock() {
    const book = this.book();
    if (!book || this.busy()) return;
    this.busy.set(true);
    let result;
    try {
      result = await this.service.setLocked(book.id, !isLocked(book));
    } finally {
      this.busy.set(false);
    }
    if (!result.ok) return this.error.set(result.error);
    this.load();
    this.error.set('');
    this.notice.set(lockNotice(result.value));
  }

  entryLabel(field: string, entry: PriceBookEntryDraft) {
    return `${field} for ${entry.productId}`;
  }

  /** Archives the book (after asking) or restores it. Product Head and Admins only. */
  async toggleArchive() {
    const book = this.book();
    if (!book || this.busy()) return;
    const archiving = !isArchived(book);
    if (archiving && !confirm(archiveQuestion(book))) return;
    this.busy.set(true);
    let result;
    try {
      result = await this.service.setArchived(book.id, archiving);
    } finally {
      this.busy.set(false);
    }
    if (!result.ok) return this.error.set(result.error);
    this.load();
    this.error.set('');
    this.notice.set(archiveNotice(book, result.value));
  }

  private load() {
    const book = this.book();
    const types = this.createTypes();
    this.draft.set(
      book && this.mode() !== 'create'
        ? draftFromBook(book)
        : {
            ...emptyDraft(this.today),
            // PL unless this person may only create other types.
            autoPrefix: types.includes('PL') ? 'PL' : (types[0] ?? 'PL'),
          },
    );
    this.openedUpdatedAt = book && this.mode() !== 'create' ? book.updatedAt : undefined;
    this.initialDraft = JSON.stringify(this.draft());
    this.attempted.set(false);
    this.error.set('');
    this.pickerOpen.set(false);
    this.editingProductId.set(null);
  }

  private isDirty() {
    return JSON.stringify(this.draft()) !== this.initialDraft;
  }
}

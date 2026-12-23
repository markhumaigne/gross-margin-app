import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { PriceBookService } from './price-book.service';
import { PricingWorkspaceService } from './pricing-workspace.service';
import { downloadSamplePriceBook } from './sample-price-book-file';
import { formatImportSummary } from '../../../../../shared/price-books/price-book-import';
import {
  filterPriceBooks,
  isArchived,
  isLocked,
  PriceBook,
  StatusFilter,
} from '../../../../../shared/price-books/price-books';
import { lockNotice } from './lock-notice';
import { archiveNotice, archiveQuestion } from './archive-notice';

@Component({
  selector: 'app-price-book-list',
  standalone: true,
  imports: [DatePipe, RouterLink, MatButtonModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './price-book-list.component.html',
})
export class PriceBookListComponent implements OnInit {
  private readonly service = inject(PriceBookService);
  private readonly workspace = inject(PricingWorkspaceService);
  /** The Archive page (Product Head and Admins): only archived books, to restore or delete. */
  readonly archivedView = inject(ActivatedRoute).snapshot.data['archived'] === true;
  readonly query = signal('');
  readonly status = signal<StatusFilter>(this.archivedView ? 'archived' : 'all');
  readonly books = computed(() =>
    filterPriceBooks(this.service.books(), this.query(), this.status()),
  );
  readonly access = this.service.access;
  readonly canCreate = computed(() => this.access().createTypes.length > 0);
  readonly loaded = this.workspace.loaded;
  /** A Product Manager or Product Assistant who has not been given any price book yet. */
  readonly noAccess = computed(
    () => this.loaded() && !this.access().all && this.service.books().length === 0,
  );
  readonly emptyMessage = computed(() => {
    if (this.noAccess())
      return 'You do not have access to any price books yet. Ask your Product Head.';
    if (!this.archivedView) return 'No price books match your filters.';
    return this.query().trim()
      ? 'No archived price books match your search.'
      : 'No archived price books.';
  });
  readonly notice = signal('');
  readonly error = signal('');
  /** One line per imported file; shown together with any files that failed. */
  readonly importedLines = signal<string[]>([]);
  readonly failedLines = signal<string[]>([]);
  readonly importing = signal(false);
  readonly busy = signal(false);
  readonly isLocked = isLocked;
  readonly isArchived = isArchived;

  async importFiles(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    this.importing.set(true);
    try {
      const result = await this.service.importPriceBooks(files);
      if (!result.ok) return this.show(result.error, true);
      this.show('');
      this.importedLines.set(
        result.value.flatMap((r) =>
          r.ok ? [`${r.fileName}: ${formatImportSummary(r.summary)}`] : [],
        ),
      );
      this.failedLines.set(
        result.value.flatMap((r) => (r.ok ? [] : [`${r.fileName}: ${r.error}`])),
      );
    } finally {
      this.importing.set(false);
    }
  }

  downloadSample() {
    void downloadSamplePriceBook();
  }

  ngOnInit() {
    void this.workspace.reload();
    const notice = (history.state as { notice?: unknown } | null)?.notice;
    if (typeof notice === 'string') this.notice.set(notice);
  }

  setQuery(event: Event) {
    this.query.set((event.target as HTMLInputElement).value);
  }

  setStatus(event: Event) {
    this.status.set((event.target as HTMLSelectElement).value as StatusFilter);
  }

  async duplicate(book: PriceBook) {
    if (this.busy()) return;
    this.busy.set(true);
    let result;
    try {
      result = await this.service.duplicate(book.id);
    } finally {
      this.busy.set(false);
    }
    if (result.ok) this.show(`${result.value.id} created as an inactive copy of ${book.id}.`);
    else this.show(result.error, true);
  }

  async toggle(book: PriceBook) {
    if (this.busy()) return;
    this.busy.set(true);
    let result;
    try {
      result = await this.service.setActive(book.id, !book.active);
    } finally {
      this.busy.set(false);
    }
    if (result.ok) this.show(`${book.id} ${result.value.active ? 'activated' : 'deactivated'}.`);
    else this.show(result.error, true);
  }

  async toggleLock(book: PriceBook) {
    if (this.busy()) return;
    this.busy.set(true);
    let result;
    try {
      result = await this.service.setLocked(book.id, !isLocked(book));
    } finally {
      this.busy.set(false);
    }
    if (!result.ok) return this.show(result.error, true);
    this.show(lockNotice(result.value));
  }

  /** Archives a book (Product Head and Admins), or restores an archived one. */
  async toggleArchive(book: PriceBook) {
    if (this.busy()) return;
    const archiving = !isArchived(book);
    if (archiving && !confirm(archiveQuestion(book))) return;
    this.busy.set(true);
    let result;
    try {
      result = await this.service.setArchived(book.id, archiving);
    } finally {
      this.busy.set(false);
    }
    if (!result.ok) return this.show(result.error, true);
    this.show(archiveNotice(book, result.value));
  }

  async remove(book: PriceBook) {
    if (this.busy()) return;
    if (!confirm(`Delete ${book.id} (${book.name})? This cannot be undone.`)) return;
    this.busy.set(true);
    let result;
    try {
      result = await this.service.delete(book.id);
    } finally {
      this.busy.set(false);
    }
    if (result.ok) this.show(`${book.id} deleted.`);
    else this.show(result.error, true);
  }

  private show(message: string, isError = false) {
    this.notice.set(isError ? '' : message);
    this.error.set(isError ? message : '');
    this.importedLines.set([]);
    this.failedLines.set([]);
  }
}

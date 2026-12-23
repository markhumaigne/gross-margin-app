import {
  ChangeDetectionStrategy,
  Component,
  computed,
  HostListener,
  inject,
  signal,
} from '@angular/core';
import { A11yModule } from '@angular/cdk/a11y';
import { DecimalPipe } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { ActivatedRoute } from '@angular/router';
import { ActivityLogService } from './activity-log.service';
import { AuthService } from '../../core/auth.service';
import {
  ACTIVITY_ACTIONS,
  ACTIVITY_RESULT_LABELS,
  ActivityAction,
  ActivityEntry,
  ActivityFilter,
  ActivityPerson,
  ActivityResult,
  ActivitySummary,
  actionLabel,
  filterableActions,
  filterableRoles,
  formatManilaTime,
} from '../../../../../shared/activity/activity';
import { activityScope, Role, ROLE_LABELS, roleLabel } from '../../../../../shared/accounts/roles';

interface ActionGroup {
  group: string;
  actions: { value: ActivityAction; label: string }[];
}

/** The action filter's options, in catalog order, grouped as on the server. */
function actionGroups(actions: readonly ActivityAction[]): ActionGroup[] {
  return actions.reduce<ActionGroup[]>((groups, value) => {
    const { label, group } = ACTIVITY_ACTIONS[value];
    let current = groups.find((g) => g.group === group);
    if (!current) groups.push((current = { group, actions: [] }));
    current.actions.push({ value, label });
    return groups;
  }, []);
}

const SCOPE_NOTES = {
  all: "You see every account's activity.",
  team: 'You see your own activity and your team’s.',
  own: 'You see your own activity.',
} as const;

/**
 * The Person select's value for someone: their account, or, for entries with no account, the
 * username. Account ids and usernames can look alike (`u-1` is a valid username), hence the prefix.
 */
export function personKey(person: Pick<ActivityPerson, 'accountId' | 'username'>): string {
  return person.accountId ? `account:${person.accountId}` : `person:${person.username}`;
}

const blankFilter = () => ({
  person: '',
  role: '' as Role | '',
  action: '' as ActivityAction | '',
  record: '',
  from: '',
  to: '',
  result: '' as ActivityResult | '',
});

@Component({
  selector: 'app-activity',
  standalone: true,
  imports: [ReactiveFormsModule, MatButtonModule, DecimalPipe, A11yModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './activity.component.html',
})
export class ActivityComponent {
  private readonly log = inject(ActivityLogService);
  private readonly auth = inject(AuthService);

  readonly roleLabels = ROLE_LABELS;
  /** Also names roles that no longer exist, such as Product Team on older entries. */
  readonly roleLabel = roleLabel;
  /** Only roles whose entries this viewer can see: the Product Head gets their team's roles. */
  readonly roles = computed(() => {
    const role = this.auth.role();
    return (role ? filterableRoles(role) : []).map((value) => ({
      value,
      label: ROLE_LABELS[value],
    }));
  });
  /** Only actions that can appear in this viewer's log, e.g. no Price books for the Accounting Head. */
  readonly actionGroups = computed(() => {
    const role = this.auth.role();
    return actionGroups(role ? filterableActions(role) : []);
  });
  readonly resultLabels = ACTIVITY_RESULT_LABELS;
  readonly actionLabel = actionLabel;
  readonly time = formatManilaTime;

  readonly scope = computed(() => {
    const role = this.auth.role();
    return role ? activityScope(role) : 'own';
  });
  readonly scopeNote = computed(() => SCOPE_NOTES[this.scope()]);

  readonly entries = signal<ActivitySummary[]>([]);
  readonly total = signal(0);
  readonly page = signal(1);
  readonly pageSize = signal(50);
  readonly retentionDays = signal(60);
  readonly people = signal<ActivityPerson[]>([]);
  readonly loading = signal(false);
  readonly exporting = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly selected = signal<ActivityEntry | null>(null);
  readonly pages = computed(() => Math.max(1, Math.ceil(this.total() / this.pageSize())));
  readonly firstShown = computed(() =>
    this.total() ? (this.page() - 1) * this.pageSize() + 1 : 0,
  );
  readonly lastShown = computed(() => Math.min(this.total(), this.page() * this.pageSize()));

  readonly filterForm = new FormGroup({
    person: new FormControl('', { nonNullable: true }),
    role: new FormControl<Role | ''>('', { nonNullable: true }),
    action: new FormControl<ActivityAction | ''>('', { nonNullable: true }),
    record: new FormControl('', { nonNullable: true }),
    from: new FormControl('', { nonNullable: true }),
    to: new FormControl('', { nonNullable: true }),
    result: new FormControl<ActivityResult | ''>('', { nonNullable: true }),
  });
  /** The filter of the list on screen; the export uses the same one. */
  private applied: ActivityFilter = {};

  readonly personKey = personKey;

  constructor() {
    // "Activity" on Accounts opens this page for one account: /activity?account=<id>. Older links
    // name a username, /activity?person=<username>, and find what was done under it.
    const query = inject(ActivatedRoute).snapshot.queryParamMap;
    const account = query.get('account')?.trim() ?? '';
    const person = account ? '' : (query.get('person')?.trim() ?? '');
    const wanted: ActivityPerson | null = account
      ? { accountId: account, username: account, name: '' }
      : person
        ? { accountId: null, username: person, name: '' }
        : null;
    if (wanted) {
      this.filterForm.patchValue({ person: personKey(wanted) });
      this.applied = account ? { account } : { person };
    }
    void this.load(1);
    void this.log.people().then((result) => {
      if (!result.ok) return;
      // Someone with no entries yet is still a valid filter; keep them selectable.
      const key = wanted ? personKey(wanted).toLowerCase() : '';
      const known = result.value.some((p) => personKey(p).toLowerCase() === key);
      this.people.set(wanted && !known ? [...result.value, wanted] : result.value);
    });
  }

  applyFilters() {
    const { person, ...rest } = this.filterForm.getRawValue();
    const filter: ActivityFilter = {};
    for (const [key, value] of Object.entries(rest))
      if (value) (filter as Record<string, string>)[key] = value;
    if (person.startsWith('account:')) filter.account = person.slice('account:'.length);
    else if (person.startsWith('person:')) filter.person = person.slice('person:'.length);
    this.applied = filter;
    void this.load(1);
  }

  clearFilters() {
    this.filterForm.reset(blankFilter());
    this.applied = {};
    void this.load(1);
  }

  goTo(page: number) {
    if (page < 1 || page > this.pages() || this.loading()) return;
    void this.load(page);
  }

  async open(entry: ActivitySummary) {
    const result = await this.log.entry(entry.id);
    if (!result.ok) return this.error.set(result.error);
    this.selected.set(result.value);
  }

  @HostListener('document:keydown.escape')
  close() {
    this.selected.set(null);
  }

  async export() {
    if (this.exporting()) return;
    this.exporting.set(true);
    this.notice.set('');
    try {
      const result = await this.log.export(this.applied);
      if (!result.ok) this.error.set(result.error);
      else {
        this.error.set('');
        this.notice.set('Exported the filtered activity log to Excel.');
        // The export is itself logged; show it.
        void this.load(this.page());
      }
    } finally {
      this.exporting.set(false);
    }
  }

  personLabel(entry: Pick<ActivitySummary, 'actorName' | 'actorUsername' | 'actorId'>): string {
    return entry.actorName || (entry.actorId ? entry.actorUsername : 'No matching account');
  }

  detailRows(entry: ActivityEntry): { key: string; value: string }[] {
    return Object.entries(entry.details)
      .filter(([key]) => key !== 'changesOmitted')
      .map(([key, value]) => ({ key: detailLabel(key), value: String(value ?? '—') }));
  }

  omitted(entry: ActivityEntry): number {
    return Number(entry.details['changesOmitted'] ?? 0);
  }

  private async load(page: number) {
    this.loading.set(true);
    try {
      const result = await this.log.list(this.applied, page);
      if (!result.ok) return this.error.set(result.error);
      this.error.set('');
      this.entries.set(result.value.entries);
      this.total.set(result.value.total);
      this.page.set(result.value.page);
      this.pageSize.set(result.value.pageSize);
      this.retentionDays.set(result.value.retentionDays);
    } finally {
      this.loading.set(false);
    }
  }
}

const DETAIL_LABELS: Record<string, string> = {
  fileName: 'File name',
  rows: 'Rows',
  sheets: 'Worksheets',
  sheet: 'Worksheet',
  headerRow: 'Header row',
  sales: 'Total sales',
  charges: 'Bank charges',
  subsidies: 'Subsidies',
  grossMargin: 'Gross margin',
  processedItems: 'Processed items',
  reviewCount: 'Needs review',
  salesFile: 'Sales file',
  products: 'Products',
  created: 'New price book',
  added: 'Products added',
  removed: 'Products removed',
  pricesChanged: 'Prices changed',
  supportKept: 'Support kept',
  skippedRows: 'Rows skipped',
  paymentMethods: 'Payment methods',
  banks: 'Banks',
  branches: 'Branches',
  aliases: 'Aliases',
  patterns: 'Patterns',
  route: 'Request',
  needed: 'Permission needed',
  filters: 'Filters',
};

function detailLabel(key: string): string {
  return DETAIL_LABELS[key] ?? key;
}

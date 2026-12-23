import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { AuthService } from '../../core/auth.service';
import { PricingWorkspaceService } from '../price-books/pricing-workspace.service';
import { UserAccountsService } from './user-accounts.service';
import { NO_ACCESS, PriceAccess } from '../../../../../shared/price-books/price-access';
import { Result } from '../../../../../shared/common/result';
import {
  AssignableRole,
  isProductStaff,
  Role,
  ROLE_LABELS,
} from '../../../../../shared/accounts/roles';
import { assignableRoles, UserAccount } from '../../../../../shared/accounts/user-accounts';
import { AccessPickerComponent } from './access-picker.component';

/** Adding accounts, and the Admin's Accounting Head and Product Head transfers. */
@Component({
  selector: 'app-users',
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink, MatButtonModule, AccessPickerComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './users.component.html',
})
export class UsersComponent {
  private readonly accounts = inject(UserAccountsService);
  private readonly auth = inject(AuthService);
  private readonly workspace = inject(PricingWorkspaceService);
  readonly users = this.accounts.users;
  readonly head = this.accounts.accountingHead;
  readonly productHead = this.accounts.productHead;
  /** Every price book, to grant from (Admins and the Product Head see them all). */
  readonly books = this.workspace.books;
  readonly currentUserId = computed(() => this.auth.currentUser()?.id ?? null);
  readonly myRole = computed<Role | null>(() => this.auth.role());
  readonly isAdmin = computed(() => this.myRole() === 'admin');
  readonly isStaff = isProductStaff;
  readonly roleOptions = computed(() => {
    const role = this.myRole();
    return (role ? assignableRoles(role) : []).map((value) => ({
      value,
      label: ROLE_LABELS[value],
    }));
  });
  /** Roles the previous holder of a head role can be given (Admins only transfer). */
  readonly transferRoles = assignableRoles('admin').map((value) => ({
    value,
    label: ROLE_LABELS[value],
  }));
  readonly accountingCandidates = computed(() =>
    this.users().filter(
      (u) =>
        u.active &&
        u.role !== 'accounting-head' &&
        u.role !== 'product-head' &&
        u.id !== this.currentUserId(),
    ),
  );
  readonly productCandidates = computed(() =>
    this.users().filter(
      (u) =>
        u.active &&
        u.role !== 'product-head' &&
        u.role !== 'accounting-head' &&
        u.id !== this.currentUserId(),
    ),
  );
  readonly notice = signal('');
  readonly error = signal('');
  /** True while a change is being saved, so double clicks send one request. */
  readonly busy = signal(false);

  readonly transferForm = new FormGroup({
    newHolderId: new FormControl('', { nonNullable: true }),
    previousRole: new FormControl<AssignableRole>('product-manager', { nonNullable: true }),
  });
  readonly productHeadForm = new FormGroup({
    newHolderId: new FormControl('', { nonNullable: true }),
    previousRole: new FormControl<AssignableRole>('product-manager', { nonNullable: true }),
  });
  readonly addForm = new FormGroup({
    username: new FormControl('', { nonNullable: true }),
    displayName: new FormControl('', { nonNullable: true }),
    password: new FormControl('', { nonNullable: true }),
    role: new FormControl<AssignableRole>('product-manager', { nonNullable: true }),
  });
  readonly addRole = signal<AssignableRole>('product-manager');
  readonly addAccess = signal<PriceAccess>(NO_ACCESS);

  constructor() {
    void this.accounts.load().then((result) => {
      if (!result.ok) this.showError(result.error);
    });
    void this.workspace.reload();
    this.addForm.controls.role.valueChanges.subscribe((role) => this.addRole.set(role));
  }

  async transfer() {
    const { newHolderId, previousRole } = this.transferForm.getRawValue();
    if (!newHolderId) return this.showError('Choose the new Accounting Head.');
    const previous = this.head();
    const next = this.users().find((u) => u.id === newHolderId);
    const result = await this.run(() =>
      this.accounts.transferAccountingHead(newHolderId, previousRole),
    );
    if (result?.ok && next) {
      this.transferForm.reset({ newHolderId: '', previousRole: 'product-manager' });
      this.showNotice(
        `${next.displayName} is now the Accounting Head.` +
          (previous ? ` ${previous.displayName} is now ${ROLE_LABELS[previousRole]}.` : ''),
      );
    }
  }

  async transferProductHead() {
    const { newHolderId, previousRole } = this.productHeadForm.getRawValue();
    if (!newHolderId) return this.showError('Choose the new Product Head.');
    const previous = this.productHead();
    const next = this.users().find((u) => u.id === newHolderId);
    const result = await this.run(() =>
      this.accounts.transferProductHead(newHolderId, previousRole),
    );
    if (result?.ok && next) {
      this.productHeadForm.reset({ newHolderId: '', previousRole: 'product-manager' });
      this.showNotice(
        `${next.displayName} is now the Product Head.` +
          (previous ? ` ${previous.displayName} is now ${ROLE_LABELS[previousRole]}.` : ''),
      );
    }
  }

  async add() {
    const values = this.addForm.getRawValue();
    const draft = isProductStaff(values.role) ? { ...values, access: this.addAccess() } : values;
    const result = await this.run(() => this.accounts.add(draft));
    if (result?.ok) {
      const role = this.roleOptions()[0]?.value ?? 'product-manager';
      this.addForm.reset({
        username: '',
        displayName: '',
        password: '',
        role: this.roleOptions().some((r) => r.value === 'product-manager')
          ? 'product-manager'
          : role,
      });
      this.addAccess.set(NO_ACCESS);
      this.showNotice(`Account ${values.username.trim()} added for ${values.displayName.trim()}.`);
    }
  }

  private async run(action: () => Promise<Result<UserAccount[]>>) {
    if (this.busy()) return undefined;
    this.busy.set(true);
    try {
      const result = await action();
      if (!result.ok) this.showError(result.error);
      return result;
    } finally {
      this.busy.set(false);
    }
  }

  private showNotice(message: string) {
    this.error.set('');
    this.notice.set(message);
  }

  private showError(message: string): undefined {
    this.notice.set('');
    this.error.set(message);
    return undefined;
  }
}

import { Component, computed, HostListener, inject, signal } from '@angular/core';
import { A11yModule } from '@angular/cdk/a11y';
import { DatePipe } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { AuthService } from '../../core/auth.service';
import { PricingWorkspaceService } from '../../features/price-books/pricing-workspace.service';
import { UserAccountsService } from '../../core/user-accounts.service';
import {
  describeAccess,
  NO_ACCESS,
  PriceAccess,
} from '../../../../../shared/price-books/price-access';
import { Result } from '../../../../../shared/domain/result';
import {
  AssignableRole,
  isProductStaff,
  Role,
  ROLE_LABELS,
} from '../../../../../shared/domain/roles';
import {
  accountStatus,
  assignableRoles,
  UserAccount,
} from '../../../../../shared/domain/user-accounts';
import { AccessPickerComponent } from './access-picker.component';

type Dialog =
  | { kind: 'access'; user: UserAccount }
  | { kind: 'name'; user: UserAccount }
  | { kind: 'password'; user: UserAccount };

@Component({
  selector: 'app-users',
  standalone: true,
  imports: [
    A11yModule,
    DatePipe,
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    AccessPickerComponent,
  ],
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
  readonly roleLabels = ROLE_LABELS;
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

  readonly dialog = signal<Dialog | null>(null);
  readonly dialogAccess = signal<PriceAccess>(NO_ACCESS);
  /** The access the dialog opened with, sent so a newer change elsewhere refuses the save. */
  private dialogExpected: PriceAccess = NO_ACCESS;
  /** Gives the dialog's form ngSubmit; its fields are the standalone controls below. */
  readonly dialogForm = new FormGroup({});
  readonly dialogName = new FormControl('', { nonNullable: true });
  readonly dialogPassword = new FormControl('', { nonNullable: true });

  constructor() {
    void this.accounts.load().then((result) => {
      if (!result.ok) this.showError(result.error);
    });
    void this.workspace.reload();
    this.addForm.controls.role.valueChanges.subscribe((role) => this.addRole.set(role));
  }

  status(user: UserAccount): string {
    return { active: 'Active', inactive: 'Inactive', resigned: 'Resigned' }[accountStatus(user)];
  }

  accessText(user: UserAccount): string {
    if (isProductStaff(user.role)) return describeAccess(user.access);
    return user.role === 'admin' || user.role === 'product-head' ? 'All price books' : '—';
  }

  /** The role select is offered when the account's role is one this person may hand out. */
  canChangeRole(user: UserAccount): boolean {
    return !user.resignedAt && this.roleOptions().some((r) => r.value === user.role);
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

  async changeRole(user: UserAccount, event: Event) {
    const select = event.target as HTMLSelectElement;
    const result = await this.run(() => this.accounts.changeRole(user.id, select.value as Role));
    if (result?.ok) this.showNotice(`Role updated for ${user.displayName}.`);
    else select.value = user.role;
  }

  async toggleActive(user: UserAccount) {
    const active = !user.active;
    const result = await this.run(() => this.accounts.setActive(user.id, active));
    if (result?.ok) this.showNotice(`${user.displayName} ${active ? 'activated' : 'deactivated'}.`);
  }

  async resign(user: UserAccount) {
    if (
      !confirm(
        `Mark ${user.displayName} (${user.username}) as Resigned? They can no longer sign in and ` +
          'lose their price book access. This is permanent: if they come back, create a new ' +
          'account for them. Their name and activity stay.',
      )
    )
      return;
    const result = await this.run(() => this.accounts.resign(user.id));
    if (result?.ok) this.showNotice(`${user.displayName} is marked Resigned.`);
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

  /**
   * Opens Access with the account as stored now: grants change outside this page too (a Product
   * Manager's new book joins their access), so the list on screen may be out of date.
   */
  async openAccess(user: UserAccount) {
    this.error.set('');
    const result = await this.run(() => this.accounts.load());
    if (!result?.ok) return;
    const fresh = result.value.find((u) => u.id === user.id);
    if (!fresh || fresh.resignedAt) return;
    this.dialogExpected = fresh.access ?? NO_ACCESS;
    this.dialogAccess.set(this.dialogExpected);
    this.dialog.set({ kind: 'access', user: fresh });
  }

  openRename(user: UserAccount) {
    this.error.set('');
    this.dialogName.setValue(user.displayName);
    this.dialog.set({ kind: 'name', user });
  }

  openPassword(user: UserAccount) {
    this.error.set('');
    this.dialogPassword.setValue('');
    this.dialog.set({ kind: 'password', user });
  }

  @HostListener('document:keydown.escape')
  closeDialog() {
    this.dialog.set(null);
  }

  async saveDialog() {
    const dialog = this.dialog();
    if (!dialog) return;
    const { user } = dialog;
    const result = await this.run(() => {
      if (dialog.kind === 'access')
        return this.accounts.setAccess(user.id, this.dialogAccess(), this.dialogExpected);
      if (dialog.kind === 'name') return this.accounts.rename(user.id, this.dialogName.value);
      return this.accounts.resetPassword(user.id, this.dialogPassword.value);
    });
    if (!result?.ok) return;
    this.dialog.set(null);
    const updated = result.value.find((u) => u.id === user.id);
    this.showNotice(
      dialog.kind === 'access'
        ? `Access for ${user.displayName}: ${describeAccess(updated?.access ?? null)}.`
        : dialog.kind === 'name'
          ? `${user.username} is now named ${updated?.displayName ?? this.dialogName.value.trim()}.`
          : `Password reset for ${user.displayName}. They must sign in again with the new password.`,
    );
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

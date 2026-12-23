import {
  ChangeDetectionStrategy,
  Component,
  computed,
  HostListener,
  inject,
  signal,
} from '@angular/core';
import { A11yModule } from '@angular/cdk/a11y';
import { DatePipe } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { AuthService } from '../../core/auth.service';
import { PricingWorkspaceService } from '../price-books/pricing-workspace.service';
import { UserAccountsService } from './user-accounts.service';
import {
  describeAccess,
  NO_ACCESS,
  PriceAccess,
} from '../../../../../shared/price-books/price-access';
import { Result } from '../../../../../shared/common/result';
import { isProductStaff, Role, ROLE_LABELS } from '../../../../../shared/accounts/roles';
import {
  accountStatus,
  assignableRoles,
  canChangeOwnPassword,
  UserAccount,
} from '../../../../../shared/accounts/user-accounts';
import { AccessPickerComponent } from './access-picker.component';

type Dialog =
  | { kind: 'access'; user: UserAccount }
  | { kind: 'name'; user: UserAccount }
  | { kind: 'username'; user: UserAccount }
  | { kind: 'password'; user: UserAccount }
  | { kind: 'own-password'; user: UserAccount };

/** Every account the signed-in role manages, with what can be done to each. */
@Component({
  selector: 'app-accounts',
  standalone: true,
  imports: [
    A11yModule,
    DatePipe,
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    AccessPickerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './accounts.component.html',
})
export class AccountsComponent {
  private readonly accounts = inject(UserAccountsService);
  private readonly auth = inject(AuthService);
  private readonly workspace = inject(PricingWorkspaceService);
  readonly users = this.accounts.users;
  /** Every price book, to grant from (Admins and the Product Head see them all). */
  readonly books = this.workspace.books;
  readonly currentUserId = computed(() => this.auth.currentUser()?.id ?? null);
  readonly myRole = computed<Role | null>(() => this.auth.role());
  /** An Admin changes their own password here; everyone else's is set for them. */
  readonly canChangeOwnPassword = computed(() => {
    const me = this.auth.currentUser();
    return !!me && canChangeOwnPassword(me);
  });
  readonly roleLabels = ROLE_LABELS;
  readonly isStaff = isProductStaff;
  readonly roleOptions = computed(() => {
    const role = this.myRole();
    return (role ? assignableRoles(role) : []).map((value) => ({
      value,
      label: ROLE_LABELS[value],
    }));
  });
  readonly notice = signal('');
  readonly error = signal('');
  /** True while a change is being saved, so double clicks send one request. */
  readonly busy = signal(false);

  readonly dialog = signal<Dialog | null>(null);
  readonly dialogAccess = signal<PriceAccess>(NO_ACCESS);
  /** The access the dialog opened with, sent so a newer change elsewhere refuses the save. */
  private dialogExpected: PriceAccess = NO_ACCESS;
  /** Gives the dialog's form ngSubmit; its fields are the standalone controls below. */
  readonly dialogForm = new FormGroup({});
  readonly dialogName = new FormControl('', { nonNullable: true });
  readonly dialogPassword = new FormControl('', { nonNullable: true });
  readonly dialogUsername = new FormControl('', { nonNullable: true });
  readonly dialogCurrentPassword = new FormControl('', { nonNullable: true });
  readonly dialogNewPasswordAgain = new FormControl('', { nonNullable: true });

  constructor() {
    void this.accounts.load().then((result) => {
      if (!result.ok) this.showError(result.error);
    });
    void this.workspace.reload();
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

  openUsername(user: UserAccount) {
    this.error.set('');
    this.dialogUsername.setValue(user.username);
    this.dialog.set({ kind: 'username', user });
  }

  openPassword(user: UserAccount) {
    this.error.set('');
    this.dialogPassword.setValue('');
    this.dialog.set({ kind: 'password', user });
  }

  /** The signed-in Admin's own password: the current one, then the new one twice. */
  openOwnPassword(user: UserAccount) {
    this.error.set('');
    this.dialogCurrentPassword.setValue('');
    this.dialogPassword.setValue('');
    this.dialogNewPasswordAgain.setValue('');
    this.dialog.set({ kind: 'own-password', user });
  }

  @HostListener('document:keydown.escape')
  closeDialog() {
    this.dialog.set(null);
  }

  async saveDialog() {
    const dialog = this.dialog();
    if (!dialog) return;
    const { user } = dialog;
    if (
      dialog.kind === 'own-password' &&
      this.dialogPassword.value !== this.dialogNewPasswordAgain.value
    ) {
      this.showError('The new passwords do not match.');
      return;
    }
    const result = await this.run(() => {
      if (dialog.kind === 'access')
        return this.accounts.setAccess(user.id, this.dialogAccess(), this.dialogExpected);
      if (dialog.kind === 'name') return this.accounts.rename(user.id, this.dialogName.value);
      if (dialog.kind === 'username')
        return this.accounts.changeUsername(user.id, this.dialogUsername.value);
      if (dialog.kind === 'own-password')
        return this.accounts.changeOwnPassword(
          this.dialogCurrentPassword.value,
          this.dialogPassword.value,
        );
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
          : dialog.kind === 'username'
            ? `${user.displayName} now signs in as ${updated?.username ?? this.dialogUsername.value.trim()}.`
            : dialog.kind === 'own-password'
              ? 'Your password is changed. Other sessions are signed out.'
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

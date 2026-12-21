import { HttpClient } from '@angular/common/http';
import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { firstValueFrom, Observable } from 'rxjs';
import type {
  ChangeOwnPasswordRequest,
  ChangeOwnPasswordResponse,
  ChangeRoleRequest,
  ChangeUsernameRequest,
  RenameRequest,
  ResetPasswordRequest,
  SetAccessRequest,
  SetActiveRequest,
  TransferAccountingHeadRequest,
  TransferProductHeadRequest,
} from '../../../../../shared/accounts/api';
import type { PriceAccess } from '../../../../../shared/price-books/price-access';
import { Result } from '../../../../../shared/common/result';
import { AssignableRole, Role } from '../../../../../shared/accounts/roles';
import {
  accountingHead,
  NewUserDraft,
  productHead,
  UserAccount,
} from '../../../../../shared/accounts/user-accounts';
import { apiResult } from '../../core/api-result';
import { AuthService } from '../../core/auth.service';

const userUrl = (id: string, action: string) => `/api/users/${encodeURIComponent(id)}/${action}`;

/**
 * The user accounts the signed-in person manages, as stored by the API: every account for an
 * Admin, Product Managers and Product Assistants for the Product Head. Empty when signed out.
 */
@Injectable({ providedIn: 'root' })
export class UserAccountsService {
  private readonly http = inject(HttpClient);
  private readonly store = signal<readonly UserAccount[]>([]);
  readonly users = this.store.asReadonly();
  readonly accountingHead = computed(() => accountingHead(this.store()));
  readonly productHead = computed(() => productHead(this.store()));

  private readonly auth = inject(AuthService);

  constructor() {
    effect(() => {
      if (!this.auth.currentUser()) this.store.set([]);
    });
  }

  load(): Promise<Result<UserAccount[]>> {
    return this.settle(this.http.get<UserAccount[]>('/api/users'));
  }

  add(draft: NewUserDraft): Promise<Result<UserAccount[]>> {
    return this.settle(this.http.post<UserAccount[]>('/api/users', draft));
  }

  changeRole(targetId: string, role: Role): Promise<Result<UserAccount[]>> {
    const body: ChangeRoleRequest = { role };
    return this.settle(this.http.patch<UserAccount[]>(userUrl(targetId, 'role'), body));
  }

  transferAccountingHead(
    newHolderId: string,
    previousHolderRole: AssignableRole,
  ): Promise<Result<UserAccount[]>> {
    const body: TransferAccountingHeadRequest = { newHolderId, previousHolderRole };
    return this.settle(this.http.post<UserAccount[]>('/api/users/accounting-head', body));
  }

  transferProductHead(
    newHolderId: string,
    previousHolderRole: AssignableRole,
  ): Promise<Result<UserAccount[]>> {
    const body: TransferProductHeadRequest = { newHolderId, previousHolderRole };
    return this.settle(this.http.post<UserAccount[]>('/api/users/product-head', body));
  }

  setActive(targetId: string, active: boolean): Promise<Result<UserAccount[]>> {
    const body: SetActiveRequest = { active };
    return this.settle(this.http.patch<UserAccount[]>(userUrl(targetId, 'active'), body));
  }

  rename(targetId: string, displayName: string): Promise<Result<UserAccount[]>> {
    const body: RenameRequest = { displayName };
    return this.settle(this.http.patch<UserAccount[]>(userUrl(targetId, 'name'), body));
  }

  changeUsername(targetId: string, username: string): Promise<Result<UserAccount[]>> {
    const body: ChangeUsernameRequest = { username };
    return this.settle(this.http.patch<UserAccount[]>(userUrl(targetId, 'username'), body));
  }

  /** An Admin's own password; keeps the token the API issues, so this tab stays signed in. */
  async changeOwnPassword(
    currentPassword: string,
    newPassword: string,
  ): Promise<Result<UserAccount[]>> {
    const body: ChangeOwnPasswordRequest = { currentPassword, newPassword };
    const result = await apiResult(
      firstValueFrom(this.http.post<ChangeOwnPasswordResponse>('/api/users/me/password', body)),
    );
    if (!result.ok) return result;
    this.auth.replaceToken(result.value.token);
    this.keep(result.value.accounts);
    return { ok: true, value: result.value.accounts };
  }

  resetPassword(targetId: string, password: string): Promise<Result<UserAccount[]>> {
    const body: ResetPasswordRequest = { password };
    return this.settle(this.http.post<UserAccount[]>(userUrl(targetId, 'password'), body));
  }

  resign(targetId: string): Promise<Result<UserAccount[]>> {
    return this.settle(this.http.post<UserAccount[]>(userUrl(targetId, 'resign'), {}));
  }

  /** `expected` is the access the editor started from; the API refuses the save if it changed. */
  setAccess(
    targetId: string,
    access: PriceAccess,
    expected: PriceAccess,
  ): Promise<Result<UserAccount[]>> {
    const body: SetAccessRequest = { ...access, expected };
    return this.settle(this.http.put<UserAccount[]>(userUrl(targetId, 'access'), body));
  }

  private async settle(request: Observable<UserAccount[]>): Promise<Result<UserAccount[]>> {
    const result = await apiResult(firstValueFrom(request));
    if (result.ok) this.keep(result.value);
    return result;
  }

  /** Stores the list, and the signed-in account's own row, so the header follows its changes. */
  private keep(users: UserAccount[]): void {
    this.store.set(users);
    const me = this.auth.currentUser();
    const mine = me && users.find((u) => u.id === me.id);
    if (mine) this.auth.updateUser(mine);
  }
}

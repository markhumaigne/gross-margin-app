import type { PriceAccess } from '../price-books/price-access';
import type { AssignableRole, Role } from './roles';
import type { UserAccount } from './user-accounts';

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  user: UserAccount;
}

export interface ChangeRoleRequest {
  role: Role;
}

export interface SetActiveRequest {
  active: boolean;
}

export interface TransferAccountingHeadRequest {
  newHolderId: string;
  previousHolderRole: AssignableRole;
}

export type TransferProductHeadRequest = TransferAccountingHeadRequest;

export interface RenameRequest {
  displayName: string;
}

export interface ResetPasswordRequest {
  password: string;
}

export interface ChangeUsernameRequest {
  username: string;
}

/** An Admin changing their own password: the current one first. */
export interface ChangeOwnPasswordRequest {
  currentPassword: string;
  newPassword: string;
}

/** A token issued after the change, so the tab that made it stays signed in. */
export interface ChangeOwnPasswordResponse {
  token: string;
  accounts: UserAccount[];
}

export interface SetAccessRequest extends PriceAccess {
  /** The access the editor started from; a different stored access refuses the save (409). */
  expected?: PriceAccess;
}

/** The part of the browser's sessionStorage the sign-in token needs. */
export type TokenStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const KEY = 'ledger.token';

/**
 * Keeps the sign-in token in this tab's storage, so a refresh does not sign the user out, while
 * closing the tab still does. When the browser blocks site data, nothing is kept: signing in and
 * out still work, and a refresh signs the user out.
 */
export class SavedToken {
  /** `storage` is read on each use: touching sessionStorage throws when site data is blocked. */
  constructor(private readonly storage: () => TokenStorage) {}

  read(): string | null {
    try {
      return this.storage().getItem(KEY);
    } catch {
      return null;
    }
  }

  save(token: string): void {
    try {
      this.storage().setItem(KEY, token);
    } catch {
      // Blocked: the session lasts until the page is refreshed.
    }
  }

  clear(): void {
    try {
      this.storage().removeItem(KEY);
    } catch {
      // Blocked: nothing was saved.
    }
  }
}

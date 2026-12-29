import { computed, inject, Injectable, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import type { LoginRequest, LoginResponse } from '../../../../shared/accounts/api';
import { Result } from '../../../../shared/common/result';
import { hasPermission, Permission } from '../../../../shared/accounts/roles';
import { UserAccount } from '../../../../shared/accounts/user-accounts';
import { apiResult } from './api-result';
import { KeepAliveRouteReuseStrategy } from './keep-alive-route-reuse.strategy';
import { LeftPage } from './left-page';
import { SavedToken } from './saved-token';

export const LOGOUT_URL = '/api/auth/logout';
export const ME_URL = '/api/auth/me';

/**
 * Signs in through the API. The token is kept in this tab's sessionStorage, so a refresh keeps
 * the user signed in (restore() runs before the first page opens); signing out or closing the
 * tab ends the session.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly keptPages = inject(KeepAliveRouteReuseStrategy);
  private readonly saved = new SavedToken(() => sessionStorage);
  private readonly leftPage = new LeftPage(() => sessionStorage);
  private token: string | null = this.saved.read();
  private readonly user = signal<UserAccount | null>(null);

  readonly currentUser = this.user.asReadonly();
  readonly role = computed(() => this.user()?.role ?? null);

  accessToken(): string | null {
    return this.token;
  }

  async login(username: string, password: string): Promise<Result<UserAccount>> {
    const body: LoginRequest = { username, password };
    const result = await apiResult(
      firstValueFrom(this.http.post<LoginResponse>('/api/auth/login', body)),
    );
    if (!result.ok) return result;
    this.keptPages.clear();
    this.token = result.value.token;
    this.saved.save(this.token);
    this.leftPage.signedIn(result.value.user.id);
    this.user.set(result.value.user);
    return { ok: true, value: result.value.user };
  }

  /**
   * After a refresh: signs back in with the saved token. Runs before the first page opens, so the
   * guards see the user, or send a token the server refuses (expired, password reset, account
   * deactivated) to the sign-in page with the page to return to.
   */
  async restore(): Promise<void> {
    if (!this.token || this.user()) return;
    try {
      const user = await firstValueFrom(this.http.get<UserAccount>(ME_URL));
      this.leftPage.signedIn(user.id);
      this.user.set(user);
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 401) this.logout();
      // Otherwise the API could not answer: this load starts signed out, the next refresh retries.
      else this.leftPage.ended(currentPage());
    }
  }

  /** Whether another person's session ended on this page, so the signed-in one never asked for it. */
  isSomeoneElsesPage(url: string): boolean {
    const user = this.user();
    return !!user && this.leftPage.isSomeoneElses(url, user.id);
  }

  /**
   * Shows the signed-in account as stored now (after its own name or username changed). An
   * unchanged copy is ignored: whatever follows the signed-in user (the price book workspace
   * starts over on every change) must not react to each list the Accounts page loads.
   */
  updateUser(account: UserAccount): void {
    const current = this.user();
    if (current?.id === account.id && !sameAccount(current, account)) this.user.set(account);
  }

  /** Keeps a token the server issued to this tab (after the account's own password changed). */
  replaceToken(token: string): void {
    this.token = token;
    this.saved.save(token);
  }

  /** Ends the session in this browser only (e.g. after the server refused the token). */
  logout(): void {
    // Requests refused after the first one come too late: the page is the sign-in page by then.
    if (this.token) this.leftPage.ended(currentPage());
    this.token = null;
    this.saved.clear();
    this.user.set(null);
  }

  /**
   * Signs out: the server logs the sign-out, then the session ends here. The session ends even
   * when the server can't be reached, so signing out always works.
   */
  async signOut(): Promise<void> {
    const token = this.token;
    this.logout();
    if (!token) return;
    try {
      await firstValueFrom(
        this.http.post(LOGOUT_URL, null, { headers: { Authorization: 'Bearer ' + token } }),
      );
    } catch {
      // Already signed out here; the token expires on its own.
    }
  }

  /** Discards pages kept alive for the signed-out session (call after leaving the shell). */
  discardKeptPages(): void {
    this.keptPages.clear();
  }

  can(permission: Permission): boolean {
    return hasPermission(this.role(), permission);
  }
}

/** The address in the browser, without the site: the page a session is on. */
const currentPage = (): string => location.pathname + location.search;

/** Whether two copies of an account show the same thing. */
function sameAccount(a: UserAccount, b: UserAccount): boolean {
  return (
    a.username === b.username &&
    a.displayName === b.displayName &&
    a.role === b.role &&
    a.active === b.active &&
    a.resignedAt === b.resignedAt &&
    JSON.stringify(a.access) === JSON.stringify(b.access)
  );
}

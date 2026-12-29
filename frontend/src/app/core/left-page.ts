import type { TokenStorage } from './saved-token';

const KEY = 'ledger.left-page';

/** The account last signed in on this tab, and the page a session last ended on, and whose. */
interface Kept {
  account?: string;
  left?: { account: string; page: string };
}

/** The page of an address: without the #fragment, and the same however it is encoded. */
function pageOf(url: string): string {
  const page = url.split('#')[0];
  try {
    return decodeURIComponent(page);
  } catch {
    return page;
  }
}

/**
 * Remembers whose session ended on which page of this tab. Signing in returns to the page the
 * session ended on, but only the same person: a price book someone else had open could be outside
 * the next person's access, and opening it would be logged as their attempt.
 */
export class LeftPage {
  private kept: Kept;

  /** `storage` is read on each use: touching sessionStorage throws when site data is blocked. */
  constructor(private readonly storage: () => TokenStorage) {
    this.kept = this.read();
  }

  signedIn(account: string): void {
    this.keep({ ...this.kept, account });
  }

  /** The session of whoever signed in last ended on this page. */
  ended(url: string): void {
    const { account } = this.kept;
    if (account) this.keep({ account, left: { account, page: pageOf(url) } });
  }

  isSomeoneElses(url: string, account: string): boolean {
    const { left } = this.kept;
    return !!left && left.account !== account && left.page === pageOf(url);
  }

  private keep(kept: Kept): void {
    this.kept = kept;
    try {
      this.storage().setItem(KEY, JSON.stringify(kept));
    } catch {
      // Blocked: remembered until the page is refreshed.
    }
  }

  private read(): Kept {
    try {
      return (JSON.parse(this.storage().getItem(KEY) ?? '{}') as Kept | null) ?? {};
    } catch {
      return {};
    }
  }
}

import { Injectable } from '@nestjs/common';

/** 5 failed sign-ins within 15 minutes pause that username for 15 minutes. */
export const SIGN_IN_LIMIT = {
  failures: 5,
  windowMs: 15 * 60_000,
  cooldownMs: 15 * 60_000,
  /** Usernames tracked at once; the least recently tried are dropped first. */
  maxKeys: 10_000,
  /** Real usernames have at most 32 characters; longer input is clipped. */
  keyLength: 100,
} as const;

/** The username as sign-in matches it: trimmed and without regard to case. */
export const signInKey = (username: string): string =>
  username.trim().toLowerCase().slice(0, SIGN_IN_LIMIT.keyLength);

interface Count {
  /** When each counted failure happened (ms). */
  failures: number[];
  /** When the cooldown ends (ms); 0 when there is none. */
  until: number;
}

/**
 * Counts failed sign-ins per username, in this process's memory (the app runs one API process; a
 * restart clears the counts). Unknown usernames are counted the same way, so a cooldown never shows
 * whether an account exists. Nothing here keys on the network address.
 */
@Injectable()
export class SignInLimiter {
  /** The clock; tests replace it. */
  now: () => number = Date.now;
  private readonly counts = new Map<string, Count>();

  /** Usernames currently tracked. */
  get size(): number {
    return this.counts.size;
  }

  /**
   * Whole seconds (rounded up) until this username may try again; 0 when it may try now. A cooldown
   * that has ended is forgotten, so the next attempt starts a fresh count.
   */
  retryAfter(username: string): number {
    const key = signInKey(username);
    const count = this.counts.get(key);
    if (!count?.until) return 0;
    const left = count.until - this.now();
    if (left > 0) return Math.ceil(left / 1000);
    this.counts.delete(key);
    return 0;
  }

  /**
   * Counts one failed attempt. Sign-in calls it before checking the password and `succeeded`
   * afterwards when the password was right, so attempts sent in parallel cannot slip past the
   * limit. The failure that reaches the limit starts the cooldown; attempts during it are ignored.
   */
  failed(username: string): void {
    if (this.retryAfter(username) > 0) return;
    const key = signInKey(username);
    const now = this.now();
    const failures = (this.counts.get(key)?.failures ?? []).filter(
      (at) => now - at < SIGN_IN_LIMIT.windowMs,
    );
    failures.push(now);
    const count: Count =
      failures.length >= SIGN_IN_LIMIT.failures
        ? { failures: [], until: now + SIGN_IN_LIMIT.cooldownMs }
        : { failures, until: 0 };
    // Re-inserted, so the map stays ordered from least to most recently tried.
    this.counts.delete(key);
    this.counts.set(key, count);
    this.trim(now);
  }

  /** Forgets this username's failures and any cooldown. */
  succeeded(username: string): void {
    this.counts.delete(signInKey(username));
  }

  /** Over the cap: drops counts with nothing left to remember, then the least recently tried. */
  private trim(now: number): void {
    if (this.counts.size <= SIGN_IN_LIMIT.maxKeys) return;
    for (const [key, count] of this.counts) {
      const live =
        count.until > now || count.failures.some((at) => now - at < SIGN_IN_LIMIT.windowMs);
      if (!live) this.counts.delete(key);
    }
    for (const key of this.counts.keys()) {
      if (this.counts.size <= SIGN_IN_LIMIT.maxKeys) break;
      this.counts.delete(key);
    }
  }
}

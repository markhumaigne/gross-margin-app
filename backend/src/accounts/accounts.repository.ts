import { Injectable } from '@nestjs/common';
import type { UserAccount } from '../../../shared/accounts/user-accounts';
import { Db, PrismaService } from '../database/prisma.service';
import { USER_INCLUDE, userFromRow } from '../database/mappers';
import { planUserWrites } from './user-writes';

/** Escapes the characters ILIKE treats as pattern syntax, so a value matches only itself. */
export const escapeLike = (value: string): string => value.replace(/[\\%_]/g, '\\$&');

@Injectable()
export class AccountsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string, db: Db = this.prisma): Promise<UserAccount | null> {
    const row = await db.user.findUnique({ where: { id }, include: USER_INCLUDE });
    return row ? userFromRow(row) : null;
  }

  /** Username is trimmed and matched without regard to case. */
  async findForSignIn(
    username: string,
  ): Promise<{ account: UserAccount; passwordHash: string } | null> {
    const wanted = username.trim().toLowerCase();
    // Insensitive equality is an ILIKE, so the pattern is escaped; the check below is exact.
    const row = await this.prisma.user.findFirst({
      where: { username: { equals: escapeLike(wanted), mode: 'insensitive' } },
      include: USER_INCLUDE,
    });
    return row && row.username.toLowerCase() === wanted
      ? { account: userFromRow(row), passwordHash: row.passwordHash }
      : null;
  }

  /** Ordered by the number in `u-N`, so the list stays stable as accounts are added. */
  async list(db: Db = this.prisma): Promise<UserAccount[]> {
    const rows = await db.user.findMany({ include: USER_INCLUDE });
    const number = (id: string) => Number(id.replace(/^u-/, '')) || 0;
    return rows
      .sort((a, b) => number(a.id) - number(b.id) || a.id.localeCompare(b.id))
      .map(userFromRow);
  }

  /** The account and when its password was last reset, for checking a session token. */
  async findForSession(
    id: string,
  ): Promise<{ account: UserAccount; passwordChangedAt: Date | null } | null> {
    const row = await this.prisma.user.findUnique({ where: { id }, include: USER_INCLUDE });
    return row ? { account: userFromRow(row), passwordChangedAt: row.passwordChangedAt } : null;
  }

  /** Gives one account access to one price book (kept if it already had it). */
  async addBookGrant(db: Db, userId: string, priceBookId: string): Promise<void> {
    await db.priceBookGrant.upsert({
      where: { userId_priceBookId: { userId, priceBookId } },
      create: { userId, priceBookId },
      update: {},
    });
  }

  /**
   * Writes demotions, then updates, then inserts (the one-holder indexes of the two heads need that
   * order), then rewrites the grants of every account whose access changed. A password reset
   * stores the new hash and the time, which ends sessions started before it.
   */
  async apply(
    db: Db,
    before: readonly UserAccount[],
    after: readonly UserAccount[],
    options: { newPasswordHash?: string; passwordReset?: { id: string; hash: string } } = {},
  ): Promise<void> {
    const { demotions, updates, inserts, access } = planUserWrites(before, after);
    for (const u of [...demotions, ...updates])
      await db.user.update({
        where: { id: u.id },
        data: {
          username: u.username,
          displayName: u.displayName,
          role: u.role,
          active: u.active,
          resignedAt: u.resignedAt ? new Date(u.resignedAt) : null,
        },
      });
    for (const u of inserts) {
      if (!options.newPasswordHash) throw new Error('A new account needs a password hash.');
      await db.user.create({
        data: {
          id: u.id,
          username: u.username,
          displayName: u.displayName,
          role: u.role,
          active: u.active,
          passwordHash: options.newPasswordHash,
        },
      });
    }
    for (const u of access) {
      await db.priceTypeGrant.deleteMany({ where: { userId: u.id } });
      await db.priceBookGrant.deleteMany({ where: { userId: u.id } });
      await db.priceTypeGrant.createMany({
        data: (u.access?.types ?? []).map((priceType) => ({ userId: u.id, priceType })),
      });
      await db.priceBookGrant.createMany({
        data: (u.access?.priceIds ?? []).map((priceBookId) => ({ userId: u.id, priceBookId })),
      });
    }
    if (options.passwordReset)
      await db.user.update({
        where: { id: options.passwordReset.id },
        data: { passwordHash: options.passwordReset.hash, passwordChangedAt: new Date() },
      });
  }
}

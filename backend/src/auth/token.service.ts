import { Injectable } from '@nestjs/common';
import jwt from 'jsonwebtoken';

const EXPIRY = '12h';

/** A verified token: whose it is and when it was issued (ms since the epoch). */
export interface Session {
  userId: string;
  issuedAt: number;
}

/**
 * Signs and verifies session tokens: HS256, `sub` = user id, `ims` = issue time in milliseconds
 * (JWT `iat` has whole seconds only, too coarse to compare with a password reset), secret only
 * from AUTH_SECRET.
 */
@Injectable()
export class TokenService {
  private secret(): string {
    const secret = process.env['AUTH_SECRET'] ?? '';
    if (secret.length < 32) throw new Error('AUTH_SECRET must be at least 32 characters.');
    return secret;
  }

  sign(userId: string): string {
    return jwt.sign({ ims: Date.now() }, this.secret(), {
      algorithm: 'HS256',
      subject: userId,
      expiresIn: EXPIRY,
    });
  }

  /** Whose token it is and when it was issued, or null when it is invalid, expired or forged. */
  verify(token: string): Session | null {
    try {
      const payload = jwt.verify(token, this.secret(), { algorithms: ['HS256'] });
      if (typeof payload !== 'object' || typeof payload.sub !== 'string') return null;
      const issuedAt =
        typeof payload['ims'] === 'number' ? payload['ims'] : (payload.iat ?? 0) * 1000;
      return { userId: payload.sub, issuedAt };
    } catch {
      return null;
    }
  }
}

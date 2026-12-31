import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { User } from '@prisma/client';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { errors } from '../errors.js';

interface TokenPayload {
  sub: string;
  ver: number;
}

// Compared against when the email is unknown, so response time doesn't reveal whether it exists (AUTH-5).
const DUMMY_HASH = bcrypt.hashSync('dummy-password-1', 10);

export const hashPassword = (pw: string) => bcrypt.hash(pw, config.bcryptRounds);

export function signToken(user: Pick<User, 'id' | 'tokenVersion'>): string {
  const payload: TokenPayload = { sub: user.id, ver: user.tokenVersion };
  return jwt.sign(payload, config.jwtSecret, { algorithm: 'HS256', expiresIn: config.jwtTtlSeconds });
}

export function verifyToken(token: string): TokenPayload | null {
  try {
    const decoded = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    if (typeof decoded === 'string') return null;
    const { sub, ver, iat, exp } = decoded as jwt.JwtPayload & Partial<TokenPayload>;
    // jsonwebtoken accepts a token with no exp, or with any lifetime its signer chose (AUTH-7).
    if (typeof iat !== 'number' || typeof exp !== 'number' || exp - iat > config.jwtTtlSeconds) return null;
    if (typeof sub !== 'string' || typeof ver !== 'number') return null;
    return { sub, ver };
  } catch {
    return null;
  }
}

export function publicUser(user: User) {
  return { id: user.id, email: user.email, displayName: user.displayName, createdAt: user.createdAt };
}

/**
 * Checks a password and enforces the lockout policy (AUTH-6, SET-4).
 * Throws ACCOUNT_LOCKED or INVALID_CREDENTIALS; returns the refreshed user on success.
 */
export async function checkPasswordWithLockout(user: User | null, password: string): Promise<User> {
  if (!user) {
    await bcrypt.compare(password, DUMMY_HASH);
    throw errors.invalidCredentials();
  }
  const now = new Date();
  if (user.lockedUntil && user.lockedUntil > now) throw errors.locked(user.lockedUntil);

  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) {
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { failedLogins: { increment: 1 } },
    });
    if (updated.failedLogins >= config.maxFailedLogins) {
      const lockedUntil = new Date(now.getTime() + config.lockMinutes * 60_000);
      await prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil } });
      throw errors.locked(lockedUntil);
    }
    throw errors.invalidCredentials();
  }

  if (user.failedLogins !== 0 || user.lockedUntil) {
    return prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } });
  }
  return user;
}

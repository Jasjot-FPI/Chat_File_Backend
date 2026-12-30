import { createHmac, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env.js';

const accessTokenLifetime = '15m';
const passwordResetLifetimeSeconds = 10 * 60;
export const refreshTokenLifetimeMs = 30 * 24 * 60 * 60 * 1000;

export function createAccessToken(user: { id: string }): string {
  return jwt.sign({}, env.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    subject: user.id,
    issuer: 'chat-files-api',
    audience: 'chat-files-web',
    expiresIn: accessTokenLifetime,
  });
}

export function verifyAccessToken(token: string): { userId: string } {
  const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
    algorithms: ['HS256'],
    issuer: 'chat-files-api',
    audience: 'chat-files-web',
  });
  if (typeof decoded === 'string' || !decoded.sub || typeof decoded.exp !== 'number') {
    throw new Error('Invalid access token claims.');
  }
  return { userId: decoded.sub };
}

type ResettableUser = { id: string; phone: string | null; passwordHash: string };

export function hashResetCode(userId: string, code: string): string {
  return createHmac('sha256', env.JWT_REFRESH_SECRET).update(`password-reset-code|${userId}|${code}`).digest('hex');
}

/** The key depends on the phone and password, so changing either one makes earlier tokens useless. */
function passwordResetKey(user: ResettableUser): string {
  return createHmac('sha256', env.JWT_REFRESH_SECRET).update(`password-reset|${user.phone}|${user.passwordHash}`).digest('hex');
}

const passwordResetClaims = { issuer: 'chat-files-api', audience: 'chat-files-password-reset' };

export function createPasswordResetToken(user: ResettableUser): string {
  return jwt.sign({}, passwordResetKey(user), {
    ...passwordResetClaims,
    algorithm: 'HS256',
    subject: user.id,
    expiresIn: passwordResetLifetimeSeconds,
  });
}

/** Whose token this claims to be. Nothing is proven until verifyPasswordResetToken accepts it. */
export function readPasswordResetUserId(token: string): string | null {
  const claims = jwt.decode(token);
  const id = z.uuid().safeParse(typeof claims === 'object' ? claims?.sub : undefined);
  return id.success ? id.data : null;
}

export function verifyPasswordResetToken(token: string, user: ResettableUser): boolean {
  try {
    jwt.verify(token, passwordResetKey(user), { ...passwordResetClaims, algorithms: ['HS256'], subject: user.id });
    return true;
  } catch {
    return false;
  }
}

export function createRefreshToken(): string {
  return randomBytes(64).toString('base64url');
}

export function hashRefreshToken(token: string): string {
  return createHmac('sha256', env.JWT_REFRESH_SECRET).update(token).digest('hex');
}

export function refreshTokenExpiresAt(now = new Date()): Date {
  return new Date(now.getTime() + refreshTokenLifetimeMs);
}


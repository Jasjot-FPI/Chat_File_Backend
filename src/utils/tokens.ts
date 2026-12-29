import { createHmac, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

const accessTokenLifetime = '15m';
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

export function createRefreshToken(): string {
  return randomBytes(64).toString('base64url');
}

export function hashRefreshToken(token: string): string {
  return createHmac('sha256', env.JWT_REFRESH_SECRET).update(token).digest('hex');
}

export function refreshTokenExpiresAt(now = new Date()): Date {
  return new Date(now.getTime() + refreshTokenLifetimeMs);
}


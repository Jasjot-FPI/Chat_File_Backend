import { describe, expect, test } from '@jest/globals';
import jwt from 'jsonwebtoken';
import {
  createAccessToken, createRefreshToken, hashRefreshToken, refreshTokenExpiresAt, refreshTokenLifetimeMs, verifyAccessToken,
} from '../../../src/utils/tokens.js';

const secret = process.env.JWT_ACCESS_SECRET!;
const valid: jwt.SignOptions = {
  algorithm: 'HS256', subject: 'user-1', issuer: 'chat-files-api', audience: 'chat-files-web', expiresIn: '1m',
};

describe('access tokens', () => {
  test('round-trip the user id and last 15 minutes', () => {
    const token = createAccessToken({ id: 'user-1' });
    expect(verifyAccessToken(token)).toEqual({ userId: 'user-1' });
    const { exp, iat } = jwt.decode(token) as jwt.JwtPayload;
    expect(exp! - iat!).toBe(15 * 60);
  });

  test.each<[string, string, jwt.SignOptions]>([
    ['another secret', 'x'.repeat(40), valid],
    ['another algorithm', secret, { ...valid, algorithm: 'HS512' }],
    ['another issuer', secret, { ...valid, issuer: 'someone-else' }],
    ['another audience', secret, { ...valid, audience: 'someone-else' }],
    ['an expiry in the past', secret, { ...valid, expiresIn: -1 }],
  ])('reject %s', (_label, key, options) => {
    expect(() => verifyAccessToken(jwt.sign({}, key, options))).toThrow();
  });

  test('reject tokens without a subject or an expiry', () => {
    const noSubject = { ...valid };
    delete noSubject.subject;
    const noExpiry = { ...valid };
    delete noExpiry.expiresIn;
    expect(() => verifyAccessToken(jwt.sign({}, secret, noSubject))).toThrow('Invalid access token claims.');
    expect(() => verifyAccessToken(jwt.sign({}, secret, noExpiry))).toThrow('Invalid access token claims.');
    expect(() => verifyAccessToken('not-a-jwt')).toThrow();
  });
});

describe('refresh tokens', () => {
  test('are random and URL safe', () => {
    const token = createRefreshToken();
    expect(token).toMatch(/^[\w-]{86}$/);
    expect(createRefreshToken()).not.toBe(token);
  });

  test('hash to a stable value that differs from the token', () => {
    expect(hashRefreshToken('token')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRefreshToken('token')).toBe(hashRefreshToken('token'));
    expect(hashRefreshToken('token')).not.toBe(hashRefreshToken('other'));
  });

  test('expire after 30 days', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    expect(refreshTokenExpiresAt(now)).toEqual(new Date('2026-01-31T00:00:00Z'));
    expect(refreshTokenLifetimeMs).toBe(30 * 24 * 60 * 60 * 1000);
  });
});

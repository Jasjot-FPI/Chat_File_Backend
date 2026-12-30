import assert from 'node:assert/strict';
import { test } from '@jest/globals';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Role } from '@prisma/client';
import { env } from '../../../config/env.js';
import type { AuthRepository } from '../auth.model.js';
import { AuthService } from '../auth.service.js';
import { createAccessToken, hashRefreshToken, verifyAccessToken } from '../../../utils/tokens.js';

function makeUser(overrides: Partial<{
  id: string;
  isActive: boolean;
  passwordHash: string;
}> = {}) {
  return {
    id: overrides.id ?? '11111111-1111-4111-8111-111111111111',
    email: 'admin@example.test',
    displayName: 'Example Admin',
    role: Role.USER,
    isActive: overrides.isActive ?? true,
    chatEnabled: false,
    fileManagerEnabled: false,
    organizationId: '22222222-2222-4222-8222-222222222222',
    passwordHash: overrides.passwordHash ?? 'unused-hash',
    createdAt: new Date(),
    updatedAt: new Date(),
    organization: {
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Example Org',
      slug: 'example-org',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  };
}

function makeRepository(user = makeUser()) {
  const tokens = new Map<string, {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    revokedAt: Date | null;
    user: typeof user;
  }>();
  let nextId = 0;

  const repository: AuthRepository = {
    async findUserByEmail(email) {
      return email === user.email ? user as never : null;
    },
    async findRefreshToken(tokenHash) {
      return (tokens.get(tokenHash) ?? null) as never;
    },
    async createRefreshToken(userId, tokenHash, expiresAt) {
      tokens.set(tokenHash, {
        id: `refresh-${++nextId}`,
        userId,
        tokenHash,
        expiresAt,
        revokedAt: null,
        user,
      });
    },
    async rotateRefreshToken(currentId, next, now) {
      const current = [...tokens.values()].find((record) => record.id === currentId);
      if (!current || current.revokedAt || current.expiresAt <= now) return false;
      current.revokedAt = now;
      tokens.set(next.tokenHash, {
        id: `refresh-${++nextId}`,
        ...next,
        revokedAt: null,
        user,
      });
      return true;
    },
    async revokeRefreshToken(tokenHash, now) {
      const current = tokens.get(tokenHash);
      if (current && !current.revokedAt) current.revokedAt = now;
    },
  };

  return { repository, tokens };
}

test('login returns a safe user and stores only a refresh-token hash', async () => {
  const passwordHash = await bcrypt.hash('a-strong-test-password', 4);
  const { repository, tokens } = makeRepository(makeUser({ passwordHash }));
  const service = new AuthService(repository);

  const session = await service.login(' ADMIN@example.test ', 'a-strong-test-password');

  assert.equal(session.user.role, Role.USER);
  assert.equal('passwordHash' in session.user, false);
  assert.equal(tokens.has(hashRefreshToken(session.refreshToken)), true);
  assert.notEqual(hashRefreshToken(session.refreshToken), session.refreshToken);
  assert.equal(verifyAccessToken(session.accessToken).userId, session.user.id);
});

test('incorrect credentials and inactive accounts cannot log in', async () => {
  const service = new AuthService(makeRepository().repository, async () => false);
  await assert.rejects(service.login('admin@example.test', 'wrong-password'), { code: 'INVALID_CREDENTIALS' });

  const inactive = new AuthService(makeRepository(makeUser({ isActive: false })).repository);
  await assert.rejects(inactive.login('admin@example.test', 'unused-hash'), { code: 'INVALID_CREDENTIALS' });
});

test('refresh rotates the stored token and rejects replay of the old token', async () => {
  const { repository, tokens } = makeRepository();
  const service = new AuthService(repository, async () => true);
  const first = await service.login('admin@example.test', 'password');
  const second = await service.refresh(first.refreshToken);

  assert.notEqual(first.refreshToken, second.refreshToken);
  assert.equal(tokens.get(hashRefreshToken(first.refreshToken))?.revokedAt instanceof Date, true);
  assert.equal(tokens.has(hashRefreshToken(second.refreshToken)), true);
  await assert.rejects(service.refresh(first.refreshToken), { code: 'INVALID_REFRESH_TOKEN' });
});

test('logout revokes the refresh token', async () => {
  const { repository, tokens } = makeRepository();
  const service = new AuthService(repository, async () => true);
  const session = await service.login('admin@example.test', 'password');

  await service.logout(session.refreshToken);
  assert.equal(tokens.get(hashRefreshToken(session.refreshToken))?.revokedAt instanceof Date, true);
  await assert.rejects(service.refresh(session.refreshToken), { code: 'INVALID_REFRESH_TOKEN' });
});

test('expired refresh tokens cannot be used', async () => {
  const { repository, tokens } = makeRepository();
  const service = new AuthService(repository, async () => true);
  const session = await service.login('admin@example.test', 'password');
  const stored = tokens.get(hashRefreshToken(session.refreshToken));
  assert.ok(stored);
  stored.expiresAt = new Date(Date.now() - 1_000);

  await assert.rejects(service.refresh(session.refreshToken), { code: 'INVALID_REFRESH_TOKEN' });
});

test('invalid and expired access tokens are rejected', () => {
  assert.throws(() => verifyAccessToken('not-a-jwt'));
  const expired = jwt.sign({}, env.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    subject: '11111111-1111-4111-8111-111111111111',
    issuer: 'chat-files-api',
    audience: 'chat-files-web',
    expiresIn: -1,
  });
  assert.throws(() => verifyAccessToken(expired));
  assert.equal(verifyAccessToken(createAccessToken({ id: 'test-user' })).userId, 'test-user');
});

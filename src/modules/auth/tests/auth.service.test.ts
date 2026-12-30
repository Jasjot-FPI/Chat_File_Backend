import { beforeEach, describe, expect, test } from '@jest/globals';
import { PrismaAuthRepository } from '../auth.model.js';
import { AuthService, toPublicUser } from '../auth.service.js';
import { hashRefreshToken, verifyAccessToken } from '../../../utils/tokens.js';
import { prisma, resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids, principal, prismaError } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
beforeEach(resetDatabase);

const account = (overrides = {}) => ({
  ...principal(), phone: null, lastSeenAt: null, passwordHash: 'stored-hash', organizationId: ids.organization, createdAt: new Date(), updatedAt: new Date(), ...overrides,
});
const storedToken = (overrides = {}) => ({
  id: 'token-1', userId: ids.user, tokenHash: hashRefreshToken('current'), revokedAt: null,
  expiresAt: new Date(Date.now() + 60_000), user: account(), ...overrides,
});
const comparePassword = jest.fn<(plain: string, hash: string) => Promise<boolean>>();
const service = new AuthService(new PrismaAuthRepository(), comparePassword);

test('toPublicUser drops the password hash and internal fields', () => {
  expect(toPublicUser(account())).toEqual(principal());
});

describe('login', () => {
  test('normalizes the email and stores only a hash of the refresh token', async () => {
    prisma.user.findUnique.mockResolvedValue(account());
    comparePassword.mockResolvedValue(true);
    const session = await service.login('  MEMBER@example.test ', 'password');

    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { email: 'member@example.test' } });
    expect(comparePassword).toHaveBeenCalledWith('password', 'stored-hash');
    expect(verifyAccessToken(session.accessToken).userId).toBe(ids.user);
    expect(session.user).toEqual(principal());
    expect(prisma.refreshToken.create).toHaveBeenCalledWith({
      data: { userId: ids.user, tokenHash: hashRefreshToken(session.refreshToken), expiresAt: expect.any(Date) },
    });
  });

  test.each([
    ['an unknown email', null, true],
    ['a wrong password', account(), false],
    ['a deactivated account', account({ isActive: false }), true],
  ])('refuses %s with the same error', async (_label, user, matches) => {
    prisma.user.findUnique.mockResolvedValue(user);
    comparePassword.mockResolvedValue(matches);
    await expect(service.login('member@example.test', 'password')).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    // The comparison always runs, so timing does not reveal whether the account exists.
    expect(comparePassword).toHaveBeenCalledWith('password', expect.any(String));
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });
});

describe('refresh', () => {
  test('revokes the current token and stores its replacement', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(storedToken());
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    const session = await service.refresh('current');

    expect(session.refreshToken).not.toBe('current');
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'token-1', revokedAt: null, expiresAt: { gt: expect.any(Date) } }, data: { revokedAt: expect.any(Date) },
    });
    expect(prisma.refreshToken.create).toHaveBeenCalledWith({
      data: { userId: ids.user, tokenHash: hashRefreshToken(session.refreshToken), expiresAt: expect.any(Date) },
    });
  });

  test.each([
    ['unknown', null],
    ['revoked', storedToken({ revokedAt: new Date() })],
    ['expired', storedToken({ expiresAt: new Date(0) })],
    ['owned by a deactivated account', storedToken({ user: account({ isActive: false }) })],
  ])('refuses a token that is %s', async (_label, token) => {
    prisma.refreshToken.findUnique.mockResolvedValue(token);
    await expect(service.refresh('current')).rejects.toMatchObject({ status: 401, code: 'INVALID_REFRESH_TOKEN' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test('conflict: when another request rotates the token first, no replacement is issued', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(storedToken());
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.refresh('current')).rejects.toMatchObject({ status: 401, code: 'INVALID_REFRESH_TOKEN' });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  test('conflict: a token hash collision is not swallowed', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(storedToken());
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    prisma.refreshToken.create.mockRejectedValue(prismaError('P2002'));
    await expect(service.refresh('current')).rejects.toMatchObject({ code: 'P2002' });
  });
});

describe('logout', () => {
  test('revokes the stored token', async () => {
    await service.logout('current');
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { tokenHash: hashRefreshToken('current'), revokedAt: null }, data: { revokedAt: expect.any(Date) },
    });
  });

  test('does nothing without a token', async () => {
    await service.logout(undefined);
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });
});

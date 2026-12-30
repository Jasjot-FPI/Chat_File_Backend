import { beforeEach, describe, expect, test } from '@jest/globals';
import { Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { app } from '../../../app.js';
import { env } from '../../../config/env.js';
import { createAccessToken, createPasswordResetToken, hashResetCode, verifyAccessToken } from '../../../utils/tokens.js';
import { prisma, resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));

const account = { id: ids.user, phone: '+919876543210', passwordHash: 'old-hash' };
const eligible = { role: Role.USER, isActive: true };
const post = (path: string, body: object) => request(app).post(`/api/auth/${path}`).send(body);
// Requests are limited per number, so tests use different ones where the number does not matter.
const forgot = (phone: string) => post('forgot-password', { phone });
const verify = (phone: string, otp = '123456') => post('verify-otp', { phone, otp });
const reset = (token: string, password = '12345') => post('reset-password', { token, password });

beforeEach(() => {
  resetDatabase();
  env.DEMO_OTP = true;
});

describe('POST /api/auth/forgot-password', () => {
  test('creates a 6-digit code for an active user and stores only its hash', async () => {
    prisma.user.findFirst.mockResolvedValue(account);
    const response = await forgot('98765 43210');
    expect(response.status).toBe(200);
    const { otp } = response.body.data;
    expect(otp).toMatch(/^\d{6}$/);
    expect(prisma.user.findFirst.mock.calls[0]![0].where).toEqual({ phone: account.phone, ...eligible });

    const stored = { codeHash: hashResetCode(ids.user, otp), expiresAt: expect.any(Date), attempts: 0 };
    const call = prisma.passwordResetCode.upsert.mock.calls[0]![0];
    expect(call).toEqual({ where: { userId: ids.user }, create: { userId: ids.user, ...stored }, update: stored });
    const minutes = (call.update.expiresAt.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(4.9);
    expect(minutes).toBeLessThanOrEqual(5);
  });

  test('refuses an unknown, deactivated or Super Admin number', async () => {
    prisma.user.findFirst.mockResolvedValue(null);
    expect((await forgot('9000000001')).body.error.code).toBe('USER_NOT_FOUND');
    expect(prisma.passwordResetCode.upsert).not.toHaveBeenCalled();
  });

  test('never reveals a code outside demo mode', async () => {
    env.DEMO_OTP = false;
    const response = await forgot('9000000002');
    expect([response.status, response.body.error.code]).toEqual([503, 'SMS_UNAVAILABLE']);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  test.each(['12345', 'abc', ''])('refuses the number %p', async (phone) => {
    expect((await forgot(phone)).status).toBe(400);
  });
});

describe('POST /api/auth/verify-otp', () => {
  test('exchanges a correct code once for a token that sets the password', async () => {
    prisma.user.findFirst.mockResolvedValue(account);
    prisma.passwordResetCode.updateMany.mockResolvedValue({ count: 1 });
    prisma.passwordResetCode.deleteMany.mockResolvedValue({ count: 1 });
    const response = await verify('9000000003');
    expect(response.status).toBe(200);
    expect(prisma.passwordResetCode.updateMany).toHaveBeenCalledWith({
      where: { userId: ids.user, expiresAt: { gt: expect.any(Date) }, attempts: { lt: 5 } }, data: { attempts: { increment: 1 } },
    });
    expect(prisma.passwordResetCode.deleteMany).toHaveBeenCalledWith({ where: { userId: ids.user, codeHash: hashResetCode(ids.user, '123456') } });

    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    expect((await reset(response.body.data.token)).status).toBe(204);
  });

  test.each([
    ['an unknown number', null, 1, 1],
    ['an expired code or a sixth attempt', account, 0, 1],
    ['a wrong or already used code', account, 1, 0],
  ])('refuses %s with the same error', async (_label, user, counted, deleted) => {
    prisma.user.findFirst.mockResolvedValue(user);
    prisma.passwordResetCode.updateMany.mockResolvedValue({ count: counted });
    prisma.passwordResetCode.deleteMany.mockResolvedValue({ count: deleted });
    const response = await verify('9000000004');
    expect([response.status, response.body.error.code]).toEqual([400, 'INVALID_OTP']);
    if (!counted) expect(prisma.passwordResetCode.deleteMany).not.toHaveBeenCalled();
  });

  test('blocks a number after 10 failures, however it is written', async () => {
    prisma.user.findFirst.mockResolvedValue(null);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await verify(attempt % 2 ? '9000000005' : '+91 90000 00005')).status).toBe(400);
    }
    expect((await verify('9000000005')).status).toBe(429);
  });
});

describe('POST /api/auth/reset-password', () => {
  test('stores a hash and signs the user out everywhere', async () => {
    prisma.user.findFirst.mockResolvedValue(account);
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    expect((await reset(createPasswordResetToken(account))).status).toBe(204);

    const { where, data } = prisma.user.updateMany.mock.calls[0]![0];
    expect(where).toEqual({ id: ids.user, ...eligible, passwordHash: 'old-hash' });
    expect(await bcrypt.compare('12345', data.passwordHash)).toBe(true);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: ids.user, revokedAt: null }, data: { revokedAt: expect.any(Date) },
    });
  });

  const expired = () => {
    jest.useFakeTimers({ now: Date.now() - 11 * 60_000, doNotFake: ['nextTick', 'setImmediate', 'setTimeout'] });
    try { return createPasswordResetToken(account); } finally { jest.useRealTimers(); }
  };
  test.each<[string, () => string, object | null]>([
    ['nonsense', () => 'nope', account],
    ['an expired token', expired, account],
    ['a token used before', () => createPasswordResetToken(account), { ...account, passwordHash: 'new-hash' }],
    ['a token for an earlier number', () => createPasswordResetToken(account), { ...account, phone: '+919876543211' }],
    ['a Super Admin or deactivated account', () => createPasswordResetToken(account), null],
    ['an access token', () => createAccessToken(account), account],
    ['an unsigned token', () => jwt.sign({}, '', { algorithm: 'none', subject: ids.user }), account],
  ])('refuses %s', async (_label, token, user) => {
    prisma.user.findFirst.mockResolvedValue(user);
    const response = await reset(token());
    expect([response.status, response.body.error.code]).toEqual([400, 'INVALID_RESET_TOKEN']);
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  test('conflict: of two simultaneous uses only one succeeds', async () => {
    prisma.user.findFirst.mockResolvedValue(account);
    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    expect((await reset(createPasswordResetToken(account))).body.error.code).toBe('INVALID_RESET_TOKEN');
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  test('refuses 4 characters', async () => {
    expect((await reset(createPasswordResetToken(account), '1234')).body.error.code).toBe('VALIDATION_ERROR');
  });

  test('a reset token cannot be used to sign in', () => {
    expect(() => verifyAccessToken(createPasswordResetToken(account))).toThrow();
  });
});

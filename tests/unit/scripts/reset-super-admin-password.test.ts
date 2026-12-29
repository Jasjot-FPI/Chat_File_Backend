import { afterAll, beforeEach, describe, expect, test } from '@jest/globals';
import { createPrismaMock } from '../helpers/database-mock.js';
import { runScript } from '../helpers/run-script.js';

const original = { ...process.env };
let database: ReturnType<typeof createPrismaMock>;
const reset = () => runScript(() => import('../../../prisma/reset-super-admin-password.js'), database);

beforeEach(() => {
  database = createPrismaMock();
  process.env.DATABASE_URL = original.DATABASE_URL;
  process.env.SUPER_ADMIN_EMAIL = 'Admin@example.test';
  process.env.SUPER_ADMIN_PASSWORD = 'long-enough-password';
});
afterAll(() => { process.env = original; });

describe('reset-super-admin-password', () => {
  test('stores the new hash and revokes every session', async () => {
    database.user.findUnique.mockResolvedValue({ id: 'admin', role: 'SUPER_ADMIN' });
    database.user.updateMany.mockResolvedValue({ count: 1 });
    const { output, exitCode } = await reset();
    expect(output).toContain('password reset completed');
    expect(exitCode).toBeUndefined();
    expect(database.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'admin', role: 'SUPER_ADMIN' }, data: { passwordHash: 'hash(long-enough-password)' },
    });
    expect(database.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'admin', revokedAt: null }, data: { revokedAt: expect.any(Date) },
    });
    expect(database.$disconnect).toHaveBeenCalledTimes(1);
  });

  test('conflict: stops when the account changes during the reset', async () => {
    database.user.findUnique.mockResolvedValue({ id: 'admin', role: 'SUPER_ADMIN' });
    database.user.updateMany.mockResolvedValue({ count: 0 });
    const { output, exitCode } = await reset();
    expect(output).toContain('changed during the reset');
    expect(exitCode).toBe(1);
    expect(database.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  test.each([
    ['is unknown', null, 'No existing account'],
    ['is a normal user', { id: 'user', role: 'USER' }, 'does not have the SUPER_ADMIN role'],
  ])('refuses an account that %s', async (_label, user, expected) => {
    database.user.findUnique.mockResolvedValue(user);
    const { output, exitCode } = await reset();
    expect(output).toContain(expected);
    expect(exitCode).toBe(1);
    expect(database.user.updateMany).not.toHaveBeenCalled();
  });

  test('hides database error details', async () => {
    database.user.findUnique.mockRejectedValue(new Error('secret host'));
    const { output, exitCode } = await reset();
    expect(output).toBe('Super Admin password reset failed due to a database or runtime error.');
    expect(exitCode).toBe(1);
  });

  test.each([
    ['SUPER_ADMIN_EMAIL', '', 'must both be set'],
    ['SUPER_ADMIN_PASSWORD', 'short', 'at least 12 characters'],
    ['DATABASE_URL', '', 'DATABASE_URL must be set'],
  ])('fails when %s is %j', async (key, value, expected) => {
    process.env[key] = value;
    const { output, exitCode } = await reset();
    expect(output).toContain(expected);
    expect(exitCode).toBe(1);
    expect(database.user.findUnique).not.toHaveBeenCalled();
  });
});

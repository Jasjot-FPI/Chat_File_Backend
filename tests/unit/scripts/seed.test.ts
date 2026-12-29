import { afterAll, beforeEach, describe, expect, test } from '@jest/globals';
import { createPrismaMock } from '../helpers/database-mock.js';
import { runScript } from '../helpers/run-script.js';

const original = { ...process.env };
let database: ReturnType<typeof createPrismaMock>;
const seed = () => runScript(() => import('../../../prisma/seed.js'), database);

beforeEach(() => {
  database = createPrismaMock();
  process.env.SUPER_ADMIN_EMAIL = ' Admin@example.test ';
  process.env.SUPER_ADMIN_PASSWORD = 'long-enough-password';
});
afterAll(() => { process.env = original; });

describe('seed', () => {
  test('creates the system organization and the Super Admin', async () => {
    database.user.findFirst.mockResolvedValue(null);
    database.user.findUnique.mockResolvedValue(null);
    database.organization.upsert.mockResolvedValue({ id: 'org' });
    await expect(seed()).resolves.toEqual({ output: 'Super Admin seed completed.', exitCode: undefined });
    expect(database.user.create).toHaveBeenCalledWith({ data: {
      email: 'admin@example.test', displayName: 'Super Admin', passwordHash: 'hash(long-enough-password)', role: 'SUPER_ADMIN', organizationId: 'org',
    } });
    expect(database.$disconnect).toHaveBeenCalledTimes(1);
  });

  test('changes nothing when it runs again', async () => {
    database.user.findFirst.mockResolvedValue({ email: 'admin@example.test' });
    await expect(seed()).resolves.toEqual({ output: 'Super Admin already exists; no changes made.', exitCode: undefined });
    expect(database.user.create).not.toHaveBeenCalled();
  });

  test('conflict: refuses a second Super Admin', async () => {
    database.user.findFirst.mockResolvedValue({ email: 'first@example.test' });
    const { output, exitCode } = await seed();
    expect(output).toContain('refusing to create another');
    expect(exitCode).toBe(1);
    expect(database.user.create).not.toHaveBeenCalled();
  });

  test('conflict: refuses an email that belongs to a normal user', async () => {
    database.user.findFirst.mockResolvedValue(null);
    database.user.findUnique.mockResolvedValue({ role: 'USER' });
    const { output, exitCode } = await seed();
    expect(output).toContain('belongs to a non-Super Admin account');
    expect(exitCode).toBe(1);
    expect(database.user.create).not.toHaveBeenCalled();
  });

  test.each([
    ['SUPER_ADMIN_EMAIL', '', 'must be set'],
    ['SUPER_ADMIN_PASSWORD', '', 'must be set'],
    ['SUPER_ADMIN_PASSWORD', 'short', 'at least 12 characters'],
  ])('fails when %s is %j', async (key, value, expected) => {
    process.env[key] = value;
    const { output, exitCode } = await seed();
    expect(output).toContain(expected);
    expect(exitCode).toBe(1);
  });
});

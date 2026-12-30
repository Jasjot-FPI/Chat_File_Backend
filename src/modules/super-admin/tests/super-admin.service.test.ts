import { beforeEach, describe, expect, test } from '@jest/globals';
import { Role, type PrismaClient } from '@prisma/client';
import {
  createManagedUser, getUserOverview, listManagedUsers, resetManagedUserPassword, updateManagedUser,
} from '../super-admin.service.js';
import { prisma, resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids, principal, prismaError } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('bcryptjs', () => ({ __esModule: true, default: { hash: async (value: string, cost: number) => `hash(${value},${cost})` } }));
beforeEach(resetDatabase);

const db = prisma as unknown as PrismaClient;
const newUser = { displayName: 'New', email: 'new@example.test', password: 'long-enough-password' };
const revokeAll = { where: { userId: ids.user, revokedAt: null }, data: { revokedAt: expect.any(Date) } };

test('the overview counts only normal users', async () => {
  [5, 4, 1, 3, 2].forEach((count) => prisma.user.count.mockResolvedValueOnce(count));
  await expect(getUserOverview(db)).resolves.toEqual({
    totalUsers: 5, activeUsers: 4, inactiveUsers: 1, chatEnabledUsers: 3, fileManagerEnabledUsers: 2,
  });
  for (const [query] of prisma.user.count.mock.calls) expect(query.where.role).toBe(Role.USER);
});

describe('listManagedUsers', () => {
  test('searches name and email', async () => {
    prisma.user.findMany.mockResolvedValue([]);
    await listManagedUsers(db, '  ann ');
    const contains = { contains: 'ann', mode: 'insensitive' };
    const query = prisma.user.findMany.mock.calls[0]![0];
    expect(query.where).toEqual({ role: Role.USER, OR: [{ displayName: contains }, { email: contains }] });
    expect(query.select).not.toHaveProperty('passwordHash');
  });

  test.each([undefined, '   '])('lists everyone for the search %p', async (search) => {
    await listManagedUsers(db, search);
    expect(prisma.user.findMany.mock.calls[0]![0].where).toEqual({ role: Role.USER });
  });
});

describe('createManagedUser', () => {
  test('creates a normal user with a hashed password and modules off by default', async () => {
    prisma.organization.findUnique.mockResolvedValue({ id: ids.organization });
    prisma.user.create.mockResolvedValue(principal());
    await createManagedUser(db, newUser);
    const query = prisma.user.create.mock.calls[0]![0];
    expect(query.data).toEqual({
      displayName: 'New', email: 'new@example.test', phone: null, passwordHash: 'hash(long-enough-password,12)', role: Role.USER,
      organizationId: ids.organization, chatEnabled: false, fileManagerEnabled: false,
    });
    expect(query.select).not.toHaveProperty('passwordHash');
  });

  test('conflict: a missing system organization is a 409', async () => {
    prisma.organization.findUnique.mockResolvedValue(null);
    await expect(createManagedUser(db, newUser)).rejects.toMatchObject({ status: 409, code: 'SYSTEM_ORGANIZATION_MISSING' });
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  test('conflict: a duplicate email is passed on for the 409 mapping', async () => {
    prisma.organization.findUnique.mockResolvedValue({ id: ids.organization });
    prisma.user.create.mockRejectedValue(prismaError('P2002'));
    await expect(createManagedUser(db, newUser)).rejects.toMatchObject({ code: 'P2002' });
  });
});

describe('updateManagedUser', () => {
  test('changes only a normal user and keeps sessions', async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    prisma.user.findUniqueOrThrow.mockResolvedValue(principal());
    await expect(updateManagedUser(db, ids.user, { chatEnabled: true })).resolves.toEqual(principal());
    expect(prisma.user.updateMany).toHaveBeenCalledWith({ where: { id: ids.user, role: Role.USER }, data: { chatEnabled: true } });
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  test('deactivation revokes every session', async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    await updateManagedUser(db, ids.user, { isActive: false });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(revokeAll);
  });

  test('an unknown or Super Admin account is a 404', async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    await expect(updateManagedUser(db, ids.user, { isActive: false })).rejects.toMatchObject({ status: 404, code: 'USER_NOT_FOUND' });
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  test('conflict: changing to an email in use fails before sessions are touched', async () => {
    prisma.user.updateMany.mockRejectedValue(prismaError('P2002'));
    await expect(updateManagedUser(db, ids.user, { email: 'used@example.test', isActive: false })).rejects.toMatchObject({ code: 'P2002' });
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });
});

describe('resetManagedUserPassword', () => {
  test('stores a hash and revokes every session', async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    await resetManagedUserPassword(db, ids.user, 'another-password');
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: ids.user, role: Role.USER }, data: { passwordHash: 'hash(another-password,12)' },
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(revokeAll);
  });

  test('an unknown or Super Admin account is a 404', async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    await expect(resetManagedUserPassword(db, ids.user, 'another-password')).rejects.toMatchObject({ status: 404 });
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });
});

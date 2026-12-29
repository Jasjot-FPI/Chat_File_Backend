import bcrypt from 'bcryptjs';
import { Role, type Prisma, type PrismaClient } from '@prisma/client';
import { HttpError } from '../utils/http-error.js';

const managedUserSelect = {
  id: true,
  displayName: true,
  email: true,
  role: true,
  isActive: true,
  chatEnabled: true,
  fileManagerEnabled: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface CreateManagedUserInput {
  displayName: string;
  email: string;
  password: string;
  chatEnabled?: boolean;
  fileManagerEnabled?: boolean;
}

export type UpdateManagedUserInput = Partial<{
  displayName: string;
  email: string;
  chatEnabled: boolean;
  fileManagerEnabled: boolean;
  isActive: boolean;
}>;

export async function getUserOverview(db: PrismaClient) {
  const activeUserWhere = { role: Role.USER, isActive: true } satisfies Prisma.UserWhereInput;
  const normalUserWhere = { role: Role.USER } satisfies Prisma.UserWhereInput;
  const [totalUsers, activeUsers, inactiveUsers, chatEnabledUsers, fileManagerEnabledUsers] = await Promise.all([
    db.user.count({ where: normalUserWhere }),
    db.user.count({ where: activeUserWhere }),
    db.user.count({ where: { role: Role.USER, isActive: false } }),
    db.user.count({ where: { role: Role.USER, chatEnabled: true } }),
    db.user.count({ where: { role: Role.USER, fileManagerEnabled: true } }),
  ]);
  return { totalUsers, activeUsers, inactiveUsers, chatEnabledUsers, fileManagerEnabledUsers };
}

export async function listManagedUsers(db: PrismaClient, search = '') {
  const normalizedSearch = search.trim();
  const where: Prisma.UserWhereInput = {
    role: Role.USER,
    ...(normalizedSearch
      ? { OR: [
        { displayName: { contains: normalizedSearch, mode: 'insensitive' } },
        { email: { contains: normalizedSearch, mode: 'insensitive' } },
      ] }
      : {}),
  };
  return db.user.findMany({ where, orderBy: { displayName: 'asc' }, select: managedUserSelect });
}

export async function createManagedUser(db: PrismaClient, input: CreateManagedUserInput) {
  const systemOrganization = await db.organization.findUnique({
    where: { slug: 'system' },
    select: { id: true },
  });
  if (!systemOrganization) {
    throw new HttpError(409, 'SYSTEM_ORGANIZATION_MISSING', 'The System organization is not initialized.');
  }

  const passwordHash = await bcrypt.hash(input.password, 12);
  return db.user.create({
    data: {
      displayName: input.displayName,
      email: input.email,
      passwordHash,
      role: Role.USER,
      organizationId: systemOrganization.id,
      chatEnabled: input.chatEnabled ?? false,
      fileManagerEnabled: input.fileManagerEnabled ?? false,
    },
    select: managedUserSelect,
  });
}

export async function updateManagedUser(
  db: PrismaClient,
  userId: string,
  input: UpdateManagedUserInput,
) {
  return db.$transaction(async (transaction) => {
    const updated = await transaction.user.updateMany({
      where: { id: userId, role: Role.USER },
      data: input,
    });
    if (updated.count !== 1) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'User account was not found.');
    }

    if (input.isActive === false) {
      await transaction.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    return transaction.user.findUniqueOrThrow({ where: { id: userId }, select: managedUserSelect });
  });
}

export async function resetManagedUserPassword(db: PrismaClient, userId: string, password: string): Promise<void> {
  const passwordHash = await bcrypt.hash(password, 12);
  await db.$transaction(async (transaction) => {
    const updated = await transaction.user.updateMany({
      where: { id: userId, role: Role.USER },
      data: { passwordHash },
    });
    if (updated.count !== 1) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'User account was not found.');
    }
    await transaction.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  });
}

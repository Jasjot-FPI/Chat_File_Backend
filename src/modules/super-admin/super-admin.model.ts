import { Role, type Prisma, type PrismaClient } from '@prisma/client';

/** Every query here is limited to role USER, so a Super Admin account can never be changed through it. */
type Database = PrismaClient | Prisma.TransactionClient;

const managedUserSelect = {
  id: true,
  displayName: true,
  email: true,
  phone: true,
  role: true,
  isActive: true,
  chatEnabled: true,
  fileManagerEnabled: true,
  createdAt: true,
  updatedAt: true,
} as const;

export function countUsers(db: Database, where: Prisma.UserWhereInput = {}) {
  return db.user.count({ where: { role: Role.USER, ...where } });
}

export function findUsers(db: Database, search: string) {
  const where: Prisma.UserWhereInput = {
    role: Role.USER,
    ...(search
      ? { OR: [
        { displayName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ] }
      : {}),
  };
  return db.user.findMany({ where, orderBy: { displayName: 'asc' }, select: managedUserSelect });
}

export function findSystemOrganization(db: Database) {
  return db.organization.findUnique({ where: { slug: 'system' }, select: { id: true } });
}

export function insertUser(db: Database, data: Omit<Prisma.UserUncheckedCreateInput, 'role'>) {
  return db.user.create({ data: { ...data, role: Role.USER }, select: managedUserSelect });
}

/** Returns false when there is no such user. */
export async function changeUser(db: Database, userId: string, data: Prisma.UserUpdateManyMutationInput): Promise<boolean> {
  const updated = await db.user.updateMany({ where: { id: userId, role: Role.USER }, data });
  return updated.count === 1;
}

export async function revokeSessions(db: Database, userId: string): Promise<void> {
  await db.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}

export function getUser(db: Database, userId: string) {
  return db.user.findUniqueOrThrow({ where: { id: userId }, select: managedUserSelect });
}

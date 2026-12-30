import bcrypt from 'bcryptjs';
import type { PrismaClient } from '@prisma/client';
import { HttpError } from '../../utils/http-error.js';
import {
  changeUser,
  countUsers,
  findSystemOrganization,
  findUsers,
  getUser,
  insertUser,
  revokeSessions,
} from './super-admin.model.js';

export interface CreateManagedUserInput {
  displayName: string;
  email: string;
  phone?: string | null | undefined;
  password: string;
  chatEnabled?: boolean;
  fileManagerEnabled?: boolean;
}

export type UpdateManagedUserInput = Partial<{
  displayName: string;
  email: string;
  phone: string | null;
  chatEnabled: boolean;
  fileManagerEnabled: boolean;
  isActive: boolean;
}>;

const userNotFound = () => new HttpError(404, 'USER_NOT_FOUND', 'User account was not found.');

export async function getUserOverview(db: PrismaClient) {
  const [totalUsers, activeUsers, inactiveUsers, chatEnabledUsers, fileManagerEnabledUsers] = await Promise.all([
    countUsers(db),
    countUsers(db, { isActive: true }),
    countUsers(db, { isActive: false }),
    countUsers(db, { chatEnabled: true }),
    countUsers(db, { fileManagerEnabled: true }),
  ]);
  return { totalUsers, activeUsers, inactiveUsers, chatEnabledUsers, fileManagerEnabledUsers };
}

export async function listManagedUsers(db: PrismaClient, search = '') {
  return findUsers(db, search.trim());
}

export async function createManagedUser(db: PrismaClient, input: CreateManagedUserInput) {
  const systemOrganization = await findSystemOrganization(db);
  if (!systemOrganization) {
    throw new HttpError(409, 'SYSTEM_ORGANIZATION_MISSING', 'The System organization is not initialized.');
  }
  return insertUser(db, {
    displayName: input.displayName,
    email: input.email,
    phone: input.phone ?? null,
    passwordHash: await bcrypt.hash(input.password, 12),
    organizationId: systemOrganization.id,
    chatEnabled: input.chatEnabled ?? false,
    fileManagerEnabled: input.fileManagerEnabled ?? false,
  });
}

export async function updateManagedUser(db: PrismaClient, userId: string, input: UpdateManagedUserInput) {
  return db.$transaction(async (transaction) => {
    if (!await changeUser(transaction, userId, input)) throw userNotFound();
    if (input.isActive === false) await revokeSessions(transaction, userId);
    return getUser(transaction, userId);
  });
}

export async function resetManagedUserPassword(db: PrismaClient, userId: string, password: string): Promise<void> {
  const passwordHash = await bcrypt.hash(password, 12);
  await db.$transaction(async (transaction) => {
    if (!await changeUser(transaction, userId, { passwordHash })) throw userNotFound();
    await revokeSessions(transaction, userId);
  });
}

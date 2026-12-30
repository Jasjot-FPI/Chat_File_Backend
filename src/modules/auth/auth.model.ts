import { Role, type Prisma, type User } from '@prisma/client';
import { prisma } from '../../config/database.js';
import type { AuthenticatedPrincipal } from '../../types/auth.js';

export type UserRecord = User;
type RefreshWithUser = Prisma.RefreshTokenGetPayload<{
  include: { user: true };
}>;

export interface AuthRepository {
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findRefreshToken(tokenHash: string): Promise<RefreshWithUser | null>;
  createRefreshToken(userId: string, tokenHash: string, expiresAt: Date): Promise<void>;
  rotateRefreshToken(
    currentId: string,
    next: { userId: string; tokenHash: string; expiresAt: Date },
    now: Date,
  ): Promise<boolean>;
  revokeRefreshToken(tokenHash: string, now: Date): Promise<void>;
}

export class PrismaAuthRepository implements AuthRepository {
  async findUserByEmail(email: string): Promise<UserRecord | null> {
    return prisma.user.findUnique({ where: { email } });
  }

  async findRefreshToken(tokenHash: string): Promise<RefreshWithUser | null> {
    return prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
  }

  async createRefreshToken(userId: string, tokenHash: string, expiresAt: Date): Promise<void> {
    await prisma.refreshToken.create({ data: { userId, tokenHash, expiresAt } });
  }

  async rotateRefreshToken(
    currentId: string,
    next: { userId: string; tokenHash: string; expiresAt: Date },
    now: Date,
  ): Promise<boolean> {
    return prisma.$transaction(async (transaction) => {
      const revoked = await transaction.refreshToken.updateMany({
        where: { id: currentId, revokedAt: null, expiresAt: { gt: now } },
        data: { revokedAt: now },
      });
      if (revoked.count !== 1) return false;
      await transaction.refreshToken.create({ data: next });
      return true;
    });
  }

  async revokeRefreshToken(tokenHash: string, now: Date): Promise<void> {
    await prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: now },
    });
  }
}

/** Only active accounts with role USER, so a Super Admin password can never be reset this way. */
export function findResettableUser(where: { id: string } | { phone: string }) {
  return prisma.user.findFirst({
    where: { ...where, role: Role.USER, isActive: true },
    select: { id: true, phone: true, passwordHash: true },
  });
}

const maxResetAttempts = 5;

/** Replaces any earlier code of the user. */
export async function saveResetCode(userId: string, codeHash: string, expiresAt: Date): Promise<void> {
  const code = { codeHash, expiresAt, attempts: 0 };
  await prisma.passwordResetCode.upsert({ where: { userId }, create: { userId, ...code }, update: code });
}

/** Returns false when there is no usable code: none was requested, it expired, or it was guessed too often. */
export async function countResetAttempt(userId: string, now: Date): Promise<boolean> {
  const counted = await prisma.passwordResetCode.updateMany({
    where: { userId, expiresAt: { gt: now }, attempts: { lt: maxResetAttempts } },
    data: { attempts: { increment: 1 } },
  });
  return counted.count === 1;
}

/** Returns true for the correct code, which can then not be used again. */
export async function deleteResetCode(userId: string, codeHash: string): Promise<boolean> {
  return (await prisma.passwordResetCode.deleteMany({ where: { userId, codeHash } })).count === 1;
}

/** Returns false when the account changed in the meantime, for example because the token was used twice at once. */
export async function replacePassword(user: { id: string; passwordHash: string }, passwordHash: string): Promise<boolean> {
  return prisma.$transaction(async (transaction) => {
    const updated = await transaction.user.updateMany({
      where: { id: user.id, role: Role.USER, isActive: true, passwordHash: user.passwordHash },
      data: { passwordHash },
    });
    if (updated.count !== 1) return false;
    await transaction.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    return true;
  });
}

/** Reads the current account state. Permissions always come from here, never from token claims. */
export async function readPrincipal(userId: string): Promise<AuthenticatedPrincipal | null> {
  return prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      displayName: true,
      role: true,
      isActive: true,
      chatEnabled: true,
      fileManagerEnabled: true,
    },
  });
}

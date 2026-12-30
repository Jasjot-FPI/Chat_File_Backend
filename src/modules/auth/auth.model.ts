import type { Prisma, User } from '@prisma/client';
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

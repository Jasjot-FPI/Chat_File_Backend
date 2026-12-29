import bcrypt from 'bcryptjs';
import type { Prisma, User } from '@prisma/client';
import { prisma } from '../config/database.js';
import { HttpError } from '../utils/http-error.js';
import {
  createAccessToken,
  createRefreshToken,
  hashRefreshToken,
  refreshTokenExpiresAt,
} from '../utils/tokens.js';
import type { PublicUser } from '../types/auth.js';

type UserRecord = User;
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

export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    isActive: user.isActive,
    chatEnabled: user.chatEnabled,
    fileManagerEnabled: user.fileManagerEnabled,
  };
}

// Compared against when the email is unknown so response time does not reveal which accounts exist.
const unknownUserHash = bcrypt.hashSync(createRefreshToken().slice(0, 32), 12);

export class AuthService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly comparePassword: (plain: string, hash: string) => Promise<boolean> = bcrypt.compare,
  ) {}

  async login(emailInput: string, password: string): Promise<{
    accessToken: string;
    refreshToken: string;
    user: PublicUser;
  }> {
    const user = await this.repository.findUserByEmail(emailInput.trim().toLowerCase());
    const passwordMatches = await this.comparePassword(password, user?.passwordHash ?? unknownUserHash);
    if (!user || !user.isActive || !passwordMatches) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    }

    const refreshToken = createRefreshToken();
    await this.repository.createRefreshToken(
      user.id,
      hashRefreshToken(refreshToken),
      refreshTokenExpiresAt(),
    );

    return {
      accessToken: createAccessToken(user),
      refreshToken,
      user: toPublicUser(user),
    };
  }

  async refresh(refreshToken: string): Promise<{
    accessToken: string;
    refreshToken: string;
    user: PublicUser;
  }> {
    const current = await this.repository.findRefreshToken(hashRefreshToken(refreshToken));
    const now = new Date();
    if (!current || current.revokedAt || current.expiresAt <= now || !current.user.isActive) {
      throw new HttpError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired.');
    }

    const nextRefreshToken = createRefreshToken();
    const rotated = await this.repository.rotateRefreshToken(
      current.id,
      {
        userId: current.userId,
        tokenHash: hashRefreshToken(nextRefreshToken),
        expiresAt: refreshTokenExpiresAt(now),
      },
      now,
    );
    if (!rotated) {
      throw new HttpError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired.');
    }

    return {
      accessToken: createAccessToken(current.user),
      refreshToken: nextRefreshToken,
      user: toPublicUser(current.user),
    };
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (refreshToken) {
      await this.repository.revokeRefreshToken(hashRefreshToken(refreshToken), new Date());
    }
  }
}

export const authService = new AuthService(new PrismaAuthRepository());

import bcrypt from 'bcryptjs';
import { HttpError } from '../../utils/http-error.js';
import {
  createAccessToken,
  createRefreshToken,
  hashRefreshToken,
  refreshTokenExpiresAt,
} from '../../utils/tokens.js';
import type { PublicUser } from '../../types/auth.js';
import { PrismaAuthRepository, type AuthRepository, type UserRecord } from './auth.model.js';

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

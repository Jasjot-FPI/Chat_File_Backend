import type { RequestHandler } from 'express';
import { readPrincipal } from '../modules/auth/auth.model.js';
import { verifyAccessToken } from '../utils/tokens.js';
import { HttpError } from '../utils/http-error.js';
import type { AuthenticatedPrincipal } from '../types/auth.js';

export type AuthenticatedUserReader = (userId: string) => Promise<AuthenticatedPrincipal | null>;

export function createAuthenticate(readUser: AuthenticatedUserReader): RequestHandler {
  return async (request, _response, next) => {
    const authorization = request.header('authorization');
    if (!authorization?.startsWith('Bearer ')) {
      next(new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
      return;
    }

    let userId: string;
    try {
      ({ userId } = verifyAccessToken(authorization.slice('Bearer '.length)));
    } catch {
      next(new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
      return;
    }

    const user = await readUser(userId);
    if (!user || !user.isActive) {
      next(new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
      return;
    }

    request.auth = {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      isActive: user.isActive,
      chatEnabled: user.chatEnabled,
      fileManagerEnabled: user.fileManagerEnabled,
    };
    next();
  };
}

export const authenticate = createAuthenticate(readPrincipal);

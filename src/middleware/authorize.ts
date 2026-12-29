import type { RequestHandler } from 'express';
import type { Role } from '@prisma/client';
import { HttpError } from '../utils/http-error.js';

export function authorize(...allowedRoles: Role[]): RequestHandler {
  return (request, _response, next) => {
    if (!request.auth) {
      next(new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
      return;
    }
    if (!allowedRoles.includes(request.auth.role)) {
      next(new HttpError(403, 'FORBIDDEN', 'You do not have permission to perform this action.'));
      return;
    }
    next();
  };
}

export type ProtectedModule = 'CHAT' | 'FILE_MANAGER';

export function authorizeModule(module: ProtectedModule): RequestHandler {
  return (request, _response, next) => {
    const user = request.auth;
    if (!user) {
      next(new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
      return;
    }
    // The Super Admin always manages files; Chat stays limited to users who have it enabled.
    const enabled = module === 'CHAT'
      ? user.chatEnabled
      : user.role === 'SUPER_ADMIN' || user.fileManagerEnabled;
    if (!enabled) {
      next(new HttpError(403, 'MODULE_DISABLED', 'This module is not enabled for your account.'));
      return;
    }
    next();
  };
}

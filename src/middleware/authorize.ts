import type { RequestHandler } from 'express';
import type { Role } from '@prisma/client';
import { hasModule, type ProtectedModule } from '../utils/access.js';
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

export function authorizeModule(module: ProtectedModule): RequestHandler {
  return (request, _response, next) => {
    const user = request.auth;
    if (!user) {
      next(new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
      return;
    }
    if (!hasModule(user, module)) {
      next(new HttpError(403, 'MODULE_DISABLED', 'This module is not enabled for your account.'));
      return;
    }
    next();
  };
}

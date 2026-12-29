import type { Request } from 'express';
import type { AuthenticatedPrincipal } from '../types/auth.js';
import { HttpError } from './http-error.js';

export function getAuthenticatedUser(request: Request): AuthenticatedPrincipal {
  if (!request.auth) {
    throw new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }
  return request.auth;
}

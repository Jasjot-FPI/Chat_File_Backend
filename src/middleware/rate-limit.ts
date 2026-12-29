import type { Request } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { HttpError } from '../utils/http-error.js';

const windowMs = 15 * 60 * 1000;

function createLimiter(limit: number, keyGenerator: (request: Request) => string, skipSuccessfulRequests = false) {
  return rateLimit({
    windowMs,
    limit,
    keyGenerator,
    skipSuccessfulRequests,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_request, _response, next) => {
      next(new HttpError(429, 'RATE_LIMITED', 'Too many attempts. Please wait a few minutes and try again.'));
    },
  });
}

const byIp = (request: Request): string => ipKeyGenerator(request.ip ?? 'unknown');
const byUser = (request: Request): string => request.auth?.id ?? byIp(request);

/** Counts failed sign-ins per address and account, so one user cannot lock out an entire office. */
export const loginAccountLimiter = createLimiter(10, (request) => {
  const email: unknown = request.body?.email;
  return `${byIp(request)}|${typeof email === 'string' ? email.trim().toLowerCase().slice(0, 320) : ''}`;
}, true);
export const loginAddressLimiter = createLimiter(100, byIp, true);
export const refreshLimiter = createLimiter(600, byIp);
export const passwordChangeLimiter = createLimiter(100, byUser);
export const uploadLimiter = createLimiter(500, byUser);

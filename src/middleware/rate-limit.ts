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
/** Per number from any address, so a code cannot be guessed from several computers at once. */
const byPhone = (request: Request): string => {
  const phone: unknown = request.body?.phone;
  return typeof phone === 'string' ? phone.replace(/\D/g, '').slice(-10) : '';
};
export const otpRequestLimiter = createLimiter(10, byPhone);
export const otpVerifyLimiter = createLimiter(10, byPhone, true);
export const resetPasswordLimiter = createLimiter(100, byIp);
export const refreshLimiter = createLimiter(600, byIp);
export const passwordChangeLimiter = createLimiter(100, byUser);
export const uploadLimiter = createLimiter(500, byUser);

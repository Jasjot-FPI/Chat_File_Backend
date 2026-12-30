import type { Request, RequestHandler, Response } from 'express';
import { env } from '../../config/env.js';
import { getValidated, validate } from '../../middleware/validate.js';
import { HttpError } from '../../utils/http-error.js';
import { refreshTokenLifetimeMs } from '../../utils/tokens.js';
import { authService } from './auth.service.js';
import { loginRequest } from './auth.validation.js';

const refreshCookieName = 'refresh_token';
const refreshCookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/api/auth',
};

const readRefreshToken = (request: Request) => request.cookies?.[refreshCookieName] as string | undefined;

/** The refresh token only ever travels in the HttpOnly cookie, never in the body. */
function sendSession(response: Response, session: Awaited<ReturnType<typeof authService.login>>): void {
  response.cookie(refreshCookieName, session.refreshToken, {
    ...refreshCookieOptions,
    maxAge: refreshTokenLifetimeMs,
  });
  response.success({ accessToken: session.accessToken, user: session.user });
}

export const validateLogin = validate(loginRequest);

export const login: RequestHandler = async (request, response) => {
  const { email, password } = getValidated<typeof loginRequest>(request).body;
  sendSession(response, await authService.login(email, password));
};

export const refresh: RequestHandler = async (request, response) => {
  const refreshToken = readRefreshToken(request);
  try {
    if (!refreshToken) {
      throw new HttpError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired.');
    }
    sendSession(response, await authService.refresh(refreshToken));
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      response.clearCookie(refreshCookieName, refreshCookieOptions);
    }
    throw error;
  }
};

export const logout: RequestHandler = async (request, response) => {
  await authService.logout(readRefreshToken(request));
  response.clearCookie(refreshCookieName, refreshCookieOptions);
  response.status(204).end();
};

export const me: RequestHandler = (request, response) => {
  response.success({ user: request.auth });
};

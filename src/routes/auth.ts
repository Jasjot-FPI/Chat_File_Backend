import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { authenticate } from '../middleware/authenticate.js';
import { loginAccountLimiter, loginAddressLimiter, refreshLimiter } from '../middleware/rate-limit.js';
import { authService } from '../services/auth.service.js';
import { HttpError } from '../utils/http-error.js';
import { refreshTokenLifetimeMs } from '../utils/tokens.js';
import { emailSchema } from '../validators/email.js';

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(200),
}).strict();

export const authRouter = Router();

const refreshCookieName = 'refresh_token';
const refreshCookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/api/auth',
};

authRouter.post('/login', loginAddressLimiter, loginAccountLimiter, async (request, response) => {
  const input = loginSchema.parse(request.body);
  const session = await authService.login(input.email, input.password);
  response.cookie(refreshCookieName, session.refreshToken, {
    ...refreshCookieOptions,
    maxAge: refreshTokenLifetimeMs,
  });
  response.json({ accessToken: session.accessToken, user: session.user });
});

authRouter.post('/refresh', refreshLimiter, async (request, response) => {
  const refreshToken = request.cookies?.[refreshCookieName] as string | undefined;
  try {
    if (!refreshToken) {
      throw new HttpError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired.');
    }
    const session = await authService.refresh(refreshToken);
    response.cookie(refreshCookieName, session.refreshToken, {
      ...refreshCookieOptions,
      maxAge: refreshTokenLifetimeMs,
    });
    response.json({ accessToken: session.accessToken, user: session.user });
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      response.clearCookie(refreshCookieName, refreshCookieOptions);
    }
    throw error;
  }
});

authRouter.post('/logout', async (request, response) => {
  await authService.logout(request.cookies?.[refreshCookieName] as string | undefined);
  response.clearCookie(refreshCookieName, refreshCookieOptions);
  response.status(204).end();
});

authRouter.get('/me', authenticate, (request, response) => {
  response.json({ user: request.auth });
});

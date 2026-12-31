import type { Namespace, Socket } from 'socket.io';
import type { z } from 'zod';
import { readPrincipal } from '../modules/auth/auth.model.js';
import type { AuthenticatedPrincipal } from '../types/auth.js';
import { hasModule } from '../utils/access.js';
import { HttpError } from '../utils/http-error.js';
import { verifyAccessToken } from '../utils/tokens.js';
import { toSafeError } from './error-handler.js';

/* Shared by every Socket.IO namespace. */

/** Every tab of a user joins this room. */
export const room = (userId: string): string => `user:${userId}`;
export const socketUserId = (socket: Socket): string => socket.data.userId as string;

export async function requireActive(userId: string): Promise<AuthenticatedPrincipal> {
  const user = await readPrincipal(userId);
  if (!user?.isActive) throw new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  return user;
}

export async function requireChat(userId: string): Promise<AuthenticatedPrincipal> {
  const user = await requireActive(userId);
  if (!hasModule(user, 'CHAT')) {
    throw new HttpError(403, 'MODULE_DISABLED', 'This module is not enabled for your account.');
  }
  return user;
}

/** Accepts a connection only with a valid access token and when the check passes. */
export function guard(namespace: Namespace, check: (userId: string) => Promise<unknown>): void {
  namespace.use(async (socket, next) => {
    try {
      const token: unknown = socket.handshake.auth.token;
      if (typeof token !== 'string') throw new Error('Missing token.');
      const { userId } = verifyAccessToken(token);
      await check(userId);
      socket.data.userId = userId;
      next();
    } catch (error) {
      const safe = error instanceof HttpError ? error : new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required.');
      next(Object.assign(new Error(safe.message), { data: { code: safe.code } }));
    }
  });
}

/** Re-checks chat access against the database for every event, then replies through the acknowledgement. */
export function handle<T>(socket: Socket, event: string, schema: z.ZodType<T>, action: (input: T) => Promise<object>): void {
  socket.on(event, async (payload: unknown, acknowledge?: unknown) => {
    const reply = typeof acknowledge === 'function' ? acknowledge as (result: object) => void : () => undefined;
    try {
      await requireChat(socketUserId(socket));
    } catch (error) {
      reply({ ok: false, error: publicError(error, event) });
      socket.disconnect();
      return;
    }
    try {
      reply({ ok: true, ...await action(schema.parse(payload)) });
    } catch (error) {
      reply({ ok: false, error: publicError(error, event) });
    }
  });
}

function publicError(error: unknown, event: string): { code: string; message: string } {
  const safe = toSafeError(error);
  if (safe) return { code: safe.code, message: safe.message };
  console.error('Socket event failed', { event, errorType: error instanceof Error ? error.name : 'UnknownError' });
  return { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' };
}

/** Returns a function that throws when it is called more than `limit` times within the window. */
export function rateLimit(limit: number, windowMs: number, message: string): () => void {
  const recent: number[] = [];
  return () => {
    const now = Date.now();
    while (recent.length > 0 && recent[0]! < now - windowMs) recent.shift();
    if (recent.length >= limit) throw new HttpError(429, 'RATE_LIMITED', message);
    recent.push(now);
  };
}

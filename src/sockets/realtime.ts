import type { Server as HttpServer } from 'node:http';
import { Server, type Namespace, type Socket } from 'socket.io';
import { z } from 'zod';
import { env } from '../config/env.js';
import { readPrincipal } from '../middleware/authenticate.js';
import { toSafeError } from '../middleware/error-handler.js';
import { markReceipt, requireMembership, sendMessage } from '../services/chat.service.js';
import type { AuthenticatedPrincipal } from '../types/auth.js';
import { HttpError } from '../utils/http-error.js';
import { verifyAccessToken } from '../utils/tokens.js';

/*
 * Two namespaces share one connection:
 *   /session  any active user; pushes account and permission changes to open tabs
 *   /chat     only users with Chat enabled
 * Presence is held in memory, so running several backend processes would need a shared adapter.
 */
let io: Server | undefined;
const onlineSockets = new Map<string, Set<string>>();

const room = (userId: string): string => `user:${userId}`;
const socketUserId = (socket: Socket): string => socket.data.userId as string;

async function requireActive(userId: string): Promise<AuthenticatedPrincipal> {
  const user = await readPrincipal(userId);
  if (!user?.isActive) throw new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  return user;
}

async function requireChat(userId: string): Promise<AuthenticatedPrincipal> {
  const user = await requireActive(userId);
  if (!user.chatEnabled) {
    throw new HttpError(403, 'MODULE_DISABLED', 'This module is not enabled for your account.');
  }
  return user;
}

function guard(namespace: Namespace, check: (userId: string) => Promise<unknown>): void {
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

export function startRealtime(server: HttpServer): Server {
  io = new Server(server, {
    cors: { origin: env.FRONTEND_URL, credentials: true },
    maxHttpBufferSize: 64 * 1024,
  });

  const session = io.of('/session');
  guard(session, requireActive);
  session.on('connection', async (socket) => {
    await socket.join(room(socketUserId(socket)));
    // Send the current state so a change made while this tab was offline is not missed.
    const user = await readPrincipal(socketUserId(socket)).catch(() => null);
    if (user) socket.emit('session:updated', { user });
  });

  const chat = io.of('/chat');
  guard(chat, requireChat);
  chat.on('connection', (socket) => registerChatSocket(chat, socket));
  return io;
}

function registerChatSocket(chat: Namespace, socket: Socket): void {
  const userId = socketUserId(socket);
  void socket.join(room(userId));

  const mine = onlineSockets.get(userId) ?? new Set<string>();
  mine.add(socket.id);
  onlineSockets.set(userId, mine);
  if (mine.size === 1) socket.broadcast.emit('presence', { userId, online: true });
  socket.emit('presence:snapshot', { userIds: [...onlineSockets.keys()] });

  socket.on('disconnect', () => {
    mine.delete(socket.id);
    if (mine.size === 0 && onlineSockets.get(userId) === mine) {
      onlineSockets.delete(userId);
      chat.emit('presence', { userId, online: false });
    }
  });

  // Access may have been removed between the handshake and joining the room.
  requireChat(userId).catch(() => socket.disconnect());

  const recentSends: number[] = [];
  const conversation = { conversationId: z.uuid() };

  handle(socket, 'message:send', z.object({
    ...conversation,
    clientId: z.uuid(),
    body: z.string().trim().min(1).max(4000),
  }).strict(), async (input) => {
    const now = Date.now();
    while (recentSends.length > 0 && recentSends[0]! < now - 10_000) recentSends.shift();
    if (recentSends.length >= 30) {
      throw new HttpError(429, 'RATE_LIMITED', 'You are sending messages too quickly.');
    }
    recentSends.push(now);
    const { message, recipientId, created } = await sendMessage(userId, input);
    if (created) chat.to([room(userId), room(recipientId)]).emit('message:new', { message });
    return { message };
  });

  const receiptSchema = z.object({ ...conversation, messageId: z.uuid() }).strict();
  for (const [event, read] of [['message:delivered', false], ['conversation:read', true]] as const) {
    handle(socket, event, receiptSchema, async (input) => {
      const { receipt, peerId, changed } = await markReceipt(userId, input, read);
      if (changed) chat.to([room(userId), room(peerId)]).emit('conversation:receipt', receipt);
      return {};
    });
  }

  handle(socket, 'typing', z.object({ ...conversation, isTyping: z.boolean() }).strict(), async (input) => {
    const { peer } = await requireMembership(userId, input.conversationId);
    chat.to(room(peer.id)).emit('typing', { ...input, userId });
    return {};
  });
}

/** Re-checks chat access against the database for every event, then replies through the acknowledgement. */
function handle<T>(socket: Socket, event: string, schema: z.ZodType<T>, action: (input: T) => Promise<object>): void {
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

/** Call after any account change so open sessions react immediately instead of at the next request. */
export async function publishAccountChange(userId: string): Promise<void> {
  if (!io) return;
  const user = await readPrincipal(userId);
  if (!user?.isActive) {
    io.of('/session').in(room(userId)).emit('session:ended');
    io.of('/session').in(room(userId)).disconnectSockets();
  } else {
    io.of('/session').in(room(userId)).emit('session:updated', { user });
  }
  if (!user?.isActive || !user.chatEnabled) io.of('/chat').in(room(userId)).disconnectSockets();
}

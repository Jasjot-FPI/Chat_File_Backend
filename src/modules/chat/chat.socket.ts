import type { Server as HttpServer } from 'node:http';
import { Server, type Namespace, type Socket } from 'socket.io';
import type { z } from 'zod';
import { env } from '../../config/env.js';
import { toSafeError } from '../../middleware/error-handler.js';
import type { AuthenticatedPrincipal } from '../../types/auth.js';
import { hasModule } from '../../utils/access.js';
import { HttpError } from '../../utils/http-error.js';
import { verifyAccessToken } from '../../utils/tokens.js';
import { readPrincipal } from '../auth/auth.model.js';
import { saveLastSeen, type MessageView } from './chat.model.js';
import { markReceipt, requireMembership, sendMessage } from './chat.service.js';
import { receiptEvent, sendMessageEvent, typingEvent } from './chat.validation.js';

/*
 * Two namespaces share one connection:
 *   /session  any active user; pushes account and permission changes to open tabs
 *   /chat     only the Super Admin and users with Chat enabled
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
  if (!hasModule(user, 'CHAT')) {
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

function recordLastSeen(userId: string, at: Date): void {
  saveLastSeen(userId, at).catch(() => console.error('Last seen could not be saved'));
}

function registerChatSocket(chat: Namespace, socket: Socket): void {
  const userId = socketUserId(socket);
  void socket.join(room(userId));

  const mine = onlineSockets.get(userId) ?? new Set<string>();
  mine.add(socket.id);
  onlineSockets.set(userId, mine);
  if (mine.size === 1) {
    socket.broadcast.emit('presence', { userId, online: true });
    recordLastSeen(userId, new Date()); // Without this, a restart of the server would lose the visit.
  }
  socket.emit('presence:snapshot', { userIds: [...onlineSockets.keys()] });

  socket.on('disconnect', () => {
    mine.delete(socket.id);
    if (mine.size === 0 && onlineSockets.get(userId) === mine) {
      onlineSockets.delete(userId);
      const lastSeenAt = new Date();
      chat.emit('presence', { userId, online: false, lastSeenAt });
      recordLastSeen(userId, lastSeenAt);
    }
  });

  // Access may have been removed between the handshake and joining the room.
  requireChat(userId).catch(() => socket.disconnect());

  const recentSends: number[] = [];

  handle(socket, 'message:send', sendMessageEvent, async (input) => {
    const now = Date.now();
    while (recentSends.length > 0 && recentSends[0]! < now - 10_000) recentSends.shift();
    if (recentSends.length >= 30) {
      throw new HttpError(429, 'RATE_LIMITED', 'You are sending messages too quickly.');
    }
    recentSends.push(now);
    const { message, recipientIds, created } = await sendMessage(userId, input);
    if (created) publishMessage(message, [userId, ...recipientIds]);
    return { message };
  });

  for (const [event, read] of [['message:delivered', false], ['conversation:read', true]] as const) {
    handle(socket, event, receiptEvent, async (input) => {
      const { receipt, otherIds, changed } = await markReceipt(userId, input, read);
      if (changed) chat.to([userId, ...otherIds].map(room)).emit('conversation:receipt', receipt);
      return {};
    });
  }

  handle(socket, 'typing', typingEvent, async (input) => {
    const { otherIds } = await requireMembership(userId, input.conversationId);
    // Without a room the event would reach everyone. A group can have a single member.
    if (otherIds.length > 0) chat.to(otherIds.map(room)).emit('typing', { ...input, userId });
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

export function publishMessage(message: MessageView, userIds: string[]): void {
  io?.of('/chat').to(userIds.map(room)).emit('message:new', { message });
}

/** After an edit, a deletion or a reaction. */
export function publishMessageChange(message: MessageView, userIds: string[]): void {
  io?.of('/chat').to(userIds.map(room)).emit('message:updated', { message });
}

/** Tells these users to reload their conversations, after a group or its members changed. */
export function publishConversationChange(conversationId: string, userIds: string[]): void {
  if (!io || userIds.length === 0) return;
  io.of('/chat').to(userIds.map(room)).emit('conversation:updated', { conversationId });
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
  if (!user?.isActive || !hasModule(user, 'CHAT')) io.of('/chat').in(room(userId)).disconnectSockets();
}

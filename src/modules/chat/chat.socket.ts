import type { Server as HttpServer } from 'node:http';
import { Server, type Namespace, type Socket } from 'socket.io';
import { env } from '../../config/env.js';
import { guard, handle, rateLimit, requireActive, requireChat, room, socketUserId } from '../../middleware/socket.js';
import { hasModule } from '../../utils/access.js';
import { readPrincipal } from '../auth/auth.model.js';
import { registerCalls } from '../calls/calls.socket.js';
import { saveLastSeen, type MessageView } from './chat.model.js';
import { markReceipt, requireMembership, sendMessage } from './chat.service.js';
import { receiptEvent, sendMessageEvent, typingEvent } from './chat.validation.js';

/*
 * Three namespaces share one connection:
 *   /session  any active user; pushes account and permission changes to open tabs
 *   /chat     only the Super Admin and users with Chat enabled
 *   /calls    voice and video calls, for the same people as /chat
 * Presence and calls are held in memory, so running several backend processes would need a shared adapter.
 */
let io: Server | undefined;
const onlineSockets = new Map<string, Set<string>>();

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
  registerCalls(io, publishMessage);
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

  const limitSends = rateLimit(30, 10_000, 'You are sending messages too quickly.');

  handle(socket, 'message:send', sendMessageEvent, async (input) => {
    limitSends();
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
  if (!user?.isActive || !hasModule(user, 'CHAT')) {
    for (const namespace of ['/chat', '/calls']) io.of(namespace).in(room(userId)).disconnectSockets();
  }
}

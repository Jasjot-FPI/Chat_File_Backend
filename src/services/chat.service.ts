import { Prisma, Role } from '@prisma/client';
import { prisma } from '../config/database.js';
import { HttpError } from '../utils/http-error.js';
import { getWorkspaceId } from './workspace.service.js';

const peerSelect = {
  id: true,
  displayName: true,
  email: true,
  role: true,
  isActive: true,
  chatEnabled: true,
} satisfies Prisma.UserSelect;

const messageSelect = {
  id: true,
  conversationId: true,
  senderId: true,
  clientId: true,
  body: true,
  createdAt: true,
} satisfies Prisma.MessageSelect;

export type MessageView = Prisma.MessageGetPayload<{ select: typeof messageSelect }>;
type Peer = Prisma.UserGetPayload<{ select: typeof peerSelect }>;

const conversationInclude = {
  members: { include: { user: { select: peerSelect } } },
  messages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: messageSelect },
} satisfies Prisma.ConversationInclude;
type ConversationRecord = Prisma.ConversationGetPayload<{ include: typeof conversationInclude }>;

const canChat = (user: Peer): boolean => user.role === Role.USER && user.isActive && user.chatEnabled;
const notFound = () => new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation was not found.');

export async function listContacts(userId: string, search = '') {
  return prisma.user.findMany({
    where: {
      id: { not: userId },
      role: Role.USER,
      isActive: true,
      chatEnabled: true,
      ...(search
        ? { OR: [
          { displayName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
        ] }
        : {}),
    },
    orderBy: { displayName: 'asc' },
    take: 50,
    select: { id: true, displayName: true, email: true },
  });
}

async function countUnread(userId: string, conversationIds: string[]): Promise<Map<string, number>> {
  if (conversationIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ conversationId: string; unread: number }[]>`
    SELECT m."conversationId", COUNT(*)::int AS unread
    FROM "Message" m
    JOIN "ConversationMember" cm ON cm."conversationId" = m."conversationId" AND cm."userId" = ${userId}::uuid
    WHERE m."conversationId" = ANY(${conversationIds}::uuid[])
      AND m."senderId" <> ${userId}::uuid
      AND (cm."lastReadAt" IS NULL OR m."createdAt" > cm."lastReadAt")
    GROUP BY m."conversationId"`;
  return new Map(rows.map((row) => [row.conversationId, row.unread]));
}

function toConversationView(conversation: ConversationRecord, userId: string, unreadCount: number) {
  const peerMember = conversation.members.find((member) => member.userId !== userId);
  if (!peerMember) throw notFound();
  const { id, displayName, email } = peerMember.user;
  return {
    id: conversation.id,
    peer: { id, displayName, email, available: canChat(peerMember.user) },
    peerDeliveredAt: peerMember.lastDeliveredAt,
    peerReadAt: peerMember.lastReadAt,
    lastMessage: conversation.messages[0] ?? null,
    unreadCount,
    updatedAt: conversation.updatedAt,
  };
}

/** Conversations without messages are left out: opening a chat should not notify the other person. */
export async function listConversations(userId: string) {
  const conversations = await prisma.conversation.findMany({
    where: { members: { some: { userId } }, messages: { some: {} } },
    include: conversationInclude,
    orderBy: { updatedAt: 'desc' },
  });
  const unread = await countUnread(userId, conversations.map((conversation) => conversation.id));
  return conversations.map((item) => toConversationView(item, userId, unread.get(item.id) ?? 0));
}

export async function openDirectConversation(userId: string, peerId: string) {
  if (userId === peerId) {
    throw new HttpError(400, 'INVALID_PEER', 'You cannot start a conversation with yourself.');
  }
  const peer = await prisma.user.findUnique({ where: { id: peerId }, select: peerSelect });
  if (!peer || !canChat(peer)) {
    throw new HttpError(404, 'PEER_UNAVAILABLE', 'This person is not available for chat.');
  }

  const organizationId = await getWorkspaceId();
  // The sorted key plus its unique index guarantees one conversation per pair of users.
  const directKey = [userId, peerId].sort().join(':');
  const where = { organizationId_directKey: { organizationId, directKey } };
  let conversation = await prisma.conversation.findUnique({ where, include: conversationInclude });
  if (!conversation) {
    try {
      conversation = await prisma.conversation.create({
        data: { organizationId, directKey, members: { create: [{ userId }, { userId: peerId }] } },
        include: conversationInclude,
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // The other person opened the same conversation at the same moment.
      conversation = await prisma.conversation.findUniqueOrThrow({ where, include: conversationInclude });
    }
  }
  const unread = await countUnread(userId, [conversation.id]);
  return toConversationView(conversation, userId, unread.get(conversation.id) ?? 0);
}

/** Every read or write of a conversation goes through this membership check. */
export async function requireMembership(userId: string, conversationId: string): Promise<{ peer: Peer }> {
  const members = await prisma.conversationMember.findMany({
    where: { conversationId },
    select: { userId: true, user: { select: peerSelect } },
  });
  const peer = members.find((member) => member.userId !== userId);
  if (!members.some((member) => member.userId === userId) || !peer) throw notFound();
  return { peer: peer.user };
}

export async function listMessages(userId: string, conversationId: string, options: { before?: string; limit: number }) {
  await requireMembership(userId, conversationId);
  let cursor: Prisma.MessageWhereInput = {};
  if (options.before) {
    const before = await prisma.message.findFirst({ where: { id: options.before, conversationId } });
    if (!before) throw new HttpError(404, 'MESSAGE_NOT_FOUND', 'Message was not found.');
    cursor = { OR: [
      { createdAt: { lt: before.createdAt } },
      { createdAt: before.createdAt, id: { lt: before.id } },
    ] };
  }
  const rows = await prisma.message.findMany({
    where: { conversationId, ...cursor },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: options.limit + 1,
    select: messageSelect,
  });
  return { messages: rows.slice(0, options.limit).reverse(), hasMore: rows.length > options.limit };
}

export async function sendMessage(
  senderId: string,
  input: { conversationId: string; body: string; clientId: string },
): Promise<{ message: MessageView; recipientId: string; created: boolean }> {
  const { peer } = await requireMembership(senderId, input.conversationId);
  const findExisting = () => prisma.message.findFirst({
    where: { senderId, clientId: input.clientId, conversationId: input.conversationId },
    select: messageSelect,
  });

  const existing = await findExisting();
  if (existing) return { message: existing, recipientId: peer.id, created: false };
  if (!canChat(peer)) {
    throw new HttpError(409, 'PEER_UNAVAILABLE', 'This person is no longer available for chat.');
  }

  const createdAt = new Date();
  try {
    const [message] = await prisma.$transaction([
      prisma.message.create({ data: { ...input, senderId, createdAt }, select: messageSelect }),
      prisma.conversation.update({ where: { id: input.conversationId }, data: { updatedAt: createdAt } }),
    ]);
    return { message, recipientId: peer.id, created: true };
  } catch (error) {
    const duplicate = isUniqueViolation(error) ? await findExisting() : null;
    if (!duplicate) throw error;
    return { message: duplicate, recipientId: peer.id, created: false };
  }
}

/** Moves the member's delivered (and optionally read) marker forward to a message; it never moves back. */
export async function markReceipt(userId: string, input: { conversationId: string; messageId: string }, read: boolean) {
  const { peer } = await requireMembership(userId, input.conversationId);
  const message = await prisma.message.findFirst({
    where: { id: input.messageId, conversationId: input.conversationId },
    select: { createdAt: true },
  });
  if (!message) throw new HttpError(404, 'MESSAGE_NOT_FOUND', 'Message was not found.');

  const member = { conversationId: input.conversationId, userId };
  const at = message.createdAt;
  const [delivered, seen] = await prisma.$transaction([
    prisma.conversationMember.updateMany({
      where: { ...member, OR: [{ lastDeliveredAt: null }, { lastDeliveredAt: { lt: at } }] },
      data: { lastDeliveredAt: at },
    }),
    prisma.conversationMember.updateMany({
      where: { ...member, OR: read ? [{ lastReadAt: null }, { lastReadAt: { lt: at } }] : [] },
      data: { lastReadAt: at },
    }),
  ]);
  const current = await prisma.conversationMember.findFirstOrThrow({
    where: member,
    select: { conversationId: true, userId: true, lastDeliveredAt: true, lastReadAt: true },
  });
  return { receipt: current, peerId: peer.id, changed: delivered.count + seen.count > 0 };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

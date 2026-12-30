import { Prisma, Role } from '@prisma/client';
import { prisma } from '../../config/database.js';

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

const conversationInclude = {
  members: { include: { user: { select: peerSelect } } },
  messages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: messageSelect },
} satisfies Prisma.ConversationInclude;

export type Peer = Prisma.UserGetPayload<{ select: typeof peerSelect }>;
export type MessageView = Prisma.MessageGetPayload<{ select: typeof messageSelect }>;
export type ConversationRecord = Prisma.ConversationGetPayload<{ include: typeof conversationInclude }>;

/** Active people who can use Chat: the Super Admin and users who have it enabled. */
export function findContacts(userId: string, search: string) {
  return prisma.user.findMany({
    where: {
      id: { not: userId },
      isActive: true,
      AND: [
        { OR: [{ role: Role.SUPER_ADMIN }, { chatEnabled: true }] },
        ...(search
          ? [{ OR: [
            { displayName: { contains: search, mode: 'insensitive' as const } },
            { email: { contains: search, mode: 'insensitive' as const } },
          ] }]
          : []),
      ],
    },
    orderBy: { displayName: 'asc' },
    take: 50,
    select: { id: true, displayName: true, email: true },
  });
}

export function findPeer(peerId: string) {
  return prisma.user.findUnique({ where: { id: peerId }, select: peerSelect });
}

export async function countUnread(userId: string, conversationIds: string[]): Promise<Map<string, number>> {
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

/** Leaves out conversations without messages. */
export function findConversations(userId: string) {
  return prisma.conversation.findMany({
    where: { members: { some: { userId } }, messages: { some: {} } },
    include: conversationInclude,
    orderBy: { updatedAt: 'desc' },
  });
}

/** The sorted key plus its unique index guarantees one conversation per pair of users. */
const directKeyOf = (userId: string, peerId: string): string => [userId, peerId].sort().join(':');

/** Finds or creates the conversation between two users. */
export async function findOrCreateDirectConversation(
  organizationId: string,
  userId: string,
  peerId: string,
): Promise<ConversationRecord> {
  const directKey = directKeyOf(userId, peerId);
  const where = { organizationId_directKey: { organizationId, directKey } };
  const existing = await prisma.conversation.findUnique({ where, include: conversationInclude });
  if (existing) return existing;
  try {
    return await prisma.conversation.create({
      data: { organizationId, directKey, members: { create: [{ userId }, { userId: peerId }] } },
      include: conversationInclude,
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // The other person opened the same conversation at the same moment.
    return prisma.conversation.findUniqueOrThrow({ where, include: conversationInclude });
  }
}

export function findMembers(conversationId: string) {
  return prisma.conversationMember.findMany({
    where: { conversationId },
    select: { userId: true, user: { select: peerSelect } },
  });
}

export function findMessage(conversationId: string, messageId: string) {
  return prisma.message.findFirst({ where: { id: messageId, conversationId }, select: { id: true, createdAt: true } });
}

/** Newest first; with a cursor, only messages older than it. */
export function findMessages(conversationId: string, before: { id: string; createdAt: Date } | null, take: number) {
  const cursor: Prisma.MessageWhereInput = before
    ? { OR: [
      { createdAt: { lt: before.createdAt } },
      { createdAt: before.createdAt, id: { lt: before.id } },
    ] }
    : {};
  return prisma.message.findMany({
    where: { conversationId, ...cursor },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take,
    select: messageSelect,
  });
}

export interface NewMessage { conversationId: string; body: string; clientId: string }

export function findSentMessage(senderId: string, { clientId, conversationId }: NewMessage) {
  return prisma.message.findFirst({ where: { senderId, clientId, conversationId }, select: messageSelect });
}

/** Stores the message and moves its conversation to the top of the list. */
export async function insertMessage(senderId: string, input: NewMessage): Promise<MessageView> {
  const createdAt = new Date();
  const [message] = await prisma.$transaction([
    prisma.message.create({ data: { ...input, senderId, createdAt }, select: messageSelect }),
    prisma.conversation.update({ where: { id: input.conversationId }, data: { updatedAt: createdAt } }),
  ]);
  return message;
}

/** Moves the markers forward to the given time; they never move back. Returns whether anything changed. */
export async function advanceReceipt(
  member: { conversationId: string; userId: string },
  at: Date,
  read: boolean,
): Promise<boolean> {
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
  return delivered.count + seen.count > 0;
}

export function getReceipt(member: { conversationId: string; userId: string }) {
  return prisma.conversationMember.findFirstOrThrow({
    where: member,
    select: { conversationId: true, userId: true, lastDeliveredAt: true, lastReadAt: true },
  });
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

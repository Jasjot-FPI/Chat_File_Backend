import { Prisma, Role } from '@prisma/client';
import { prisma } from '../../config/database.js';

const peerSelect = {
  id: true,
  displayName: true,
  email: true,
  role: true,
  isActive: true,
  chatEnabled: true,
  lastSeenAt: true,
} satisfies Prisma.UserSelect;

const messageSelect = {
  id: true,
  conversationId: true,
  senderId: true,
  clientId: true,
  body: true,
  createdAt: true,
  sender: { select: { displayName: true } },
  attachment: { select: { name: true, mimeType: true, sizeBytes: true } },
  replyTo: { select: {
    id: true, senderId: true, body: true, deletedAt: true, sender: { select: { displayName: true } }, attachment: { select: { name: true } },
  } },
  isForwarded: true,
  editedAt: true,
  deletedAt: true,
  reactions: { select: { userId: true, emoji: true, user: { select: { displayName: true } } } },
} satisfies Prisma.MessageSelect;

const notHiddenFor = (userId: string) => ({ hiddenFor: { none: { userId } } }) satisfies Prisma.MessageWhereInput;

const conversationInclude = (userId: string) => ({
  members: { include: { user: { select: peerSelect } }, orderBy: { user: { displayName: 'asc' } } },
  messages: { where: notHiddenFor(userId), orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: messageSelect },
}) satisfies Prisma.ConversationInclude;

export type Peer = Prisma.UserGetPayload<{ select: typeof peerSelect }>;
export type MessageView = Prisma.MessageGetPayload<{ select: typeof messageSelect }>;
export type ConversationRecord = Prisma.ConversationGetPayload<{ include: ReturnType<typeof conversationInclude> }>;

/** Active people who can use Chat: the Super Admin and users who have it enabled. */
const canChatWhere = {
  isActive: true,
  OR: [{ role: Role.SUPER_ADMIN }, { chatEnabled: true }],
} satisfies Prisma.UserWhereInput;

export function findContacts(userId: string, search: string) {
  return prisma.user.findMany({
    where: {
      id: { not: userId },
      AND: [
        canChatWhere,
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

export function countChatUsers(userIds: string[]) {
  return prisma.user.count({ where: { id: { in: userIds }, ...canChatWhere } });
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
      AND NOT EXISTS (SELECT 1 FROM "HiddenMessage" h WHERE h."messageId" = m."id" AND h."userId" = ${userId}::uuid)
      AND (cm."lastReadAt" IS NULL OR m."createdAt" > cm."lastReadAt")
    GROUP BY m."conversationId"`;
  return new Map(rows.map((row) => [row.conversationId, row.unread]));
}

/** Leaves out direct chats without messages. */
export function findConversations(userId: string) {
  return prisma.conversation.findMany({
    where: { members: { some: { userId } }, OR: [{ messages: { some: {} } }, { name: { not: null } }] },
    include: conversationInclude(userId),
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
  const existing = await prisma.conversation.findUnique({ where, include: conversationInclude(userId) });
  if (existing) return existing;
  try {
    return await prisma.conversation.create({
      data: { organizationId, directKey, members: { create: [{ userId }, { userId: peerId }] } },
      include: conversationInclude(userId),
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // The other person opened the same conversation at the same moment.
    return prisma.conversation.findUniqueOrThrow({ where, include: conversationInclude(userId) });
  }
}

const memberSelect = {
  userId: true,
  isAdmin: true,
  joinedAt: true,
  user: { select: peerSelect },
  conversation: { select: { name: true } },
} satisfies Prisma.ConversationMemberSelect;

export type Member = Prisma.ConversationMemberGetPayload<{ select: typeof memberSelect }>;

export function findMembers(conversationId: string): Promise<Member[]> {
  return prisma.conversationMember.findMany({ where: { conversationId }, select: memberSelect });
}

/** Joining counts as having read everything before it, so old messages are neither unread nor hold back the ticks. */
const newMember = (userId: string, now: Date, isAdmin = false) =>
  ({ userId, isAdmin, joinedAt: now, lastDeliveredAt: now, lastReadAt: now });

export function createGroup(organizationId: string, name: string, creatorId: string, memberIds: string[]) {
  const now = new Date();
  return prisma.conversation.create({
    data: {
      organizationId,
      name,
      members: { create: [newMember(creatorId, now, true), ...memberIds.map((id) => newMember(id, now))] },
    },
    include: conversationInclude(creatorId),
  });
}

export function renameGroup(id: string, name: string) {
  return prisma.conversation.update({ where: { id }, data: { name } });
}

export function addGroupMembers(conversationId: string, userIds: string[]) {
  const now = new Date();
  return prisma.conversationMember.createMany({
    data: userIds.map((userId) => ({ conversationId, ...newMember(userId, now) })),
    skipDuplicates: true,
  });
}

/**
 * Changes the members one request at a time per group. When the change leaves a group without an admin,
 * the member who joined first becomes admin.
 */
async function changeMembers(conversationId: string, change: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Conversation" WHERE "id" = ${conversationId}::uuid FOR UPDATE`;
    await change(tx);
    if (await tx.conversationMember.count({ where: { conversationId, isAdmin: true } }) > 0) return;
    const first = await tx.conversationMember.findFirst({ where: { conversationId }, orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }] });
    if (first) await tx.conversationMember.update({ where: { id: first.id }, data: { isAdmin: true } });
  });
}

export function setGroupAdmin(conversationId: string, userId: string, isAdmin: boolean) {
  return changeMembers(conversationId, (tx) => tx.conversationMember.updateMany({ where: { conversationId, userId }, data: { isAdmin } }));
}

export function removeGroupMember(conversationId: string, userId: string) {
  return changeMembers(conversationId, (tx) => tx.conversationMember.deleteMany({ where: { conversationId, userId } }));
}

export function findMessage(conversationId: string, messageId: string, since?: Date) {
  return prisma.message.findFirst({
    where: { id: messageId, conversationId, createdAt: since && { gte: since } },
    select: { id: true, createdAt: true },
  });
}

/** Newest first; with a cursor, only messages older than it. */
export function findMessages(
  userId: string,
  conversationId: string,
  before: { id: string; createdAt: Date } | null,
  take: number,
  since?: Date,
) {
  const cursor: Prisma.MessageWhereInput = before
    ? { OR: [
      { createdAt: { lt: before.createdAt } },
      { createdAt: before.createdAt, id: { lt: before.id } },
    ] }
    : {};
  return prisma.message.findMany({
    where: { conversationId, createdAt: since && { gte: since }, ...notHiddenFor(userId), ...cursor },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take,
    select: messageSelect,
  });
}

export function findAttachment(conversationId: string, messageId: string, since?: Date) {
  return prisma.messageAttachment.findFirst({
    where: { messageId, message: { conversationId, createdAt: since && { gte: since } } },
    select: { name: true, mimeType: true, storageKey: true },
  });
}

/** The body is empty when the message is a file. */
export interface NewMessage { conversationId: string; body: string; clientId: string; replyToId?: string; isForwarded?: boolean }
export interface NewAttachment { name: string; mimeType: string; sizeBytes: number; storageKey: string }

export function findSentMessage(senderId: string, { clientId, conversationId }: NewMessage) {
  return prisma.message.findFirst({ where: { senderId, clientId, conversationId }, select: messageSelect });
}

/** Stores the message and moves its conversation to the top of the list. */
export async function insertMessage(senderId: string, input: NewMessage, attachment?: NewAttachment): Promise<MessageView> {
  const createdAt = new Date();
  const [message] = await prisma.$transaction([
    prisma.message.create({
      data: { ...input, senderId, createdAt, attachment: attachment && { create: attachment } },
      select: messageSelect,
    }),
    prisma.conversation.update({ where: { id: input.conversationId }, data: { updatedAt: createdAt } }),
  ]);
  return message;
}

export function findVisibleMessage(userId: string, conversationId: string, messageId: string, since?: Date) {
  return prisma.message.findFirst({
    where: { id: messageId, conversationId, createdAt: since && { gte: since }, ...notHiddenFor(userId) },
    select: messageSelect,
  });
}

/** Newest first. Finds text and file names. */
export function searchMessages(userId: string, conversationId: string, query: string, since?: Date) {
  const contains = { contains: query, mode: 'insensitive' as const };
  return prisma.message.findMany({
    where: {
      conversationId,
      createdAt: since && { gte: since },
      deletedAt: null,
      ...notHiddenFor(userId),
      OR: [{ body: contains }, { attachment: { name: contains } }],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 50,
    select: messageSelect,
  });
}

const readMessage = (id: string) => prisma.message.findUniqueOrThrow({ where: { id }, select: messageSelect });

/** Does nothing when the message was deleted at the same moment. */
export async function editMessage(id: string, body: string): Promise<MessageView> {
  await prisma.message.updateMany({ where: { id, deletedAt: null }, data: { body, editedAt: new Date() } });
  return readMessage(id);
}

/** Removes the content but keeps the row, so everyone sees that a message was deleted. */
export async function clearMessage(id: string): Promise<MessageView> {
  await prisma.$transaction([
    prisma.messageAttachment.deleteMany({ where: { messageId: id } }),
    prisma.messageReaction.deleteMany({ where: { messageId: id } }),
    prisma.message.update({ where: { id }, data: { body: '', deletedAt: new Date() } }),
  ]);
  return readMessage(id);
}

export function hideMessage(userId: string, messageId: string) {
  return prisma.hiddenMessage.createMany({ data: { userId, messageId }, skipDuplicates: true });
}

export async function setReaction(userId: string, messageId: string, emoji: string | null): Promise<MessageView> {
  if (emoji === null) await prisma.messageReaction.deleteMany({ where: { messageId, userId } });
  else {
    await prisma.messageReaction.upsert({
      where: { messageId_userId: { messageId, userId } },
      create: { messageId, userId, emoji },
      update: { emoji },
    });
  }
  return readMessage(messageId);
}

export function updateMemberSettings(userId: string, conversationId: string, { pinned, archived }: { pinned?: boolean; archived?: boolean }) {
  return prisma.conversationMember.updateMany({
    where: { userId, conversationId },
    data: { pinnedAt: pinned === undefined ? undefined : pinned ? new Date() : null, isArchived: archived },
  });
}

export function saveLastSeen(userId: string, lastSeenAt: Date) {
  return prisma.user.updateMany({ where: { id: userId }, data: { lastSeenAt } });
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

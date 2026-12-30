import { beforeEach, describe, expect, test } from '@jest/globals';
import { Role } from '@prisma/client';
import {
  listContacts, listConversations, listMessages, markReceipt, openDirectConversation, requireMembership, sendMessage,
} from '../chat.service.js';
import { prisma, resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids, principal, prismaError } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
jest.mock('../../workspace/workspace.service.js', () => ({ getWorkspaceId: async () => '33333333-3333-4333-8333-333333333333' }));
beforeEach(resetDatabase);

const peer = principal({ id: ids.peer, displayName: 'Peer', email: 'peer@example.test' });
const at = new Date('2026-01-01T00:00:00Z');
const message = { id: ids.message, conversationId: ids.conversation, senderId: ids.user, clientId: ids.client, body: 'hi', createdAt: at };
const conversation = (peerUser = peer) => ({
  id: ids.conversation,
  updatedAt: at,
  members: [
    { userId: ids.user, user: principal(), lastDeliveredAt: null, lastReadAt: null },
    { userId: ids.peer, user: peerUser, lastDeliveredAt: at, lastReadAt: null },
  ],
  messages: [message],
});
const asMembers = (peerUser = peer) => prisma.conversationMember.findMany.mockResolvedValue(conversation(peerUser).members);

describe('listContacts', () => {
  test('returns the Super Admin and other active chat users', async () => {
    await listContacts(ids.user);
    expect(prisma.user.findMany.mock.calls[0]![0].where).toEqual({
      id: { not: ids.user }, isActive: true, AND: [{ OR: [{ role: Role.SUPER_ADMIN }, { chatEnabled: true }] }],
    });
  });
  test('searches name and email', async () => {
    await listContacts(ids.user, 'an');
    const contains = { contains: 'an', mode: 'insensitive' };
    expect(prisma.user.findMany.mock.calls[0]![0].where.AND).toEqual([
      { OR: [{ role: Role.SUPER_ADMIN }, { chatEnabled: true }] },
      { OR: [{ displayName: contains }, { email: contains }] },
    ]);
  });
});

describe('listConversations', () => {
  test('adds the peer, the last message and the unread count', async () => {
    prisma.conversation.findMany.mockResolvedValue([conversation()]);
    prisma.$queryRaw.mockResolvedValue([{ conversationId: ids.conversation, unread: 3 }]);
    await expect(listConversations(ids.user)).resolves.toEqual([{
      id: ids.conversation,
      peer: { id: ids.peer, displayName: 'Peer', email: 'peer@example.test', available: true },
      peerDeliveredAt: at,
      peerReadAt: null,
      lastMessage: message,
      unreadCount: 3,
      updatedAt: at,
    }]);
  });

  test('skips the unread query when there are no conversations', async () => {
    prisma.conversation.findMany.mockResolvedValue([]);
    await expect(listConversations(ids.user)).resolves.toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('openDirectConversation', () => {
  beforeEach(() => { prisma.$queryRaw.mockResolvedValue([]); });

  test('refuses a conversation with yourself', async () => {
    await expect(openDirectConversation(ids.user, ids.user)).rejects.toMatchObject({ status: 400, code: 'INVALID_PEER' });
  });

  test.each([
    ['unknown', null],
    ['inactive', { ...peer, isActive: false }],
    ['without chat', { ...peer, chatEnabled: false }],
    ['an inactive Super Admin', { ...peer, role: Role.SUPER_ADMIN, isActive: false }],
  ])('refuses a peer who is %s', async (_label, user) => {
    prisma.user.findUnique.mockResolvedValue(user);
    await expect(openDirectConversation(ids.user, ids.peer)).rejects.toMatchObject({ status: 404, code: 'PEER_UNAVAILABLE' });
    expect(prisma.conversation.create).not.toHaveBeenCalled();
  });

  test('accepts the Super Admin, who needs no chat setting', async () => {
    const admin = { ...peer, role: Role.SUPER_ADMIN, chatEnabled: false };
    prisma.user.findUnique.mockResolvedValue(admin);
    prisma.conversation.findUnique.mockResolvedValue(conversation(admin));
    await expect(openDirectConversation(ids.user, ids.peer)).resolves.toMatchObject({ peer: { id: ids.peer, available: true } });
  });

  test('returns the existing conversation, whoever opens it', async () => {
    prisma.user.findUnique.mockResolvedValue(peer);
    prisma.conversation.findUnique.mockResolvedValue(conversation());
    await expect(openDirectConversation(ids.user, ids.peer)).resolves.toMatchObject({ id: ids.conversation, unreadCount: 0 });
    await openDirectConversation(ids.peer, ids.user);
    const keys = prisma.conversation.findUnique.mock.calls.map(([query]) => query.where.organizationId_directKey.directKey);
    expect(keys).toEqual([`${ids.user}:${ids.peer}`, `${ids.user}:${ids.peer}`]);
    expect(prisma.conversation.create).not.toHaveBeenCalled();
  });

  test('creates a conversation with both members', async () => {
    prisma.user.findUnique.mockResolvedValue(peer);
    prisma.conversation.findUnique.mockResolvedValue(null);
    prisma.conversation.create.mockResolvedValue({ ...conversation(), messages: [] });
    await expect(openDirectConversation(ids.user, ids.peer)).resolves.toMatchObject({ lastMessage: null });
    expect(prisma.conversation.create.mock.calls[0]![0].data).toMatchObject({
      organizationId: ids.organization, members: { create: [{ userId: ids.user }, { userId: ids.peer }] },
    });
  });

  test('conflict: when the peer opens it at the same moment, their conversation is returned', async () => {
    prisma.user.findUnique.mockResolvedValue(peer);
    prisma.conversation.findUnique.mockResolvedValue(null);
    prisma.conversation.create.mockRejectedValue(prismaError('P2002'));
    prisma.conversation.findUniqueOrThrow.mockResolvedValue(conversation());
    await expect(openDirectConversation(ids.user, ids.peer)).resolves.toMatchObject({ id: ids.conversation });
  });

  test('other database errors are not treated as a conflict', async () => {
    prisma.user.findUnique.mockResolvedValue(peer);
    prisma.conversation.findUnique.mockResolvedValue(null);
    prisma.conversation.create.mockRejectedValue(prismaError('P2003'));
    await expect(openDirectConversation(ids.user, ids.peer)).rejects.toMatchObject({ code: 'P2003' });
    expect(prisma.conversation.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  test('a conversation without a second member is a 404', async () => {
    prisma.user.findUnique.mockResolvedValue(peer);
    prisma.conversation.findUnique.mockResolvedValue({ ...conversation(), members: conversation().members.slice(0, 1) });
    await expect(openDirectConversation(ids.user, ids.peer)).rejects.toMatchObject({ code: 'CONVERSATION_NOT_FOUND' });
  });
});

describe('requireMembership', () => {
  test('returns the other member', async () => {
    asMembers();
    await expect(requireMembership(ids.user, ids.conversation)).resolves.toEqual({ peer });
  });

  test.each([
    ['the conversation does not exist', []],
    ['the user is not a member', [{ userId: ids.peer, user: peer }]],
    ['there is no peer', [{ userId: ids.user, user: principal() }]],
  ])('is a 404 when %s', async (_label, members) => {
    prisma.conversationMember.findMany.mockResolvedValue(members);
    await expect(requireMembership(ids.user, ids.conversation)).rejects.toMatchObject({ status: 404, code: 'CONVERSATION_NOT_FOUND' });
  });
});

describe('listMessages', () => {
  test('returns a page oldest first and reports whether more exist', async () => {
    asMembers();
    prisma.message.findMany.mockResolvedValue([{ id: 'c' }, { id: 'b' }, { id: 'a' }]);
    await expect(listMessages(ids.user, ids.conversation, { limit: 2 })).resolves.toEqual({
      messages: [{ id: 'b' }, { id: 'c' }], hasMore: true,
    });
    expect(prisma.message.findMany.mock.calls[0]![0].take).toBe(3);
  });

  test('continues before a message, using the id to break ties', async () => {
    asMembers();
    prisma.message.findFirst.mockResolvedValue(message);
    prisma.message.findMany.mockResolvedValue([]);
    await expect(listMessages(ids.user, ids.conversation, { before: ids.message, limit: 2 })).resolves.toEqual({ messages: [], hasMore: false });
    expect(prisma.message.findMany.mock.calls[0]![0].where).toEqual({
      conversationId: ids.conversation, OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: ids.message } }],
    });
  });

  test('an unknown cursor is a 404', async () => {
    asMembers();
    prisma.message.findFirst.mockResolvedValue(null);
    await expect(listMessages(ids.user, ids.conversation, { before: ids.message, limit: 2 })).rejects.toMatchObject({ code: 'MESSAGE_NOT_FOUND' });
  });

  test('a non-member reads nothing', async () => {
    prisma.conversationMember.findMany.mockResolvedValue([]);
    await expect(listMessages(ids.user, ids.conversation, { limit: 2 })).rejects.toMatchObject({ status: 404 });
    expect(prisma.message.findMany).not.toHaveBeenCalled();
  });
});

describe('sendMessage', () => {
  const input = { conversationId: ids.conversation, body: 'hi', clientId: ids.client };

  test('stores the message and moves the conversation to the top', async () => {
    asMembers();
    prisma.message.findFirst.mockResolvedValue(null);
    prisma.message.create.mockResolvedValue(message);
    await expect(sendMessage(ids.user, input)).resolves.toEqual({ message, recipientId: ids.peer, created: true });
    const { createdAt, ...data } = prisma.message.create.mock.calls[0]![0].data;
    expect(data).toEqual({ ...input, senderId: ids.user });
    expect(prisma.conversation.update).toHaveBeenCalledWith({ where: { id: ids.conversation }, data: { updatedAt: createdAt } });
  });

  test('conflict: a retried message returns the stored one, even after the peer left', async () => {
    asMembers({ ...peer, isActive: false });
    prisma.message.findFirst.mockResolvedValue(message);
    await expect(sendMessage(ids.user, input)).resolves.toEqual({ message, recipientId: ids.peer, created: false });
    expect(prisma.message.create).not.toHaveBeenCalled();
  });

  test('conflict: simultaneous retries store the message once', async () => {
    asMembers();
    prisma.message.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(message);
    prisma.message.create.mockRejectedValue(prismaError('P2002'));
    await expect(sendMessage(ids.user, input)).resolves.toEqual({ message, recipientId: ids.peer, created: false });
  });

  test('conflict: a client id already used in another conversation is an error', async () => {
    asMembers();
    prisma.message.findFirst.mockResolvedValue(null);
    prisma.message.create.mockRejectedValue(prismaError('P2002'));
    await expect(sendMessage(ids.user, input)).rejects.toMatchObject({ code: 'P2002' });
  });

  test('conflict: an unavailable peer is a 409', async () => {
    asMembers({ ...peer, chatEnabled: false });
    prisma.message.findFirst.mockResolvedValue(null);
    await expect(sendMessage(ids.user, input)).rejects.toMatchObject({ status: 409, code: 'PEER_UNAVAILABLE' });
    expect(prisma.message.create).not.toHaveBeenCalled();
  });

  test('other database errors are passed on without looking for a duplicate', async () => {
    asMembers();
    prisma.message.findFirst.mockResolvedValue(null);
    prisma.message.create.mockRejectedValue(prismaError('P2003'));
    await expect(sendMessage(ids.user, input)).rejects.toMatchObject({ code: 'P2003' });
    expect(prisma.message.findFirst).toHaveBeenCalledTimes(1);
  });
});

describe('markReceipt', () => {
  const input = { conversationId: ids.conversation, messageId: ids.message };
  const receipt = { conversationId: ids.conversation, userId: ids.user, lastDeliveredAt: at, lastReadAt: at };

  test.each([
    [true, [{ lastReadAt: null }, { lastReadAt: { lt: at } }]],
    [false, []],
  ])('with read=%p only moves markers forward', async (read, readFilter) => {
    asMembers();
    prisma.message.findFirst.mockResolvedValue({ createdAt: at });
    prisma.conversationMember.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    prisma.conversationMember.findFirstOrThrow.mockResolvedValue(receipt);
    await expect(markReceipt(ids.user, input, read)).resolves.toEqual({ receipt, peerId: ids.peer, changed: true });
    const [delivered, seen] = prisma.conversationMember.updateMany.mock.calls.map(([query]) => query.where);
    expect(delivered.OR).toEqual([{ lastDeliveredAt: null }, { lastDeliveredAt: { lt: at } }]);
    expect(seen.OR).toEqual(readFilter);
  });

  test('conflict: a late receipt for an older message changes nothing', async () => {
    asMembers();
    prisma.message.findFirst.mockResolvedValue({ createdAt: at });
    prisma.conversationMember.updateMany.mockResolvedValue({ count: 0 });
    prisma.conversationMember.findFirstOrThrow.mockResolvedValue(receipt);
    await expect(markReceipt(ids.user, input, true)).resolves.toMatchObject({ changed: false });
  });

  test('an unknown message is a 404', async () => {
    asMembers();
    prisma.message.findFirst.mockResolvedValue(null);
    await expect(markReceipt(ids.user, input, true)).rejects.toMatchObject({ status: 404, code: 'MESSAGE_NOT_FOUND' });
  });
});

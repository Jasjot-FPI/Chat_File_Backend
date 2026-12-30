import { randomUUID } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from '@jest/globals';
import { Role } from '@prisma/client';
import {
  addGroupMembers, createGroup, getAttachment, listContacts, listConversations, listMessages, markReceipt, openDirectConversation,
  removeGroupMember, renameGroup, requireMembership, sendAttachment, sendMessage, setGroupAdmin,
} from '../chat.service.js';
import { storagePath } from '../../../config/storage.js';
import { prisma, resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids, principal, prismaError } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
jest.mock('../../workspace/workspace.service.js', () => ({ getWorkspaceId: async () => '33333333-3333-4333-8333-333333333333' }));
beforeEach(resetDatabase);

const peer = principal({ id: ids.peer, displayName: 'Peer', email: 'peer@example.test' });
const at = new Date('2026-01-01T00:00:00Z');
const message = { id: ids.message, conversationId: ids.conversation, senderId: ids.user, clientId: ids.client, body: 'hi', createdAt: at };
const direct = { isAdmin: false, joinedAt: at, conversation: { name: null } };
const conversation = (peerUser = peer) => ({
  id: ids.conversation,
  name: null,
  updatedAt: at,
  members: [
    { userId: ids.user, user: principal(), ...direct, lastDeliveredAt: null, lastReadAt: null },
    { userId: ids.peer, user: peerUser, ...direct, lastDeliveredAt: at, lastReadAt: null },
  ],
  messages: [message],
});
const asMembers = (peerUser = peer) => prisma.conversationMember.findMany.mockResolvedValue(conversation(peerUser).members);

describe('listContacts', () => {
  test('returns the Super Admin and other active chat users', async () => {
    await listContacts(ids.user);
    expect(prisma.user.findMany.mock.calls[0]![0].where).toEqual({
      id: { not: ids.user }, AND: [{ isActive: true, OR: [{ role: Role.SUPER_ADMIN }, { chatEnabled: true }] }],
    });
  });
  test('searches name and email', async () => {
    await listContacts(ids.user, 'an');
    const contains = { contains: 'an', mode: 'insensitive' };
    expect(prisma.user.findMany.mock.calls[0]![0].where.AND).toEqual([
      { isActive: true, OR: [{ role: Role.SUPER_ADMIN }, { chatEnabled: true }] },
      { OR: [{ displayName: contains }, { email: contains }] },
    ]);
  });
});

describe('listConversations', () => {
  test('adds the peer, the last message and the unread count', async () => {
    const stored = conversation({ ...peer, lastSeenAt: at } as typeof peer);
    Object.assign(stored.members[0]!, { pinnedAt: at, isArchived: false });
    prisma.conversation.findMany.mockResolvedValue([stored]);
    prisma.$queryRaw.mockResolvedValue([{ conversationId: ids.conversation, unread: 3 }]);
    await expect(listConversations(ids.user)).resolves.toEqual([{
      id: ids.conversation,
      group: null,
      peer: { id: ids.peer, displayName: 'Peer', email: 'peer@example.test', available: true, lastSeenAt: at },
      pinned: true,
      archived: false,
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
    await expect(requireMembership(ids.user, ids.conversation)).resolves.toMatchObject({
      me: { userId: ids.user }, otherIds: [ids.peer], isGroup: false, since: undefined,
    });
  });

  test.each([
    ['the conversation does not exist', []],
    ['the user is not a member', [{ ...direct, userId: ids.peer, user: peer }]],
    ['there is no peer', [{ ...direct, userId: ids.user, user: principal() }]],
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
      conversationId: ids.conversation, hiddenFor: { none: { userId: ids.user } }, OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: ids.message } }],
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
    await expect(sendMessage(ids.user, input)).resolves.toEqual({ message, recipientIds: [ids.peer], created: true });
    const { createdAt, ...data } = prisma.message.create.mock.calls[0]![0].data;
    expect(data).toEqual({ ...input, senderId: ids.user });
    expect(prisma.conversation.update).toHaveBeenCalledWith({ where: { id: ids.conversation }, data: { updatedAt: createdAt } });
  });

  test('a reply must refer to a message of the same chat', async () => {
    asMembers();
    prisma.message.findFirst.mockResolvedValue(null);
    await expect(sendMessage(ids.user, { ...input, replyToId: ids.message })).rejects.toMatchObject({ code: 'MESSAGE_NOT_FOUND' });
    prisma.message.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: ids.message });
    prisma.message.create.mockResolvedValue(message);
    await sendMessage(ids.user, { ...input, replyToId: ids.message });
    expect(prisma.message.findFirst.mock.lastCall![0].where).toMatchObject({ id: ids.message, conversationId: ids.conversation });
    expect(prisma.message.create.mock.calls[0]![0].data).toMatchObject({ replyToId: ids.message });
  });

  test('conflict: a retried message returns the stored one, even after the peer left', async () => {
    asMembers({ ...peer, isActive: false });
    prisma.message.findFirst.mockResolvedValue(message);
    await expect(sendMessage(ids.user, input)).resolves.toEqual({ message, recipientIds: [ids.peer], created: false });
    expect(prisma.message.create).not.toHaveBeenCalled();
  });

  test('conflict: simultaneous retries store the message once', async () => {
    asMembers();
    prisma.message.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(message);
    prisma.message.create.mockRejectedValue(prismaError('P2002'));
    await expect(sendMessage(ids.user, input)).resolves.toEqual({ message, recipientIds: [ids.peer], created: false });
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

describe('sendAttachment', () => {
  const input = { conversationId: ids.conversation, clientId: ids.client };
  async function uploaded(originalname: string, content: string | Buffer) {
    await mkdir(storagePath, { recursive: true });
    const filename = randomUUID();
    await writeFile(join(storagePath, filename), content);
    return { originalname, filename, size: content.length };
  }
  const isStored = (filename: string) => access(join(storagePath, filename)).then(() => true, () => false);

  test.each([
    ['photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png'],
    ['page.html', '<script>', 'application/octet-stream'],
    ['fake.png', '<script>', 'application/octet-stream'],
  ])('stores %s with the type found in its content', async (name, content, mimeType) => {
    asMembers();
    prisma.message.findFirst.mockResolvedValue(null);
    prisma.message.create.mockResolvedValue(message);
    const upload = await uploaded(name, content);
    await expect(sendAttachment(ids.user, input, upload)).resolves.toEqual({ message, recipientIds: [ids.peer], created: true });
    expect(prisma.message.create.mock.calls[0]![0].data).toMatchObject({
      ...input, senderId: ids.user, body: '', attachment: { create: { name, mimeType, sizeBytes: upload.size, storageKey: upload.filename } },
    });
    expect(await isStored(upload.filename)).toBe(true);
  });

  test('conflict: a retry returns the first message and removes the second copy of the file', async () => {
    asMembers();
    prisma.message.findFirst.mockResolvedValue(message);
    const upload = await uploaded('a.txt', 'a');
    await expect(sendAttachment(ids.user, input, upload)).resolves.toMatchObject({ created: false });
    expect(await isStored(upload.filename)).toBe(false);
  });

  test('conflict: the file is removed when the peer is unavailable or the name is invalid', async () => {
    asMembers({ ...peer, chatEnabled: false });
    prisma.message.findFirst.mockResolvedValue(null);
    const [upload, badName] = [await uploaded('a.txt', 'a'), await uploaded('a/b.txt', 'a')];
    await expect(sendAttachment(ids.user, input, upload)).rejects.toMatchObject({ code: 'PEER_UNAVAILABLE' });
    await expect(sendAttachment(ids.user, input, badName)).rejects.toMatchObject({ code: 'INVALID_NAME' });
    expect(await isStored(upload.filename)).toBe(false);
    expect(await isStored(badName.filename)).toBe(false);
  });
});

describe('getAttachment', () => {
  const file = { name: 'a.txt', mimeType: 'text/plain', storageKey: 'key' };

  test('returns the file to a member', async () => {
    asMembers();
    prisma.messageAttachment.findFirst.mockResolvedValue(file);
    await expect(getAttachment(ids.user, ids.conversation, ids.message)).resolves.toEqual(file);
    expect(prisma.messageAttachment.findFirst.mock.calls[0]![0].where).toEqual({ messageId: ids.message, message: { conversationId: ids.conversation } });
  });

  test('is a 404 for people outside the chat and for messages without a file', async () => {
    prisma.conversationMember.findMany.mockResolvedValue([]);
    await expect(getAttachment(ids.user, ids.conversation, ids.message)).rejects.toMatchObject({ code: 'CONVERSATION_NOT_FOUND' });
    expect(prisma.messageAttachment.findFirst).not.toHaveBeenCalled();
    asMembers();
    prisma.messageAttachment.findFirst.mockResolvedValue(null);
    await expect(getAttachment(ids.user, ids.conversation, ids.message)).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' });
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
    await expect(markReceipt(ids.user, input, read)).resolves.toEqual({ receipt, otherIds: [ids.peer], changed: true });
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

describe('groups', () => {
  const third = principal({ id: ids.client, displayName: 'Third', email: 'third@example.test' });
  const joined = new Date('2026-01-02T00:00:00Z');
  const groupMember = (user = principal(), isAdmin = false) => ({
    userId: user.id, user, isAdmin, joinedAt: joined, lastDeliveredAt: joined, lastReadAt: joined, conversation: { name: 'Team' },
  });
  const asGroup = (meIsAdmin: boolean, ...others: ReturnType<typeof principal>[]) => prisma.conversationMember.findMany.mockResolvedValue(
    [groupMember(principal(), meIsAdmin), ...others.map((user) => groupMember(user))],
  );
  const group = (createdAt = joined) => ({
    id: ids.conversation, name: 'Team', updatedAt: at, members: [groupMember(principal(), true), groupMember(peer)],
    messages: [{ ...message, createdAt }],
  });

  test('are listed with their members and without a peer', async () => {
    prisma.conversation.findMany.mockResolvedValue([group()]);
    prisma.$queryRaw.mockResolvedValue([]);
    const [view] = await listConversations(ids.user);
    expect(view).toMatchObject({ peer: null, group: { name: 'Team' }, lastMessage: { id: ids.message } });
    expect(view!.group!.members[1]).toEqual({
      id: ids.peer, displayName: 'Peer', email: 'peer@example.test', available: true, isAdmin: false, lastDeliveredAt: joined, lastReadAt: joined,
    });
  });

  test('do not show messages from before the member joined', async () => {
    prisma.conversation.findMany.mockResolvedValue([group(at)]);
    prisma.$queryRaw.mockResolvedValue([]);
    expect((await listConversations(ids.user))[0]!.lastMessage).toBeNull();

    asGroup(false, peer);
    prisma.message.findMany.mockResolvedValue([]);
    await listMessages(ids.user, ids.conversation, { limit: 2 });
    expect(prisma.message.findMany.mock.calls[0]![0].where).toEqual({
      conversationId: ids.conversation, createdAt: { gte: joined }, hiddenFor: { none: { userId: ids.user } },
    });

    prisma.messageAttachment.findFirst.mockResolvedValue({});
    await getAttachment(ids.user, ids.conversation, ids.message);
    expect(prisma.messageAttachment.findFirst.mock.calls[0]![0].where.message).toEqual({ conversationId: ids.conversation, createdAt: { gte: joined } });
  });

  test('deliver a message to every other member, even when one of them is unavailable', async () => {
    asGroup(false, { ...peer, isActive: false }, third);
    prisma.message.findFirst.mockResolvedValue(null);
    prisma.message.create.mockResolvedValue(message);
    await expect(sendMessage(ids.user, { conversationId: ids.conversation, body: 'hi', clientId: ids.client }))
      .resolves.toEqual({ message, recipientIds: [ids.peer, ids.client], created: true });
  });

  test('still work for the last member', async () => {
    asGroup(true);
    await expect(requireMembership(ids.user, ids.conversation)).resolves.toMatchObject({ isGroup: true, otherIds: [] });
  });

  describe('createGroup', () => {
    test('makes the creator the only admin and ignores repeated people', async () => {
      prisma.user.count.mockResolvedValue(1);
      prisma.conversation.create.mockResolvedValue(group());
      await expect(createGroup(ids.user, { name: 'Team', memberIds: [ids.peer, ids.peer, ids.user] }))
        .resolves.toMatchObject({ conversation: { id: ids.conversation }, memberIds: [ids.user, ids.peer] });
      const { data } = prisma.conversation.create.mock.calls[0]![0];
      expect(data).toMatchObject({ name: 'Team', members: { create: [{ userId: ids.user, isAdmin: true }, { userId: ids.peer, isAdmin: false }] } });
      expect(data.directKey).toBeUndefined();
    });

    test('needs someone else', async () => {
      await expect(createGroup(ids.user, { name: 'Team', memberIds: [ids.user] })).rejects.toMatchObject({ status: 400, code: 'NO_MEMBERS' });
    });

    test('conflict: refuses people who cannot chat, and too many people', async () => {
      prisma.user.count.mockResolvedValue(0);
      await expect(createGroup(ids.user, { name: 'Team', memberIds: [ids.peer] })).rejects.toMatchObject({ status: 409, code: 'PEER_UNAVAILABLE' });
      const many = Array.from({ length: 100 }, (_, index) => String(index));
      await expect(createGroup(ids.user, { name: 'Team', memberIds: many })).rejects.toMatchObject({ status: 409, code: 'GROUP_FULL' });
      expect(prisma.conversation.create).not.toHaveBeenCalled();
    });
  });

  test.each([
    ['rename', () => renameGroup(ids.user, ids.conversation, 'New')],
    ['add', () => addGroupMembers(ids.user, ids.conversation, [ids.client])],
    ['remove', () => removeGroupMember(ids.user, ids.conversation, ids.peer)],
    ['promote', () => setGroupAdmin(ids.user, ids.conversation, ids.peer, true)],
  ])('only admins can %s, and never in a direct chat', async (_label, action) => {
    asGroup(false, peer);
    await expect(action()).rejects.toMatchObject({ status: 403, code: 'NOT_GROUP_ADMIN' });
    asMembers();
    await expect(action()).rejects.toMatchObject({ status: 404, code: 'CONVERSATION_NOT_FOUND' });
    prisma.conversationMember.findMany.mockResolvedValue([]);
    await expect(action()).rejects.toMatchObject({ status: 404, code: 'CONVERSATION_NOT_FOUND' });
  });

  test('renaming informs every member', async () => {
    asGroup(true, peer);
    await expect(renameGroup(ids.user, ids.conversation, 'New')).resolves.toEqual([ids.user, ids.peer]);
    expect(prisma.conversation.update).toHaveBeenCalledWith({ where: { id: ids.conversation }, data: { name: 'New' } });
  });

  test('adding skips people who are already in the group', async () => {
    asGroup(true, peer);
    prisma.user.count.mockResolvedValue(1);
    await expect(addGroupMembers(ids.user, ids.conversation, [ids.peer, ids.client])).resolves.toEqual([ids.user, ids.peer, ids.client]);
    expect(prisma.conversationMember.createMany.mock.calls[0]![0].data).toMatchObject([{ userId: ids.client, isAdmin: false }]);
    await expect(addGroupMembers(ids.user, ids.conversation, [ids.peer])).resolves.toEqual([]);
    expect(prisma.conversationMember.createMany).toHaveBeenCalledTimes(1);
  });

  test('an admin can promote and remove a member, but not a stranger or themselves as admin', async () => {
    asGroup(true, peer);
    prisma.conversationMember.count.mockResolvedValue(1);
    await expect(setGroupAdmin(ids.user, ids.conversation, ids.peer, true)).resolves.toEqual([ids.user, ids.peer]);
    await expect(removeGroupMember(ids.user, ids.conversation, ids.peer)).resolves.toEqual([ids.user, ids.peer]);
    expect(prisma.conversationMember.deleteMany).toHaveBeenCalledWith({ where: { conversationId: ids.conversation, userId: ids.peer } });
    await expect(removeGroupMember(ids.user, ids.conversation, ids.client)).rejects.toMatchObject({ code: 'MEMBER_NOT_FOUND' });
    await expect(setGroupAdmin(ids.user, ids.conversation, ids.user, false)).rejects.toMatchObject({ code: 'MEMBER_NOT_FOUND' });
  });

  test('anyone can leave, and a group without an admin gets a new one', async () => {
    asGroup(false, peer);
    prisma.conversationMember.count.mockResolvedValue(0);
    prisma.conversationMember.findFirst.mockResolvedValueOnce({ id: 'oldest' });
    await expect(removeGroupMember(ids.user, ids.conversation, ids.user)).resolves.toEqual([ids.user, ids.peer]);
    expect(prisma.conversationMember.update).toHaveBeenCalledWith({ where: { id: 'oldest' }, data: { isAdmin: true } });
    await removeGroupMember(ids.user, ids.conversation, ids.user); // nobody is left to promote
    expect(prisma.conversationMember.update).toHaveBeenCalledTimes(1);
  });
});

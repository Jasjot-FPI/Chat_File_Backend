import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from '@jest/globals';
import {
  deleteForEveryone, deleteForMe, editMessage, forwardMessage, reactToMessage, searchMessages, updateChatSettings,
} from '../chat-message.service.js';
import { storagePath } from '../../../config/storage.js';
import { prisma, resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids, principal } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
jest.mock('../../workspace/workspace.service.js', () => ({ getWorkspaceId: async () => '33333333-3333-4333-8333-333333333333' }));

const target = [ids.user, ids.conversation, ids.message] as const;
const everyone = [ids.user, ids.peer];
const joined = new Date('2026-01-01T00:00:00Z');
const updated = { id: ids.message, body: 'after' };
const stored = (overrides = {}) => ({
  id: ids.message, conversationId: ids.conversation, senderId: ids.user, body: 'hi', createdAt: new Date(), attachment: null, isForwarded: false, deletedAt: null, ...overrides,
});
const have = (overrides = {}) => prisma.message.findFirst.mockResolvedValue(stored(overrides));
function inChat(name: string | null = null, isAdmin = false) {
  prisma.conversationMember.findMany.mockResolvedValue([
    { userId: ids.user, user: principal(), isAdmin, joinedAt: joined, conversation: { name } },
    { userId: ids.peer, user: principal({ id: ids.peer }), isAdmin: false, joinedAt: joined, conversation: { name } },
  ]);
}

beforeEach(() => {
  resetDatabase();
  inChat();
  have();
  prisma.message.findUniqueOrThrow.mockResolvedValue(updated);
});

test.each([
  ['edit', () => editMessage(...target, 'x')],
  ['delete for everyone', () => deleteForEveryone(...target)],
  ['delete for me', () => deleteForMe(...target)],
  ['react', () => reactToMessage(...target, '👍')],
  ['forward', () => forwardMessage(...target, [ids.conversation])],
])('%s needs membership and a visible message', async (_label, action) => {
  prisma.message.findFirst.mockResolvedValue(null);
  await expect(action()).rejects.toMatchObject({ status: 404, code: 'MESSAGE_NOT_FOUND' });
  prisma.conversationMember.findMany.mockResolvedValue([]);
  await expect(action()).rejects.toMatchObject({ status: 404, code: 'CONVERSATION_NOT_FOUND' });
});

test.each([
  ['edited', () => editMessage(...target, 'x')],
  ['deleted again', () => deleteForEveryone(...target)],
  ['reacted to', () => reactToMessage(...target, '👍')],
  ['forwarded', () => forwardMessage(...target, [ids.conversation])],
])('conflict: a deleted message cannot be %s', async (_label, action) => {
  have({ deletedAt: new Date() });
  await expect(action()).rejects.toMatchObject({ status: 409, code: 'MESSAGE_DELETED' });
});

test('messages from before joining a group, and hidden ones, are not visible', async () => {
  inChat('Team');
  await reactToMessage(...target, '👍');
  expect(prisma.message.findFirst.mock.calls[0]![0].where).toEqual({
    id: ids.message, conversationId: ids.conversation, createdAt: { gte: joined }, hiddenFor: { none: { userId: ids.user } },
  });
});

describe('editing', () => {
  test('changes an own text message', async () => {
    await expect(editMessage(...target, 'after')).resolves.toEqual({ message: updated, memberIds: everyone });
    expect(prisma.message.updateMany).toHaveBeenCalledWith({ where: { id: ids.message, deletedAt: null }, data: { body: 'after', editedAt: expect.any(Date) } });
  });
  test.each([
    ['of someone else', { senderId: ids.peer }, 'NOT_EDITABLE'],
    ['that is a file', { attachment: {} }, 'NOT_EDITABLE'],
    ['that was forwarded', { isForwarded: true }, 'NOT_EDITABLE'],
    ['older than 15 minutes', { createdAt: new Date(Date.now() - 16 * 60_000) }, 'EDIT_TOO_LATE'],
  ])('refuses a message %s', async (_label, overrides, code) => {
    have(overrides);
    await expect(editMessage(...target, 'x')).rejects.toMatchObject({ code });
    expect(prisma.message.updateMany).not.toHaveBeenCalled();
  });
});

describe('files', () => {
  const attachment = { name: 'a.txt', mimeType: 'text/plain', sizeBytes: 1 };
  const isStored = (key: string) => access(join(storagePath, key)).then(() => true, () => false);
  let storageKey: string;
  beforeEach(async () => {
    storageKey = randomUUID();
    await mkdir(storagePath, { recursive: true });
    await writeFile(join(storagePath, storageKey), 'a');
    have({ body: '', attachment });
    prisma.messageAttachment.findFirst.mockResolvedValue({ ...attachment, storageKey });
  });

  test('are removed from the disk when the message is deleted for everyone', async () => {
    await expect(deleteForEveryone(...target)).resolves.toEqual({ message: updated, memberIds: everyone });
    expect(prisma.messageAttachment.deleteMany).toHaveBeenCalledWith({ where: { messageId: ids.message } });
    expect(prisma.message.update.mock.calls[0]![0].data).toEqual({ body: '', deletedAt: expect.any(Date) });
    expect(await isStored(storageKey)).toBe(false);
  });

  test('are copied when forwarded', async () => {
    prisma.message.findFirst.mockResolvedValueOnce(stored({ body: '', attachment })).mockResolvedValue(null);
    prisma.message.create.mockResolvedValue(updated);
    await expect(forwardMessage(...target, [ids.folder])).resolves.toEqual({ sent: [{ message: updated, memberIds: everyone }], failed: 0 });
    const { data } = prisma.message.create.mock.calls[0]![0];
    expect(data).toMatchObject({ conversationId: ids.folder, isForwarded: true, attachment: { create: attachment } });
    const copy = data.attachment.create.storageKey;
    expect(copy).not.toBe(storageKey);
    expect(await readFile(join(storagePath, copy), 'utf8')).toBe('a');
  });

  test('conflict: a failed forward leaves no copy behind', async () => {
    prisma.message.findFirst.mockResolvedValueOnce(stored({ body: '', attachment })).mockResolvedValue(null);
    prisma.message.create.mockRejectedValue(new Error('down'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(forwardMessage(...target, [ids.folder])).resolves.toEqual({ sent: [], failed: 1 });
    expect(await isStored(prisma.message.create.mock.calls[0]![0].data.attachment.create.storageKey)).toBe(false);
    expect(await isStored(storageKey)).toBe(true);
    log.mockRestore();
  });
});

test('forwarding continues when one chat is not available, and ignores repeated chats', async () => {
  prisma.message.findFirst.mockResolvedValueOnce(stored()).mockResolvedValue(null);
  prisma.message.create.mockResolvedValue(updated);
  const members = await prisma.conversationMember.findMany();
  prisma.conversationMember.findMany.mockResolvedValueOnce(members).mockResolvedValueOnce([]).mockResolvedValue(members);
  await expect(forwardMessage(...target, [ids.folder, ids.otherFolder, ids.otherFolder])).resolves.toMatchObject({ sent: [{}], failed: 1 });
  expect(prisma.message.create).toHaveBeenCalledTimes(1);
});

test('only the sender, or an admin of the group, can delete for everyone', async () => {
  have({ senderId: ids.peer });
  await expect(deleteForEveryone(...target)).rejects.toMatchObject({ status: 403, code: 'NOT_YOUR_MESSAGE' });
  inChat('Team');
  await expect(deleteForEveryone(...target)).rejects.toMatchObject({ code: 'NOT_YOUR_MESSAGE' });
  inChat('Team', true);
  await expect(deleteForEveryone(...target)).resolves.toMatchObject({ message: updated });
});

test('deleting for me hides the message only for this user', async () => {
  await deleteForMe(...target);
  expect(prisma.hiddenMessage.createMany).toHaveBeenCalledWith({ data: { userId: ids.user, messageId: ids.message }, skipDuplicates: true });
  expect(prisma.message.update).not.toHaveBeenCalled();
});

test('a reaction replaces the earlier one, and null removes it', async () => {
  await reactToMessage(...target, '👍');
  expect(prisma.messageReaction.upsert.mock.calls[0]![0]).toMatchObject({ create: { emoji: '👍', userId: ids.user }, update: { emoji: '👍' } });
  await reactToMessage(...target, null);
  expect(prisma.messageReaction.deleteMany).toHaveBeenCalledWith({ where: { messageId: ids.message, userId: ids.user } });
});

test('searching leaves out deleted and hidden messages', async () => {
  prisma.message.findMany.mockResolvedValue([updated]);
  await expect(searchMessages(ids.user, ids.conversation, 'hi')).resolves.toEqual([updated]);
  expect(prisma.message.findMany.mock.calls[0]![0].where).toMatchObject({ conversationId: ids.conversation, deletedAt: null, hiddenFor: { none: { userId: ids.user } } });
  prisma.conversationMember.findMany.mockResolvedValue([]);
  await expect(searchMessages(ids.user, ids.conversation, 'hi')).rejects.toMatchObject({ status: 404 });
});

test('pinning and archiving change only the given setting of this user', async () => {
  const where = { userId: ids.user, conversationId: ids.conversation };
  await updateChatSettings(ids.user, ids.conversation, { pinned: true });
  await updateChatSettings(ids.user, ids.conversation, { pinned: false, archived: true });
  expect(prisma.conversationMember.updateMany.mock.calls.map(([query]) => query)).toEqual([
    { where, data: { pinnedAt: expect.any(Date) } }, { where, data: { pinnedAt: null, isArchived: true } },
  ]);
});

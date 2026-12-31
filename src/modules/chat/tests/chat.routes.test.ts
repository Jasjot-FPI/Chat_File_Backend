import { randomUUID } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from '@jest/globals';
import request from 'supertest';
import { app } from '../../../app.js';
import { ensurePrivateStorage, storagePath } from '../../../config/storage.js';
import * as messageService from '../chat-message.service.js';
import * as chatService from '../chat.service.js';
import { HttpError } from '../../../utils/http-error.js';
import { resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids, prismaError, signIn } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
jest.mock('../chat.service.js');
jest.mock('../chat-message.service.js');
const actions = jest.mocked(messageService);
const service = jest.mocked(chatService);
beforeEach(() => {
  jest.resetAllMocks();
  resetDatabase();
});

const get = (path: string) => request(app).get(`/api/chat${path}`).set('Authorization', signIn());
const open = (body: object) => request(app).post('/api/chat/conversations').set('Authorization', signIn()).send(body);

describe('access', () => {
  test('requires sign-in and the chat module', async () => {
    expect((await request(app).get('/api/chat/contacts')).status).toBe(401);
    const response = await request(app).get('/api/chat/contacts').set('Authorization', signIn({ chatEnabled: false }));
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('MODULE_DISABLED');
    expect(service.listContacts).not.toHaveBeenCalled();
  });
});

test('GET /contacts passes on the trimmed search', async () => {
  service.listContacts.mockResolvedValue([]);
  const response = await get('/contacts?search=%20ann%20');
  expect(response.body).toEqual({ success: true, data: { contacts: [] } });
  expect(service.listContacts).toHaveBeenCalledWith(ids.user, 'ann');
  expect((await get('/contacts?unknown=1')).status).toBe(400);
});

test('GET /conversations lists the conversations of the signed-in user', async () => {
  service.listConversations.mockResolvedValue([]);
  expect((await get('/conversations')).body).toEqual({ success: true, data: { conversations: [] } });
  expect(service.listConversations).toHaveBeenCalledWith(ids.user);
});

describe('POST /conversations', () => {
  test('opens a conversation with the peer', async () => {
    service.openDirectConversation.mockResolvedValue({ id: ids.conversation } as never);
    const response = await open({ userId: ids.peer });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: { conversation: { id: ids.conversation } } });
    expect(service.openDirectConversation).toHaveBeenCalledWith(ids.user, ids.peer);
  });

  test('refuses an invalid peer id', async () => {
    expect((await open({ userId: 'nope' })).status).toBe(400);
  });

  test.each([
    ['a missing system organization', new HttpError(409, 'SYSTEM_ORGANIZATION_MISSING', 'No.'), 'SYSTEM_ORGANIZATION_MISSING'],
    ['an unresolved unique violation', prismaError('P2002'), 'CONFLICT'],
  ])('conflict: %s is a 409', async (_label, error, code) => {
    service.openDirectConversation.mockRejectedValue(error);
    const response = await open({ userId: ids.peer });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe(code);
  });
});

describe('GET /conversations/:conversationId/messages', () => {
  const path = `/conversations/${ids.conversation}/messages`;
  beforeEach(() => { service.listMessages.mockResolvedValue({ messages: [], hasMore: false }); });

  test('uses 30 messages by default and accepts a cursor', async () => {
    expect((await get(path)).body).toEqual({ success: true, data: { messages: [], hasMore: false } });
    expect(service.listMessages).toHaveBeenLastCalledWith(ids.user, ids.conversation, { limit: 30 });
    await get(`${path}?before=${ids.message}&limit=5`);
    expect(service.listMessages).toHaveBeenLastCalledWith(ids.user, ids.conversation, { before: ids.message, limit: 5 });
  });

  test.each(['?limit=0', '?limit=101', '?before=nope'])('refuses %s', async (query) => {
    expect((await get(path + query)).status).toBe(400);
  });

  test('refuses an invalid conversation id', async () => {
    expect((await get('/conversations/nope/messages')).status).toBe(400);
  });
});

describe('files', () => {
  const path = `/conversations/${ids.conversation}/attachments?clientId=${ids.client}`;
  const upload = (url = path) => request(app).post(`/api/chat${url}`).set('Authorization', signIn());
  beforeEach(ensurePrivateStorage);

  test('a file is passed on with its original name', async () => {
    service.sendAttachment.mockResolvedValue({ message: { id: ids.message }, recipientIds: [ids.peer], created: true } as never);
    const response = await upload().attach('file', Buffer.from('hi'), 'नोट्स.txt');
    expect(response.status).toBe(201);
    expect(response.body.data).toEqual({ message: { id: ids.message } });
    const [sender, input, file] = service.sendAttachment.mock.calls[0]!;
    expect([sender, input]).toEqual([ids.user, { conversationId: ids.conversation, clientId: ids.client }]);
    expect(file).toMatchObject({ originalname: 'नोट्स.txt', size: 2 });
  });

  test('conflict: a retry is answered with 200', async () => {
    service.sendAttachment.mockResolvedValue({ message: {}, recipientIds: [], created: false } as never);
    expect((await upload().attach('file', Buffer.from('hi'), 'a.txt')).status).toBe(200);
  });

  test('nothing is written for a conversation of other people', async () => {
    service.requireMembership.mockRejectedValue(new HttpError(404, 'CONVERSATION_NOT_FOUND', 'No.'));
    const before = await readdir(storagePath);
    expect((await upload().attach('file', Buffer.from('hi'), 'a.txt')).status).toBe(404);
    expect(await readdir(storagePath)).toEqual(before);
    expect(service.sendAttachment).not.toHaveBeenCalled();
  });

  test('a missing file or client id is refused', async () => {
    expect((await upload()).body.error.code).toBe('FILE_REQUIRED');
    expect((await upload(`/conversations/${ids.conversation}/attachments`)).status).toBe(400);
  });

  test('a stored file is always sent as a download', async () => {
    const storageKey = randomUUID();
    await writeFile(join(storagePath, storageKey), 'content');
    service.getAttachment.mockResolvedValue({ name: 'a.txt', mimeType: 'text/plain', storageKey });
    const response = await get(`/conversations/${ids.conversation}/messages/${ids.message}/attachment`);
    expect(response.text).toBe('content');
    expect(response.headers['content-disposition']).toBe("attachment; filename*=UTF-8''a.txt");
    expect(service.getAttachment).toHaveBeenCalledWith(ids.user, ids.conversation, ids.message);
  });
});

describe('message actions', () => {
  const chat = `/api/chat/conversations/${ids.conversation}`;
  const one = `${chat}/messages/${ids.message}`;
  const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) =>
    request(app)[method](path).set('Authorization', signIn()).send(body);
  const target = [ids.user, ids.conversation, ids.message] as const;
  const change = { message: { id: ids.message }, memberIds: [ids.user] } as never;

  test('are passed on', async () => {
    actions.editMessage.mockResolvedValue(change);
    actions.deleteForEveryone.mockResolvedValue(change);
    actions.reactToMessage.mockResolvedValue(change);
    actions.forwardMessage.mockResolvedValue({ sent: [change], failed: 1 });
    actions.searchMessages.mockResolvedValue([]);
    const responses = [
      await call('patch', one, { body: ' New ' }),
      await call('delete', `${one}?for=everyone`),
      await call('delete', `${one}?for=me`),
      await call('put', `${one}/reaction`, { emoji: '❤️' }),
      await call('put', `${one}/reaction`, { emoji: null }),
      await call('post', `${one}/forward`, { conversationIds: [ids.folder] }),
      await call('get', `${chat}/search?q=%20hi%20`),
      await call('patch', chat, { pinned: true }),
    ];
    expect(responses.map(({ status }) => status)).toEqual([200, 204, 204, 200, 200, 200, 200, 204]);
    expect(responses[5]!.body.data).toEqual({ sent: 1, failed: 1 });
    expect(actions.editMessage).toHaveBeenCalledWith(...target, 'New');
    expect(actions.deleteForEveryone).toHaveBeenCalledWith(...target);
    expect(actions.deleteForMe).toHaveBeenCalledWith(...target);
    expect(actions.reactToMessage.mock.calls).toEqual([[...target, '❤️'], [...target, null]]);
    expect(actions.forwardMessage).toHaveBeenCalledWith(...target, [ids.folder]);
    expect(actions.searchMessages).toHaveBeenCalledWith(ids.user, ids.conversation, 'hi');
    expect(actions.updateChatSettings).toHaveBeenCalledWith(ids.user, ids.conversation, { pinned: true });
  });

  test('refuse invalid input', async () => {
    const reaction = `${one}/reaction`;
    const responses = [
      await call('patch', one, { body: ' ' }), await call('delete', one), await call('get', `${chat}/search?q=`),
      await call('post', `${one}/forward`, { conversationIds: [] }), await call('patch', chat, { muted: true }),
      ...await Promise.all(['hello', '12', '<👍>', ''].map((emoji) => call('put', reaction, { emoji }))),
    ];
    expect(responses.map(({ status }) => status)).toEqual(responses.map(() => 400));
  });

  test.each(['👍', '🧑‍💻', '🇮🇳', '✌️', '🏳️‍🌈'])('accept the emoji %s', async (emoji) => {
    actions.reactToMessage.mockResolvedValue(change);
    expect((await call('put', `${one}/reaction`, { emoji })).status).toBe(200);
  });
});

describe('groups', () => {
  const group = `/api/chat/groups/${ids.conversation}`;
  const call = (method: 'post' | 'patch' | 'delete', path: string, body?: object) =>
    request(app)[method](path).set('Authorization', signIn()).send(body);

  test('POST /groups creates a group with a trimmed name', async () => {
    service.createGroup.mockResolvedValue({ conversation: { id: ids.conversation }, memberIds: [ids.user, ids.peer] } as never);
    const response = await call('post', '/api/chat/groups', { name: ' Team ', memberIds: [ids.peer] });
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ success: true, data: { conversation: { id: ids.conversation } } });
    expect(service.createGroup).toHaveBeenCalledWith(ids.user, { name: 'Team', memberIds: [ids.peer] });
  });

  test('changes are passed on and answered without a body', async () => {
    for (const change of [service.renameGroup, service.addGroupMembers, service.setGroupAdmin, service.removeGroupMember]) change.mockResolvedValue([]);
    const member = `${group}/members/${ids.peer}`;
    const responses = [
      await call('patch', group, { name: 'New' }),
      await call('post', `${group}/members`, { userIds: [ids.peer] }),
      await call('patch', member, { isAdmin: true }),
      await call('delete', member),
    ];
    expect(responses.map(({ status }) => status)).toEqual([204, 204, 204, 204]);
    expect(service.renameGroup).toHaveBeenCalledWith(ids.user, ids.conversation, 'New');
    expect(service.addGroupMembers).toHaveBeenCalledWith(ids.user, ids.conversation, [ids.peer]);
    expect(service.setGroupAdmin).toHaveBeenCalledWith(ids.user, ids.conversation, ids.peer, true);
    expect(service.removeGroupMember).toHaveBeenCalledWith(ids.user, ids.conversation, ids.peer);
  });

  test('invalid input is refused', async () => {
    const responses = [
      await call('post', '/api/chat/groups', { name: '  ', memberIds: [ids.peer] }),
      await call('post', '/api/chat/groups', { name: 'x'.repeat(101), memberIds: [ids.peer] }),
      await call('post', '/api/chat/groups', { name: 'Team', memberIds: [] }),
      await call('patch', '/api/chat/groups/nope', { name: 'New' }),
      await call('post', `${group}/members`, { userIds: ['nope'] }),
      await call('patch', `${group}/members/${ids.peer}`, { isAdmin: 'yes' }),
      await call('delete', `${group}/members/nope`),
    ];
    expect(responses.map(({ status }) => status)).toEqual(responses.map(() => 400));
  });
});

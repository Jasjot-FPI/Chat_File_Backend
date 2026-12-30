import { beforeEach, describe, expect, test } from '@jest/globals';
import request from 'supertest';
import { app } from '../../../app.js';
import * as chatService from '../chat.service.js';
import { HttpError } from '../../../utils/http-error.js';
import { resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids, prismaError, signIn } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
jest.mock('../chat.service.js');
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

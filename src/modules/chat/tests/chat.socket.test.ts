import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import type { Server } from 'socket.io';
import { io as connect, type Socket } from 'socket.io-client';
import * as chatService from '../chat.service.js';
import { publishAccountChange, publishConversationChange, startRealtime } from '../chat.socket.js';
import type { AuthenticatedPrincipal } from '../../../types/auth.js';
import { HttpError } from '../../../utils/http-error.js';
import { createAccessToken } from '../../../utils/tokens.js';
import { prisma, resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids, principal, prismaError } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
jest.mock('../chat.service.js');
const service = jest.mocked(chatService);

let server: Server;
let baseUrl: string;
const clients: Socket[] = [];
const accounts = new Map<string, AuthenticatedPrincipal>();
const peer = principal({ id: ids.peer });
const message = { id: ids.message, conversationId: ids.conversation, body: 'hi' };
const sendInput = { conversationId: ids.conversation, clientId: ids.client, body: 'hi' };
const receiptInput = { conversationId: ids.conversation, messageId: ids.message };

beforeAll(async () => {
  await publishAccountChange(ids.user); // must be harmless before the server has started
  publishConversationChange(ids.conversation, [ids.user]);
  const http = createServer();
  server = startRealtime(http);
  await new Promise<void>((resolve) => { http.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});
afterAll(async () => { await server.close(); });

beforeEach(() => {
  jest.resetAllMocks();
  resetDatabase();
  accounts.clear();
  accounts.set(ids.user, principal()).set(ids.peer, peer);
  prisma.user.findUnique.mockImplementation(async ({ where }) => accounts.get(where.id) ?? null);
});
afterEach(async () => {
  clients.splice(0).forEach((client) => client.disconnect());
  // Presence is module state, so wait until the server has seen every disconnect.
  while (server.of('/chat').sockets.size + server.of('/session').sockets.size > 0) await new Promise(setImmediate);
  jest.restoreAllMocks();
});

const next = <T = unknown>(socket: Socket, event: string) => new Promise<T>((resolve) => { socket.once(event, resolve); });
function client(namespace: string, auth: object): Socket {
  const socket = connect(baseUrl + namespace, { auth, transports: ['websocket'], forceNew: true, reconnection: false });
  clients.push(socket);
  return socket;
}
const tokenFor = (id: string) => ({ token: createAccessToken({ id }) });
/** Connects and waits for the first event the server pushes. */
async function join(namespace: '/chat' | '/session', id: string) {
  const socket = client(namespace, tokenFor(id));
  const first = await next(socket, namespace === '/chat' ? 'presence:snapshot' : 'session:updated');
  return { socket, first };
}
const send = (socket: Socket, event: string, payload: unknown) => socket.timeout(2000).emitWithAck(event, payload);

describe('handshake', () => {
  const refusal = async (namespace: string, auth: object) =>
    (await next<Error & { data: { code: string } }>(client(namespace, auth), 'connect_error')).data.code;

  test('refuses missing and invalid tokens', async () => {
    await expect(refusal('/session', {})).resolves.toBe('UNAUTHENTICATED');
    await expect(refusal('/chat', { token: 'nope' })).resolves.toBe('UNAUTHENTICATED');
  });

  test('refuses deactivated accounts and accounts without chat', async () => {
    accounts.set(ids.user, principal({ isActive: false })).set(ids.peer, { ...peer, chatEnabled: false });
    await expect(refusal('/session', tokenFor(ids.user))).resolves.toBe('UNAUTHENTICATED');
    await expect(refusal('/chat', tokenFor(ids.peer))).resolves.toBe('MODULE_DISABLED');
  });
});

test('the Super Admin can connect without the chat setting', async () => {
  accounts.set(ids.user, principal({ role: 'SUPER_ADMIN', chatEnabled: false }));
  const { first } = await join('/chat', ids.user);
  expect(first).toEqual({ userIds: [ids.user] });
});

test('presence is announced once per user, not once per tab', async () => {
  const { socket: mine, first } = await join('/chat', ids.user);
  expect(first).toEqual({ userIds: [ids.user] });
  const online = next(mine, 'presence');
  const tab = await join('/chat', ids.peer);
  await expect(online).resolves.toEqual({ userId: ids.peer, online: true });
  const savesOfPeer = () => prisma.user.updateMany.mock.calls.filter(([query]) => query.where.id === ids.peer).length;
  expect(savesOfPeer()).toBe(1);
  const secondTab = await join('/chat', ids.peer);
  expect(savesOfPeer()).toBe(1);

  const events: unknown[] = [];
  mine.on('presence', (event) => events.push(event));
  tab.socket.disconnect();
  while (server.of('/chat').sockets.size > 2) await new Promise(setImmediate);
  const offline = next(mine, 'presence');
  secondTab.socket.disconnect();
  await offline;
  expect(events).toEqual([{ userId: ids.peer, online: false, lastSeenAt: expect.any(String) }]);
  expect(prisma.user.updateMany).toHaveBeenCalledWith({ where: { id: ids.peer }, data: { lastSeenAt: expect.any(Date) } });
});

describe('message:send', () => {
  test('delivers a new message to both users', async () => {
    service.sendMessage.mockResolvedValue({ message, recipientIds: [ids.peer], created: true } as never);
    const [{ socket: mine }, { socket: theirs }] = [await join('/chat', ids.user), await join('/chat', ids.peer)];
    const received = Promise.all([next(mine, 'message:new'), next(theirs, 'message:new')]);
    await expect(send(mine, 'message:send', { ...sendInput, body: ' hi ' })).resolves.toEqual({ ok: true, message });
    await expect(received).resolves.toEqual([{ message }, { message }]);
    expect(service.sendMessage).toHaveBeenCalledWith(ids.user, sendInput);
  });

  test('conflict: a retried message is acknowledged but not delivered again', async () => {
    service.sendMessage.mockResolvedValue({ message, recipientIds: [ids.peer], created: false } as never);
    const { socket } = await join('/chat', ids.user);
    const delivered = jest.fn();
    socket.on('message:new', delivered);
    await expect(send(socket, 'message:send', sendInput)).resolves.toEqual({ ok: true, message });
    await send(socket, 'message:send', sendInput); // events arrive in order, so an extra one would be here by now
    expect(delivered).not.toHaveBeenCalled();
  });

  test.each([
    ['an unavailable peer', new HttpError(409, 'PEER_UNAVAILABLE', 'Gone.'), { code: 'PEER_UNAVAILABLE', message: 'Gone.' }],
    ['a reused client id', prismaError('P2002'), { code: 'CONFLICT', message: 'A record with those details already exists.' }],
  ])('conflict: %s is reported to the sender', async (_label, error, expected) => {
    service.sendMessage.mockRejectedValue(error);
    const { socket } = await join('/chat', ids.user);
    await expect(send(socket, 'message:send', sendInput)).resolves.toEqual({ ok: false, error: expected });
    expect(socket.connected).toBe(true);
  });

  test('refuses invalid input and hides unexpected errors', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    service.sendMessage.mockRejectedValue(new Error('secret'));
    const { socket } = await join('/chat', ids.user);
    await expect(send(socket, 'message:send', { ...sendInput, body: '  ' })).resolves.toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    await expect(send(socket, 'message:send', sendInput)).resolves.toEqual({
      ok: false, error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' },
    });
    expect(log).toHaveBeenCalledWith('Socket event failed', { event: 'message:send', errorType: 'Error' });
  });

  test('allows 30 messages in 10 seconds', async () => {
    service.sendMessage.mockResolvedValue({ message, recipientIds: [ids.peer], created: false } as never);
    const clock = jest.spyOn(Date, 'now');
    const start = Date.now();
    clock.mockReturnValue(start);
    const { socket } = await join('/chat', ids.user);
    const results = await Promise.all(Array.from({ length: 30 }, () => send(socket, 'message:send', sendInput)));
    expect(results.every((result) => result.ok)).toBe(true);
    await expect(send(socket, 'message:send', sendInput)).resolves.toMatchObject({ error: { code: 'RATE_LIMITED' } });
    clock.mockReturnValue(start + 10_001);
    await expect(send(socket, 'message:send', sendInput)).resolves.toMatchObject({ ok: true });
  });

  test('disconnects a user whose chat access was removed', async () => {
    const { socket } = await join('/chat', ids.user);
    accounts.set(ids.user, principal({ chatEnabled: false }));
    const disconnected = next(socket, 'disconnect');
    await expect(send(socket, 'message:send', sendInput)).resolves.toMatchObject({ ok: false, error: { code: 'MODULE_DISABLED' } });
    await disconnected;
    expect(service.sendMessage).not.toHaveBeenCalled();
  });
});

describe('receipts and typing', () => {
  test.each([['message:delivered', false], ['conversation:read', true]])('%s informs the peer', async (event, read) => {
    const receipt = { conversationId: ids.conversation, userId: ids.user };
    service.markReceipt.mockResolvedValue({ receipt, otherIds: [ids.peer], changed: true } as never);
    const [{ socket: mine }, { socket: theirs }] = [await join('/chat', ids.user), await join('/chat', ids.peer)];
    const received = next(theirs, 'conversation:receipt');
    await expect(send(mine, event, receiptInput)).resolves.toEqual({ ok: true });
    await expect(received).resolves.toEqual(receipt);
    expect(service.markReceipt).toHaveBeenCalledWith(ids.user, receiptInput, read);
  });

  test('conflict: a receipt that changes nothing is not broadcast', async () => {
    service.markReceipt.mockResolvedValue({ receipt: {}, otherIds: [ids.peer], changed: false } as never);
    const { socket } = await join('/chat', ids.user);
    const received = jest.fn();
    socket.on('conversation:receipt', received);
    await send(socket, 'conversation:read', receiptInput);
    await send(socket, 'conversation:read', receiptInput);
    expect(received).not.toHaveBeenCalled();
  });

  test('typing reaches only the peer', async () => {
    service.requireMembership.mockResolvedValue({ otherIds: [ids.peer] } as never);
    const [{ socket: mine }, { socket: theirs }] = [await join('/chat', ids.user), await join('/chat', ids.peer)];
    const received = next(theirs, 'typing');
    const typing = { conversationId: ids.conversation, isTyping: true };
    await expect(send(mine, 'typing', typing)).resolves.toEqual({ ok: true });
    await expect(received).resolves.toEqual({ ...typing, userId: ids.user });
  });

  test('typing alone in a group is not sent to people outside it', async () => {
    service.requireMembership.mockResolvedValue({ otherIds: [] } as never);
    const [{ socket: mine }, { socket: theirs }] = [await join('/chat', ids.user), await join('/chat', ids.peer)];
    const received = jest.fn();
    theirs.on('typing', received);
    await send(mine, 'typing', { conversationId: ids.conversation, isTyping: true });
    await send(theirs, 'typing', { conversationId: ids.conversation, isTyping: true }); // a leaked event would be here by now
    expect(received).not.toHaveBeenCalled();
  });

  test('an event without an acknowledgement is accepted', async () => {
    service.requireMembership.mockResolvedValue({ otherIds: [ids.peer] } as never);
    const [{ socket: mine }, { socket: theirs }] = [await join('/chat', ids.user), await join('/chat', ids.peer)];
    const received = next(theirs, 'typing');
    mine.emit('typing', { conversationId: ids.conversation, isTyping: false });
    await expect(received).resolves.toMatchObject({ isTyping: false });
  });
});

test('publishConversationChange reaches only the given users', async () => {
  const [{ socket: mine }, { socket: theirs }] = [await join('/chat', ids.user), await join('/chat', ids.peer)];
  const leaked = jest.fn();
  mine.on('conversation:updated', leaked);
  const received = next(theirs, 'conversation:updated');
  publishConversationChange(ids.conversation, []);
  publishConversationChange(ids.conversation, [ids.peer]);
  await expect(received).resolves.toEqual({ conversationId: ids.conversation });
  await send(mine, 'typing', {}); // events arrive in order, so a leaked one would be here by now
  expect(leaked).not.toHaveBeenCalled();
});

describe('publishAccountChange', () => {
  test('sends the new state and closes chat when chat was removed', async () => {
    const [{ socket: session, first }, { socket: chat }] = [await join('/session', ids.user), await join('/chat', ids.user)];
    expect(first).toEqual({ user: principal() });
    const changed = principal({ chatEnabled: false });
    accounts.set(ids.user, changed);
    const events = Promise.all([next(session, 'session:updated'), next(chat, 'disconnect')]);
    await publishAccountChange(ids.user);
    expect((await events)[0]).toEqual({ user: changed });
    expect(session.connected).toBe(true);
  });

  test.each([['deactivated', principal({ isActive: false })], ['deleted', undefined]])('ends every session of a %s account', async (_label, account) => {
    const [{ socket: session }, { socket: chat }] = [await join('/session', ids.user), await join('/chat', ids.user)];
    if (account) accounts.set(ids.user, account);
    else accounts.delete(ids.user);
    const events = Promise.all([next(session, 'session:ended'), next(session, 'disconnect'), next(chat, 'disconnect')]);
    await publishAccountChange(ids.user);
    await events;
  });
});

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { api, createUser, login, startTestServer } from './helpers.js';

let server: Awaited<ReturnType<typeof startTestServer>>;
const sockets: Socket[] = [];
before(async () => { server = await startTestServer(); });
after(async () => {
  sockets.forEach((socket) => socket.disconnect());
  await server.stop();
});

async function person(label: string) {
  const user = await createUser(label, { chatEnabled: true });
  const { token } = await login(user);
  const connect = async (namespace: string) => {
    const socket = io(`${server.baseUrl}${namespace}`, { auth: { token }, forceNew: true, reconnection: false, transports: ['websocket'] });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
    return socket;
  };
  const chats = async () => (await api('GET', '/api/chat/conversations', { token })).body.conversations;
  return { ...user, token, chats, calls: await connect('/calls'), chat: await connect('/chat') };
}
const next = <T>(socket: Socket, event: string) => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), 4000);
  socket.once(event, (value: T) => { clearTimeout(timer); resolve(value); });
});
const emit = (socket: Socket, event: string, payload: object) => socket.timeout(4000).emitWithAck(event, payload);

test('a call rings, connects, ends and is listed in the chat', async () => {
  const [ram, sham] = [await person('Ram'), await person('Sham')];
  const { conversation } = (await api('POST', '/api/chat/conversations', { token: ram.token, body: { userId: sham.id } })).body;
  const call = async (video: boolean) => {
    const incoming = next<{ callId: string; caller: { displayName: string } }>(sham.calls, 'call:incoming');
    assert.equal((await emit(ram.calls, 'call:start', { conversationId: conversation.id, video })).ok, true);
    return incoming;
  };

  const { callId, caller } = await call(true);
  assert.equal(caller.displayName, 'Ram');
  const accepted = next(ram.calls, 'call:joined');
  await emit(sham.calls, 'call:accept', { callId });
  await accepted;
  const signal = next(sham.calls, 'call:signal');
  await emit(ram.calls, 'call:signal', { callId, to: sham.id, signal: { description: { type: 'offer', sdp: 'v=0' } } });
  await signal;
  const answered = next<{ message: { body: string } }>(sham.chat, 'message:new');
  await emit(ram.calls, 'call:end', { callId });
  assert.match((await answered).message.body, /^📹 Video call · 0:0\d$/);
  assert.equal((await sham.chats())[0].unreadCount, 0);

  const second = await call(false);
  const missed = next<{ message: { body: string } }>(sham.chat, 'message:new');
  await emit(ram.calls, 'call:end', { callId: second.callId });
  assert.equal((await missed).message.body, '📞 Missed voice call');
  assert.equal((await sham.chats())[0].unreadCount, 1);
});

test('outsiders cannot call into a conversation', async () => {
  const [ram, sham, eve] = [await person('Ram'), await person('Sham'), await person('Eve')];
  const direct = (await api('POST', '/api/chat/conversations', { token: ram.token, body: { userId: sham.id } })).body.conversation;
  assert.equal((await emit(eve.calls, 'call:start', { conversationId: direct.id, video: false })).error.code, 'CONVERSATION_NOT_FOUND');
});

test('a group call: join, be removed from the group, end, and be listed once', async () => {
  const [ram, sham, eve] = [await person('Ram'), await person('Sham'), await person('Eve')];
  const { conversation: { id } } = (await api('POST', '/api/chat/groups', { token: ram.token, body: { name: 'Team', memberIds: [sham.id, eve.id] } })).body;
  const incoming = Promise.all([next<{ callId: string; groupName: string }>(sham.calls, 'call:incoming'), next(eve.calls, 'call:incoming')]);
  await emit(ram.calls, 'call:start', { conversationId: id, video: true });
  const [{ callId, groupName }] = await incoming;
  assert.equal(groupName, 'Team');
  assert.equal((await emit(sham.calls, 'call:accept', { callId })).participants.length, 1);
  assert.equal((await emit(eve.calls, 'call:accept', { callId })).participants.length, 2);

  const left = next<{ userId: string }>(sham.calls, 'call:left');
  await api('DELETE', `/api/chat/groups/${id}/members/${eve.id}`, { token: ram.token });
  assert.equal((await left).userId, eve.id);
  assert.equal((await emit(eve.calls, 'call:start', { conversationId: id, video: true })).error.code, 'CONVERSATION_NOT_FOUND');

  const logged = next<{ message: { body: string } }>(sham.chat, 'message:new');
  await emit(ram.calls, 'call:end', { callId });
  assert.match((await logged).message.body, /^📹 Group video call · 0:0\d$/);
  assert.equal((await sham.chats())[0].unreadCount, 0);
});

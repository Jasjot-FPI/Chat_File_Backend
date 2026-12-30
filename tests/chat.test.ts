import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { api, createUser, login, prisma, startTestServer } from './helpers.js';

let server: Awaited<ReturnType<typeof startTestServer>>;
let admin: Awaited<ReturnType<typeof createUser>>;
let adminToken = '';
const sockets: Socket[] = [];

before(async () => {
  server = await startTestServer();
  admin = await createUser('Root', { role: 'SUPER_ADMIN' });
  adminToken = (await login(admin)).token;
});
after(async () => {
  sockets.forEach((socket) => socket.disconnect());
  await server.stop();
});

const chatUser = async (label: string) => {
  const user = await createUser(label, { chatEnabled: true });
  return { ...user, token: (await login(user)).token };
};

async function connect(token: string | undefined, namespace = '/chat'): Promise<Socket> {
  const socket = io(`${server.baseUrl}${namespace}`, { auth: { token }, forceNew: true, reconnection: false, transports: ['websocket'] });
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  return socket;
}

const next = <T>(socket: Socket, event: string, matches: (value: T) => boolean = () => true): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), 4000);
    const listener = (value: T) => {
      if (!matches(value)) return;
      clearTimeout(timer);
      socket.off(event, listener);
      resolve(value);
    };
    socket.on(event, listener);
  });

const emit = (socket: Socket, event: string, payload: object) => socket.timeout(4000).emitWithAck(event, payload);
const open = async (token: string, userId: string) =>
  (await api('POST', '/api/chat/conversations', { token, body: { userId } })).body.conversation;
const send = (socket: Socket, conversationId: string, body: string, clientId = randomUUID()) =>
  emit(socket, 'message:send', { conversationId, body, clientId });

test('one conversation per pair, even when both sides open it at once', async () => {
  const [ram, sham] = [await chatUser('Ram'), await chatUser('Sham')];
  const opened = await Promise.all([open(ram.token, sham.id), open(sham.token, ram.id), open(ram.token, sham.id)]);
  assert.equal(new Set(opened.map((item) => item.id)).size, 1);
  assert.equal((await api('POST', '/api/chat/conversations', { token: ram.token, body: { userId: ram.id } })).status, 400);
});

test('users in different legacy organizations can chat', async () => {
  const legacy = await prisma.organization.create({ data: { name: 'Legacy', slug: `legacy-${randomUUID()}` } });
  const old = await createUser('Old', { chatEnabled: true, organizationId: legacy.id });
  const ram = await chatUser('Ram');
  const first = await open(ram.token, old.id);
  assert.equal(first.id, (await open((await login(old)).token, ram.id)).id);
});

test('messages arrive live, persist, and update unread, delivered and read state', async () => {
  const [ram, sham] = [await chatUser('Ram'), await chatUser('Sham')];
  const conversation = await open(ram.token, sham.id);
  const [ramSocket, shamSocket] = [await connect(ram.token), await connect(sham.token)];

  const incoming = next<{ message: { id: string; body: string } }>(shamSocket, 'message:new');
  const sent = await send(ramSocket, conversation.id, '  Hello Sham  ');
  assert.equal(sent.ok, true);
  assert.equal((await incoming).message.body, 'Hello Sham');
  assert.equal(await prisma.message.count({ where: { conversationId: conversation.id } }), 1);

  const list = async (token: string) => (await api('GET', '/api/chat/conversations', { token })).body.conversations[0];
  assert.equal((await list(sham.token)).unreadCount, 1);
  assert.equal((await list(ram.token)).unreadCount, 0);

  const delivered = next<{ lastDeliveredAt: string; lastReadAt: string | null }>(ramSocket, 'conversation:receipt');
  await emit(shamSocket, 'message:delivered', { conversationId: conversation.id, messageId: sent.message.id });
  assert.deepEqual([(await delivered).lastDeliveredAt, (await delivered).lastReadAt], [sent.message.createdAt, null]);

  const read = next<{ lastReadAt: string | null }>(ramSocket, 'conversation:receipt', (value) => value.lastReadAt !== null);
  await emit(shamSocket, 'conversation:read', { conversationId: conversation.id, messageId: sent.message.id });
  assert.equal((await read).lastReadAt, sent.message.createdAt);
  assert.equal((await list(sham.token)).unreadCount, 0);
});

test('typing and presence reach the other user', async () => {
  const [ram, sham] = [await chatUser('Ram'), await chatUser('Sham')];
  const conversation = await open(ram.token, sham.id);
  const ramSocket = await connect(ram.token);
  const online = next<{ userId: string; online: boolean }>(ramSocket, 'presence', (value) => value.userId === sham.id);
  const shamSocket = await connect(sham.token);
  assert.equal((await online).online, true);

  const typing = next<{ userId: string; isTyping: boolean }>(ramSocket, 'typing');
  await emit(shamSocket, 'typing', { conversationId: conversation.id, isTyping: true });
  assert.deepEqual([(await typing).userId, (await typing).isTyping], [sham.id, true]);

  const offline = next<{ online: boolean }>(ramSocket, 'presence', (value) => !value.online);
  shamSocket.disconnect();
  assert.equal((await offline).online, false);
});

test('a retried send is stored once, and messages missed while offline are in history', async () => {
  const [ram, sham] = [await chatUser('Ram'), await chatUser('Sham')];
  const conversation = await open(ram.token, sham.id);
  const shamSocket = await connect(sham.token);
  shamSocket.disconnect();

  const ramSocket = await connect(ram.token);
  const clientId = randomUUID();
  const [first, retry] = await Promise.all([
    send(ramSocket, conversation.id, 'While you were away', clientId),
    send(ramSocket, conversation.id, 'While you were away', clientId),
  ]);
  assert.equal(first.message.id, retry.message.id);

  await connect(sham.token);
  const history = await api('GET', `/api/chat/conversations/${conversation.id}/messages`, { token: sham.token });
  assert.deepEqual(history.body.messages.map((message: { body: string }) => message.body), ['While you were away']);
});

test('history pages backwards without gaps or repeats, including equal timestamps', async () => {
  const [ram, sham] = [await chatUser('Ram'), await chatUser('Sham')];
  const conversation = await open(ram.token, sham.id);
  const base = Date.now();
  await prisma.message.createMany({
    data: Array.from({ length: 25 }, (_, index) => ({
      conversationId: conversation.id, senderId: ram.id, body: String(index), createdAt: new Date(base + Math.floor(index / 5)),
    })),
  });
  const seen: string[] = [];
  let before = '';
  for (let hasMore = true; hasMore;) {
    const page = await api('GET', `/api/chat/conversations/${conversation.id}/messages?limit=7${before}`, { token: sham.token });
    seen.unshift(...page.body.messages.map((message: { id: string }) => message.id));
    before = `&before=${page.body.messages[0].id}`;
    hasMore = page.body.hasMore;
  }
  assert.equal(seen.length, 25);
  assert.equal(new Set(seen).size, 25);
});

test('outsiders cannot read, write, type in or acknowledge a conversation', async () => {
  const [ram, sham, eve] = [await chatUser('Ram'), await chatUser('Sham'), await chatUser('Eve')];
  const conversation = await open(ram.token, sham.id);
  const { message } = await send(await connect(ram.token), conversation.id, 'private');
  assert.equal((await api('GET', `/api/chat/conversations/${conversation.id}/messages`, { token: eve.token })).status, 404);
  const eveSocket = await connect(eve.token);
  assert.equal((await send(eveSocket, conversation.id, 'intrusion')).error.code, 'CONVERSATION_NOT_FOUND');
  assert.equal((await emit(eveSocket, 'typing', { conversationId: conversation.id, isTyping: true })).ok, false);
  assert.equal((await emit(eveSocket, 'conversation:read', { conversationId: conversation.id, messageId: message.id })).ok, false);
  assert.equal((await send(eveSocket, 'not-a-uuid', 'x')).error.code, 'VALIDATION_ERROR');
  assert.equal(await prisma.message.count({ where: { conversationId: conversation.id } }), 1);
});

test('chat sockets reject missing tokens, bad tokens and users without Chat', async () => {
  const filesOnly = await createUser('Rahul', { fileManagerEnabled: true });
  const { token } = await login(filesOnly);
  await assert.rejects(connect(undefined));
  await assert.rejects(connect('not-a-token'));
  await assert.rejects(connect(token), (error: Error & { data?: { code: string } }) => error.data?.code === 'MODULE_DISABLED');
  assert.ok((await connect(token, '/session')).connected);
});

test('the Super Admin and a user can find and message each other', async () => {
  const ram = await chatUser('Ram');
  const finds = async (token: string, person: { id: string; email: string }) => {
    const { contacts } = (await api('GET', `/api/chat/contacts?search=${encodeURIComponent(person.email)}`, { token })).body;
    return contacts.map((contact: { id: string }) => contact.id);
  };
  assert.deepEqual([await finds(ram.token, admin), await finds(adminToken, ram)], [[admin.id], [ram.id]]);

  const conversation = await open(ram.token, admin.id);
  assert.equal(conversation.id, (await open(adminToken, ram.id)).id);
  const [adminSocket, ramSocket] = [await connect(adminToken), await connect(ram.token)];
  const toAdmin = next<{ message: { body: string } }>(adminSocket, 'message:new', (event) => event.message.body === 'Hello admin');
  await send(ramSocket, conversation.id, 'Hello admin');
  await toAdmin;
  const toRam = next<{ message: { body: string } }>(ramSocket, 'message:new', (event) => event.message.body === 'Hello Ram');
  assert.equal((await send(adminSocket, conversation.id, 'Hello Ram')).ok, true);
  await toRam;
});

test('disabling Chat ends live chat and notifies the session without a new login', async () => {
  const [ram, sham] = [await chatUser('Ram'), await chatUser('Sham')];
  const conversation = await open(ram.token, sham.id);
  const [ramSocket, shamSocket, shamSession] = [await connect(ram.token), await connect(sham.token), await connect(sham.token, '/session')];
  const updated = next<{ user: { chatEnabled: boolean } }>(shamSession, 'session:updated', (value) => !value.user.chatEnabled);
  const dropped = next(shamSocket, 'disconnect');

  await api('PATCH', `/api/super-admin/users/${sham.id}`, { token: adminToken, body: { chatEnabled: false } });
  assert.equal((await updated).user.chatEnabled, false);
  await dropped;
  await assert.rejects(connect(sham.token));
  assert.equal((await send(ramSocket, conversation.id, 'hello?')).error.code, 'PEER_UNAVAILABLE');
  const contacts = (await api('GET', '/api/chat/contacts', { token: ram.token })).body.contacts;
  assert.equal(contacts.some((contact: { id: string }) => contact.id === sham.id), false);

  await api('PATCH', `/api/super-admin/users/${sham.id}`, { token: adminToken, body: { chatEnabled: true } });
  assert.ok((await connect(sham.token)).connected);
});

test('an open socket re-checks the database on every event', async () => {
  const [ram, sham] = [await chatUser('Ram'), await chatUser('Sham')];
  const conversation = await open(ram.token, sham.id);
  const socket = await connect(ram.token);
  // Changed behind the server's back, so only the per-event check can catch it.
  await prisma.user.update({ where: { id: ram.id }, data: { chatEnabled: false } });
  assert.equal((await send(socket, conversation.id, 'should fail')).error.code, 'MODULE_DISABLED');
  assert.equal(await prisma.message.count({ where: { conversationId: conversation.id } }), 0);
});

test('a group: create, message everyone, add, rename, promote, remove and leave', async () => {
  const [ram, sham, eve] = [await chatUser('Ram'), await chatUser('Sham'), await chatUser('Eve')];
  const [ramSocket, shamSocket, eveSocket] = [await connect(ram.token), await connect(sham.token), await connect(eve.token)];
  const list = async (user: { token: string }) => (await api('GET', '/api/chat/conversations', { token: user.token })).body.conversations;
  const updated = (socket: Socket) => next<{ conversationId: string }>(socket, 'conversation:updated');

  const invited = updated(shamSocket);
  const created = await api('POST', '/api/chat/groups', { token: ram.token, body: { name: 'Team', memberIds: [sham.id] } });
  assert.equal(created.status, 201);
  const { id } = created.body.conversation;
  assert.equal((await invited).conversationId, id);
  assert.equal((await list(sham))[0].group.name, 'Team'); // listed before the first message
  const path = `/api/chat/groups/${id}`;
  const messages = async (user: { token: string }) =>
    (await api('GET', `/api/chat/conversations/${id}/messages`, { token: user.token }));
  const bodies = async (user: { token: string }) => (await messages(user)).body.messages.map((message: { body: string }) => message.body);

  const arrived = next<{ message: { body: string; sender: { displayName: string } } }>(shamSocket, 'message:new');
  await send(ramSocket, id, 'Before Eve');
  assert.equal((await arrived).message.sender.displayName, 'Ram');
  assert.equal((await list(sham))[0].unreadCount, 1);

  // Only admins change the group; a new member sees nothing from before joining.
  assert.equal((await api('PATCH', path, { token: sham.token, body: { name: 'Nope' } })).status, 403);
  assert.equal((await messages(eve)).status, 404);
  const added = updated(eveSocket);
  assert.equal((await api('POST', `${path}/members`, { token: ram.token, body: { userIds: [eve.id, sham.id] } })).status, 204);
  await added;
  assert.deepEqual(await bodies(eve), []);
  const [forEve] = await list(eve);
  assert.deepEqual([forEve.lastMessage, forEve.unreadCount, forEve.group.members.length], [null, 0, 3]);
  const forShamAndEve = Promise.all([next(shamSocket, 'message:new'), next(eveSocket, 'message:new')]);
  await send(ramSocket, id, 'Hello all');
  await forShamAndEve;
  assert.deepEqual([await bodies(eve), (await list(eve))[0].unreadCount], [['Hello all'], 1]);

  assert.equal((await api('PATCH', path, { token: ram.token, body: { name: 'Renamed' } })).status, 204);
  assert.equal((await list(eve))[0].group.name, 'Renamed');
  assert.equal((await api('PATCH', `${path}/members/${sham.id}`, { token: ram.token, body: { isAdmin: true } })).status, 204);

  // Someone who was removed is told, and is out at once.
  const removed = updated(eveSocket);
  assert.equal((await api('DELETE', `${path}/members/${eve.id}`, { token: sham.token })).status, 204);
  await removed;
  assert.equal((await send(eveSocket, id, 'still here?')).error.code, 'CONVERSATION_NOT_FOUND');
  assert.deepEqual(await list(eve), []);

  // When the last admin leaves, someone who stays becomes admin.
  await api('PATCH', `${path}/members/${sham.id}`, { token: ram.token, body: { isAdmin: false } });
  assert.equal((await api('DELETE', `${path}/members/${ram.id}`, { token: ram.token })).status, 204);
  const [last] = await list(sham);
  assert.deepEqual(last.group.members.map((member: { id: string; isAdmin: boolean }) => [member.id, member.isAdmin]), [[sham.id, true]]);
  assert.equal((await send(shamSocket, id, 'Alone')).ok, true);
});

test('a group never ends up without an admin when two admins dismiss each other at once', async () => {
  const [ram, sham] = [await chatUser('Ram'), await chatUser('Sham')];
  const { conversation } = (await api('POST', '/api/chat/groups', { token: ram.token, body: { name: 'Team', memberIds: [sham.id] } })).body;
  const dismiss = (token: string, userId: string, isAdmin: boolean) =>
    api('PATCH', `/api/chat/groups/${conversation.id}/members/${userId}`, { token, body: { isAdmin } });
  for (let round = 0; round < 5; round += 1) {
    await prisma.conversationMember.updateMany({ where: { conversationId: conversation.id }, data: { isAdmin: true } });
    await Promise.all([dismiss(ram.token, sham.id, false), dismiss(sham.token, ram.id, false)]);
    assert.ok(await prisma.conversationMember.count({ where: { conversationId: conversation.id, isAdmin: true } }) >= 1);
  }
});

test('people without Chat cannot be put in a group', async () => {
  const [ram, off] = [await chatUser('Ram'), await createUser('Off')];
  const refused = await api('POST', '/api/chat/groups', { token: ram.token, body: { name: 'Team', memberIds: [off.id] } });
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'PEER_UNAVAILABLE']);
});

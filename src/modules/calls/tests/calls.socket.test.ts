import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import type { Server } from 'socket.io';
import { io as connect, type Socket } from 'socket.io-client';
import * as callsService from '../calls.service.js';
import { maxParticipants, removeFromCall, ringTimeout } from '../calls.socket.js';
import { publishAccountChange, startRealtime } from '../../chat/chat.socket.js';
import type { AuthenticatedPrincipal } from '../../../types/auth.js';
import { HttpError } from '../../../utils/http-error.js';
import { createAccessToken } from '../../../utils/tokens.js';
import { prisma, resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids, principal } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
jest.mock('../calls.service.js');
const service = jest.mocked(callsService);

let server: Server;
let baseUrl: string;
const clients: Socket[] = [];
const accounts = new Map<string, AuthenticatedPrincipal>();
const third = ids.client;
const team = ids.folder;
const start = { conversationId: ids.conversation, video: true };

beforeAll(async () => {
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
  for (const [id, displayName] of [[ids.user, 'Ram'], [ids.peer, 'Sham'], [third, 'Eve']] as const) accounts.set(id, principal({ id, displayName }));
  prisma.user.findUnique.mockImplementation(async ({ where }) => accounts.get(where.id) ?? null);
  service.logCall.mockResolvedValue({ message: { id: ids.message }, recipientIds: [] } as never);
  // The person being called: Sham, or Ram when Sham calls.
  const person = (id: string) => ({ ...accounts.get(id)!, lastSeenAt: null });
  service.requireCallParties.mockImplementation(async (userId, conversationId) => (conversationId === team
    ? { me: person(userId), others: [...accounts.keys()].filter((id) => id !== userId).map(person), groupName: 'Team' }
    : { me: person(userId), others: [person(userId === ids.peer ? ids.user : ids.peer)], groupName: null }));
});
afterEach(async () => {
  clients.splice(0).forEach((client) => client.disconnect());
  while (server.of('/calls').sockets.size > 0) await new Promise(setImmediate);
  jest.restoreAllMocks();
});

const ram = { id: ids.user, displayName: 'Ram' };
const next = <T = unknown>(socket: Socket, event: string) => new Promise<T>((resolve) => { socket.once(event, resolve); });
const send = (socket: Socket, event: string, payload: unknown) => socket.timeout(2000).emitWithAck(event, payload);
function open(id: string): Socket {
  const socket = connect(`${baseUrl}/calls`, { auth: { token: createAccessToken({ id }) }, transports: ['websocket'], forceNew: true, reconnection: false });
  clients.push(socket);
  return socket;
}
async function join(id: string) {
  const socket = open(id);
  await next(socket, 'connect');
  return socket;
}
async function ring() {
  const [ram, sham] = [await join(ids.user), await join(ids.peer)];
  const incoming = next<{ callId: string }>(sham, 'call:incoming');
  const { callId } = await send(ram, 'call:start', start);
  return { ram, sham, callId: callId as string, incoming: await incoming };
}
async function answer() {
  const call = await ring();
  const accepted = next(call.ram, 'call:joined');
  await expect(send(call.sham, 'call:accept', { callId: call.callId })).resolves.toEqual({ ok: true, participants: [ram] });
  await expect(accepted).resolves.toEqual({ callId: call.callId, user: { id: ids.peer, displayName: 'Sham' } });
  return call;
}
const lastLog = () => service.logCall.mock.calls.at(-1)![0];

test('refuses people without chat', async () => {
  accounts.set(ids.user, principal({ chatEnabled: false }));
  await expect(next<Error & { data: object }>(open(ids.user), 'connect_error')).resolves.toMatchObject({ data: { code: 'MODULE_DISABLED' } });
});

describe('ringing', () => {
  test('the called person sees who is calling', async () => {
    const { incoming, callId } = await ring();
    expect(incoming).toEqual({ callId, conversationId: ids.conversation, video: true, caller: ram, groupName: null });
  });

  test('a page opened while it rings, rings too', async () => {
    const ram = await join(ids.user);
    const { callId, ringing } = await send(ram, 'call:start', start);
    expect(ringing).toBe(false);
    await expect(next(open(ids.peer), 'call:incoming')).resolves.toMatchObject({ callId });
  });

  test('declining ends the call for everyone and is logged', async () => {
    const { ram, sham, callId } = await ring();
    const ended = next(ram, 'call:ended');
    await send(sham, 'call:end', { callId });
    await expect(ended).resolves.toEqual({ callId, reason: 'declined' });
    expect(lastLog()).toMatchObject({ id: callId, callerId: ids.user, isGroup: false, informedIds: [ids.user, ids.peer], outcome: 'declined' });
  });

  test.each([
    ['hangs up', (ram: Socket, callId: string) => { void send(ram, 'call:end', { callId }); }],
    ['closes the page', (ram: Socket) => { ram.disconnect(); }],
  ])('is a missed call when the caller %s', async (_label, stop) => {
    const { ram, sham, callId } = await ring();
    const ended = next(sham, 'call:ended');
    stop(ram, callId);
    await expect(ended).resolves.toEqual({ callId, reason: 'cancelled' });
    expect(lastLog()).toMatchObject({ outcome: 'missed' });
  });

  test('stops by itself when nobody answers', async () => {
    const timers = jest.spyOn(global, 'setTimeout');
    const { ram, callId } = await ring();
    const giveUp = timers.mock.calls.find(([, delay]) => delay === ringTimeout)![0] as () => void;
    const ended = next(ram, 'call:ended');
    giveUp();
    await expect(ended).resolves.toEqual({ callId, reason: 'no-answer' });
    expect(lastLog()).toMatchObject({ outcome: 'missed' });
  });
});

describe('conflict', () => {
  test('calling someone who is on another call is refused and logged as missed', async () => {
    await answer();
    const eve = await join(third);
    await expect(send(eve, 'call:start', start)).resolves.toMatchObject({ ok: false, error: { code: 'USER_BUSY', message: 'Sham is on another call.' } });
    expect(lastLog()).toMatchObject({ callerId: third, outcome: 'missed' });
  });

  test('two people calling each other at once get one call', async () => {
    const { sham } = await ring();
    await expect(send(sham, 'call:start', start)).resolves.toMatchObject({ error: { code: 'ALREADY_IN_CALL' } });
  });

  test('only one tab can answer, and the others stop ringing', async () => {
    const { sham, callId } = await ring();
    const tab = await join(ids.peer);
    const stopped = next(tab, 'call:ended');
    await send(sham, 'call:accept', { callId });
    await expect(stopped).resolves.toEqual({ callId, reason: 'answered-elsewhere' });
    await expect(send(tab, 'call:accept', { callId })).resolves.toMatchObject({ error: { code: 'CALL_ENDED' } });
    await expect(send(tab, 'call:end', { callId })).resolves.toMatchObject({ error: { code: 'CALL_ENDED' } });
  });

  test('the caller cannot answer, and a finished call cannot be answered', async () => {
    const { ram, sham, callId } = await ring();
    await expect(send(ram, 'call:accept', { callId })).resolves.toMatchObject({ error: { code: 'CALL_ENDED' } });
    await send(ram, 'call:end', { callId });
    await expect(send(sham, 'call:accept', { callId })).resolves.toMatchObject({ error: { code: 'CALL_ENDED' } });
  });
});

describe('during a call', () => {
  const signal = { description: { type: 'offer', sdp: 'v=0' } };

  test('connection details reach only the other person', async () => {
    const { ram, sham, callId } = await answer();
    const received = next(sham, 'call:signal');
    await expect(send(ram, 'call:signal', { callId, to: ids.peer, signal })).resolves.toEqual({ ok: true });
    await expect(received).resolves.toEqual({ callId, from: ids.user, signal });
    const back = next(ram, 'call:signal');
    const candidate = { candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 } };
    await send(sham, 'call:signal', { callId, to: ids.user, signal: candidate });
    await expect(back).resolves.toEqual({ callId, from: ids.peer, signal: candidate });
    const eve = await join(third);
    await expect(send(eve, 'call:signal', { callId, to: ids.peer, signal })).resolves.toMatchObject({ error: { code: 'CALL_ENDED' } });
    await expect(send(eve, 'call:end', { callId })).resolves.toMatchObject({ error: { code: 'CALL_ENDED' } });
    await expect(send(ram, 'call:signal', { callId, to: ids.peer, signal: { other: 1 } })).resolves.toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });

  test('nothing is passed on before the call is answered', async () => {
    const { ram, callId } = await ring();
    await expect(send(ram, 'call:signal', { callId, to: ids.peer, signal })).resolves.toMatchObject({ error: { code: 'CALL_ENDED' } });
  });

  test('hanging up logs the duration and frees both people', async () => {
    const { ram, sham, callId } = await answer();
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 5_000);
    const ended = next(ram, 'call:ended');
    await send(sham, 'call:end', { callId });
    await expect(ended).resolves.toEqual({ callId, reason: 'hangup' });
    expect(lastLog()).toMatchObject({ outcome: 'answered', seconds: 5 });
    await expect(send(sham, 'call:start', start)).resolves.toMatchObject({ ok: true });
  });

  test('losing chat access ends the call', async () => {
    const { ram, callId } = await answer();
    accounts.set(ids.peer, principal({ id: ids.peer, chatEnabled: false }));
    const ended = next(ram, 'call:ended');
    await publishAccountChange(ids.peer);
    await expect(ended).resolves.toEqual({ callId, reason: 'disconnected' });
  });
});

test('refused calls and failed logs are handled', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  service.requireCallParties.mockRejectedValueOnce(new HttpError(400, 'GROUP_CALL', 'No.'));
  service.logCall.mockRejectedValue(new Error('x'));
  const ram = await join(ids.user);
  await expect(send(ram, 'call:start', start)).resolves.toEqual({ ok: false, error: { code: 'GROUP_CALL', message: 'No.' } });
  const { callId } = await send(ram, 'call:start', start);
  await expect(send(ram, 'call:end', { callId })).resolves.toEqual({ ok: true });
  expect(log).toHaveBeenCalledWith('Call could not be added to the chat', { errorType: 'Error' });
});

test('allows 10 calls per minute', async () => {
  const ram = await join(ids.user);
  for (let count = 0; count < 10; count += 1) await send(ram, 'call:end', { callId: (await send(ram, 'call:start', start)).callId });
  await expect(send(ram, 'call:start', start)).resolves.toMatchObject({ error: { code: 'RATE_LIMITED' } });
});

describe('group calls', () => {
  const startTeam = { conversationId: team, video: true };
  const eve = { id: third, displayName: 'Eve' };
  /** Ram calls the group; Sham and Eve are online. */
  async function ringTeam() {
    const [ramSocket, sham, eveSocket] = [await join(ids.user), await join(ids.peer), await join(third)];
    const incoming = Promise.all([next(sham, 'call:incoming'), next(eveSocket, 'call:incoming')]);
    const reply = await send(ramSocket, 'call:start', startTeam);
    return { ramSocket, sham, eveSocket, reply, callId: reply.callId as string, incoming: await incoming };
  }

  test('ring every member, and newcomers are introduced to everyone who is already there', async () => {
    const { ramSocket, sham, eveSocket, callId, reply, incoming } = await ringTeam();
    expect(reply).toEqual({ ok: true, callId, video: true, ringing: true, participants: [] });
    const invitation = { callId, conversationId: team, video: true, caller: ram, groupName: 'Team' };
    expect(incoming).toEqual([invitation, invitation]);
    await expect(send(sham, 'call:accept', { callId })).resolves.toEqual({ ok: true, participants: [ram] });
    const introduced = Promise.all([next(ramSocket, 'call:joined'), next(sham, 'call:joined')]);
    await expect(send(eveSocket, 'call:accept', { callId })).resolves.toEqual({ ok: true, participants: [ram, { id: ids.peer, displayName: 'Sham' }] });
    await expect(introduced).resolves.toEqual([{ callId, user: eve }, { callId, user: eve }]);

    const signal = { description: { type: 'offer', sdp: 'v=0' } };
    const leaked = jest.fn();
    ramSocket.on('call:signal', leaked);
    const received = next(eveSocket, 'call:signal');
    await send(sham, 'call:signal', { callId, to: third, signal });
    await expect(received).resolves.toEqual({ callId, from: ids.peer, signal });
    await send(ramSocket, 'call:signal', { callId, to: ids.user, signal }); // events arrive in order, so a leaked one would be here by now
    expect(leaked).not.toHaveBeenCalled();
  });

  test('go on when someone leaves, and end when one person is left', async () => {
    const { ramSocket, sham, eveSocket, callId } = await ringTeam();
    await send(sham, 'call:accept', { callId });
    await send(eveSocket, 'call:accept', { callId });
    const left = next(sham, 'call:left');
    await send(ramSocket, 'call:end', { callId }); // even the person who started it
    await expect(left).resolves.toEqual({ callId, userId: ids.user });
    expect(service.logCall).not.toHaveBeenCalled();
    const ended = next(sham, 'call:ended');
    eveSocket.disconnect();
    await expect(ended).resolves.toEqual({ callId, reason: 'hangup' });
    expect(service.logCall).toHaveBeenCalledTimes(1);
    expect(lastLog()).toMatchObject({ callerId: ids.user, isGroup: true, outcome: 'answered', informedIds: [ids.user, ids.peer, third] });
  });

  test('can be joined later, also after declining', async () => {
    const { sham, eveSocket, callId } = await ringTeam();
    await send(eveSocket, 'call:end', { callId });
    await send(sham, 'call:accept', { callId });
    await expect(send(eveSocket, 'call:start', { ...startTeam, video: false })).resolves.toMatchObject({ ok: true, callId, video: true, participants: [{ id: ids.user }, { id: ids.peer }] });
  });

  test('pressing join while it rings answers the call', async () => {
    const { sham, callId } = await ringTeam();
    await expect(send(sham, 'call:start', startTeam)).resolves.toMatchObject({ ok: true, callId, participants: [ram] });
  });

  test('are shown to members while they go on, also on a page opened later', async () => {
    const { ramSocket, callId } = await ringTeam();
    const late = open(ids.peer);
    await expect(next(late, 'call:ongoing')).resolves.toEqual({ conversationId: team, call: { video: true, count: 1 } });
    const over = next(late, 'call:ongoing');
    await send(ramSocket, 'call:end', { callId });
    await expect(over).resolves.toEqual({ conversationId: team, call: null });
    expect(lastLog()).toMatchObject({ outcome: 'missed' });
  });

  test('are missed when everyone declines, or nobody answers in time', async () => {
    const timers = jest.spyOn(global, 'setTimeout');
    const { ramSocket, sham, eveSocket, callId } = await ringTeam();
    await send(sham, 'call:end', { callId });
    const ended = Promise.all([next(ramSocket, 'call:ended'), next(eveSocket, 'call:ended')]);
    (timers.mock.calls.find(([, delay]) => delay === ringTimeout)![0] as () => void)();
    await expect(ended).resolves.toEqual([{ callId, reason: 'no-answer' }, { callId, reason: 'no-answer' }]);
    expect(lastLog()).toMatchObject({ outcome: 'missed', informedIds: [ids.user] });
  });

  test('conflict: people on another call are not disturbed', async () => {
    await answer(); // Ram and Sham
    const [eveSocket, sham] = [await join(third), clients[1]!];
    const disturbed = jest.fn();
    sham.on('call:incoming', disturbed);
    await expect(send(eveSocket, 'call:start', startTeam)).resolves.toMatchObject({ error: { code: 'USER_BUSY', message: 'Everyone is on another call.' } });
    await send(sham, 'call:end', { callId: ids.file });
    expect(disturbed).not.toHaveBeenCalled();
  });

  test('conflict: a full call cannot be joined', async () => {
    const people = Array.from({ length: maxParticipants + 1 }, (_, index) => `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`);
    people.forEach((id) => accounts.set(id, principal({ id })));
    const sockets = await Promise.all(people.map(join));
    const { callId } = await send(sockets[0]!, 'call:start', startTeam);
    const results = [];
    for (const socket of sockets.slice(1)) results.push(await send(socket, 'call:accept', { callId }));
    expect(results.map(({ ok }) => ok)).toEqual([...Array.from({ length: maxParticipants - 1 }, () => true), false]);
    expect(results.at(-1).error.code).toBe('CALL_FULL');
  });

  test('someone removed from the group leaves the call and cannot answer it any more', async () => {
    const { ramSocket, sham, eveSocket, callId } = await ringTeam();
    await send(sham, 'call:accept', { callId });
    const [left, ended] = [next(ramSocket, 'call:left'), next(sham, 'call:ended')];
    removeFromCall(ids.conversation, ids.peer); // another chat
    removeFromCall(team, ids.peer);
    await expect(left).resolves.toEqual({ callId, userId: ids.peer });
    await expect(ended).resolves.toEqual({ callId, reason: 'hangup' });
    service.requireCallParties.mockRejectedValueOnce(new HttpError(404, 'CONVERSATION_NOT_FOUND', 'No.'));
    await expect(send(eveSocket, 'call:accept', { callId })).resolves.toMatchObject({ error: { code: 'CONVERSATION_NOT_FOUND' } });
  });
});

import { randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import { guard, handle, rateLimit, requireChat, room, socketUserId } from '../../middleware/socket.js';
import { HttpError } from '../../utils/http-error.js';
import type { MessageView } from '../chat/chat.model.js';
import { logCall, requireCallParties, type CallOutcome } from './calls.service.js';
import { callEvent, signalEvent, startCallEvent } from './calls.validation.js';

/*
 * The server rings people and passes on what their browsers need to connect to each other.
 * Sound and video travel directly between the browsers and never reach the server. In a group call every
 * browser is connected to every other one: whoever is already in the call makes the offer to a newcomer.
 */
interface Person { id: string; displayName: string }
interface Call {
  id: string;
  conversationId: string;
  /** Null for a call between two people. */
  groupName: string | null;
  video: boolean;
  caller: Person;
  /** Everyone who was invited or joined. */
  people: Map<string, Person>;
  ringing: Set<string>;
  /** People in the call, with the tab they use. */
  joined: Map<string, Socket>;
  /** Everyone who has been in the call, or declined a direct one. */
  informed: Set<string>;
  answeredAt?: number;
  ringTimer?: NodeJS.Timeout;
}
type EndReason = 'hangup' | 'declined' | 'cancelled' | 'no-answer' | 'disconnected' | 'answered-elsewhere';

export const ringTimeout = 40_000;
/** Every browser sends its video to all others, which limits the size of a call. */
export const maxParticipants = 8;
/** A person takes part in, or is called for, one call at a time. */
const callOfUser = new Map<string, Call>();
const callOfConversation = new Map<string, Call>();
let leaveCall: ((call: Call, userId: string, reason: EndReason) => void) | undefined;

/** Call after someone was removed from a group. */
export function removeFromCall(conversationId: string, userId: string): void {
  const call = callOfUser.get(userId);
  if (call?.conversationId === conversationId) leaveCall?.(call, userId, 'hangup');
}

export function registerCalls(io: Server, publishMessage: (message: MessageView, userIds: string[]) => void): void {
  const calls = io.of('/calls');
  leaveCall = leave;
  guard(calls, requireChat);
  calls.on('connection', (socket) => {
    const userId = socketUserId(socket);
    void socket.join(room(userId));
    // Access may have been removed between the handshake and joining the room.
    requireChat(userId).catch(() => socket.disconnect());

    // A page that was opened or reloaded while the phone is ringing rings too.
    const current = callOfUser.get(userId);
    if (current?.ringing.has(userId)) socket.emit('call:incoming', incomingEvent(current));
    for (const call of callOfConversation.values()) {
      if (call.groupName !== null && call.people.has(userId)) socket.emit('call:ongoing', ongoingEvent(call));
    }

    const limitCalls = rateLimit(10, 60_000, 'You are calling too often. Try again in a minute.');

    /** Starts a call, or joins the one that is already going on in the group. */
    handle(socket, 'call:start', startCallEvent, async ({ conversationId, video }) => {
      limitCalls();
      const { me, others, groupName } = await requireCallParties(userId, conversationId);
      requireConnected();
      const ongoing = groupName === null ? undefined : callOfConversation.get(conversationId);
      const mine = callOfUser.get(userId);
      if (mine && !(mine === ongoing && mine.ringing.has(userId))) {
        throw new HttpError(409, 'ALREADY_IN_CALL', 'You are already in a call.');
      }
      const person = { id: userId, displayName: me.displayName };
      if (ongoing) return { callId: ongoing.id, video: ongoing.video, ringing: false, participants: join(ongoing, person, socket) };

      const called = others.filter(({ id }) => !callOfUser.has(id));
      const call: Call = {
        id: randomUUID(), conversationId, groupName, video, caller: person,
        people: new Map([person, ...others].map(({ id, displayName }) => [id, { id, displayName }])),
        ringing: new Set(called.map(({ id }) => id)), joined: new Map(), informed: new Set(),
      };
      if (called.length === 0) {
        record(call, 'missed');
        throw new HttpError(409, 'USER_BUSY', groupName === null ? `${others[0]!.displayName} is on another call.` : 'Everyone is on another call.');
      }
      callOfConversation.set(conversationId, call);
      called.forEach(({ id }) => callOfUser.set(id, call));
      call.ringTimer = setTimeout(() => stopRinging(call), ringTimeout);
      join(call, person, socket);
      calls.to(called.map(({ id }) => room(id))).emit('call:incoming', incomingEvent(call));
      return { callId: call.id, video, ringing: called.some(({ id }) => calls.adapter.rooms.has(room(id))), participants: [] };
    });

    handle(socket, 'call:accept', callEvent, async ({ callId }) => {
      const { conversationId } = requireCall(callId);
      const { me } = await requireCallParties(userId, conversationId);
      requireConnected();
      const call = requireCall(callId); // It may have ended in the meantime.
      if (!call.ringing.has(userId)) throw callEnded();
      return { participants: join(call, { id: userId, displayName: me.displayName }, socket) };
    });

    handle(socket, 'call:signal', signalEvent, async ({ callId, to, signal }) => {
      const call = requireCall(callId);
      const other = call.joined.get(to);
      if (call.joined.get(userId) !== socket || !other || to === userId) throw callEnded();
      other.emit('call:signal', { callId, from: userId, signal });
      return {};
    });

    handle(socket, 'call:end', callEvent, async ({ callId }) => {
      const call = requireCall(callId);
      // Until someone answers, each of their tabs can decline.
      const declines = call.ringing.has(userId);
      if (!declines && call.joined.get(userId) !== socket) throw callEnded();
      leave(call, userId, declines ? 'declined' : 'hangup');
      return {};
    });

    socket.on('disconnect', () => {
      const call = callOfUser.get(userId);
      if (call?.joined.get(userId) === socket) leave(call, userId, 'disconnected');
    });

    function requireCall(callId: string): Call {
      const call = callOfUser.get(userId);
      if (call?.id !== callId) throw callEnded();
      return call;
    }

    function requireConnected(): void {
      if (!socket.connected) throw callEnded();
    }
  });

  /** Returns the people who were in the call already. */
  function join(call: Call, person: Person, socket: Socket): Person[] {
    if (call.joined.size >= maxParticipants) {
      throw new HttpError(409, 'CALL_FULL', `A call can have at most ${maxParticipants} people.`);
    }
    const others = [...call.joined.keys()].map((id) => call.people.get(id)!);
    call.joined.forEach((other) => other.emit('call:joined', { callId: call.id, user: person }));
    if (others.length > 0) call.answeredAt ??= Date.now();
    if (call.ringing.delete(person.id)) {
      calls.to(room(person.id)).except(socket.id).emit('call:ended', { callId: call.id, reason: 'answered-elsewhere' });
    }
    if (call.ringing.size === 0 && others.length > 0) clearTimeout(call.ringTimer);
    call.people.set(person.id, person);
    call.joined.set(person.id, socket);
    call.informed.add(person.id);
    callOfUser.set(person.id, call);
    announce(call);
    return others;
  }

  function leave(call: Call, userId: string, reason: EndReason): void {
    if (call.groupName === null) {
      if (reason === 'declined') call.informed.add(userId);
      finish(call, call.answeredAt || reason === 'declined' ? reason : 'cancelled');
      return;
    }
    call.ringing.delete(userId);
    const wasJoined = call.joined.delete(userId);
    callOfUser.delete(userId);
    calls.to(room(userId)).emit('call:ended', { callId: call.id, reason });
    if (wasJoined) call.joined.forEach((other) => other.emit('call:left', { callId: call.id, userId }));
    settle(call);
  }

  function stopRinging(call: Call): void {
    if (call.groupName === null) {
      finish(call, 'no-answer');
      return;
    }
    call.ringing.forEach((id) => {
      callOfUser.delete(id);
      calls.to(room(id)).emit('call:ended', { callId: call.id, reason: 'no-answer' });
    });
    call.ringing.clear();
    settle(call);
  }

  /** A group call is over when nobody is left to talk to. */
  function settle(call: Call): void {
    if (call.joined.size > 1 || (call.joined.size === 1 && call.ringing.size > 0)) announce(call);
    else finish(call, call.answeredAt ? 'hangup' : call.joined.size === 0 ? 'cancelled' : 'no-answer');
  }

  function finish(call: Call, reason: EndReason): void {
    clearTimeout(call.ringTimer);
    callOfConversation.delete(call.conversationId);
    const present = [...call.joined.keys(), ...call.ringing];
    present.forEach((id) => callOfUser.delete(id));
    if (present.length > 0) calls.to(present.map(room)).emit('call:ended', { callId: call.id, reason });
    announce(call);
    record(call, call.answeredAt ? 'answered' : reason === 'declined' ? 'declined' : 'missed');
  }

  /** Shows the members of a group that there is a call they can join, or that it is over. */
  function announce(call: Call): void {
    if (call.groupName !== null) calls.to([...call.people.keys()].map(room)).emit('call:ongoing', ongoingEvent(call));
  }

  /** The call itself is over, so a failure here must not affect anyone. */
  function record(call: Call, outcome: CallOutcome): void {
    const { id, conversationId, video, caller, groupName, informed } = call;
    const seconds = call.answeredAt ? Math.round((Date.now() - call.answeredAt) / 1000) : 0;
    logCall({ id, conversationId, video, callerId: caller.id, isGroup: groupName !== null, informedIds: [...informed], outcome, seconds })
      .then(({ message, recipientIds }) => publishMessage(message, [caller.id, ...recipientIds]))
      .catch((error: unknown) => {
        console.error('Call could not be added to the chat', { errorType: error instanceof Error ? error.name : 'UnknownError' });
      });
  }
}

const callEnded = () => new HttpError(404, 'CALL_ENDED', 'This call has ended.');
const incomingEvent = ({ id, conversationId, video, caller, groupName }: Call) => ({ callId: id, conversationId, video, caller, groupName });
const ongoingEvent = (call: Call) => ({
  conversationId: call.conversationId,
  call: callOfConversation.get(call.conversationId) === call ? { video: call.video, count: call.joined.size } : null,
});

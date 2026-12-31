import { HttpError } from '../../utils/http-error.js';
import type { MessageView, Peer } from '../chat/chat.model.js';
import { canChat, markReceipt, requireMembership, sendMessage } from '../chat/chat.service.js';

export type CallOutcome = 'answered' | 'declined' | 'missed';
export interface FinishedCall {
  id: string;
  conversationId: string;
  callerId: string;
  /** Everyone who took part, or declined a direct call. They do not need to be told about it. */
  informedIds: string[];
  isGroup: boolean;
  video: boolean;
  outcome: CallOutcome;
  seconds: number;
}

/** The user, and the other members of the chat who can be called. */
export async function requireCallParties(
  userId: string,
  conversationId: string,
): Promise<{ me: Peer; others: Peer[]; groupName: string | null }> {
  const { me, others, isGroup } = await requireMembership(userId, conversationId);
  const available = others.map((member) => member.user).filter(canChat);
  if (available.length === 0) {
    throw new HttpError(409, 'PEER_UNAVAILABLE', isGroup ? 'Nobody in this group is available for calls.' : 'This person is not available for calls.');
  }
  return { me: me.user, others: available, groupName: me.conversation.name };
}

export function describeCall({ video, isGroup, outcome, seconds }: Pick<FinishedCall, 'video' | 'isGroup' | 'outcome' | 'seconds'>): string {
  const icon = video ? '📹' : '📞';
  const kind = `${isGroup ? 'group ' : ''}${video ? 'video' : 'voice'} call`;
  if (outcome === 'missed') return `${icon} Missed ${kind}`;
  const label = `${icon} ${kind[0]!.toUpperCase()}${kind.slice(1)}`;
  if (outcome === 'declined') return `${label} declined`;
  return `${label} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Adds the call to the chat as a message from the caller. It is unread only for people who missed the call. */
export async function logCall(call: FinishedCall): Promise<{ message: MessageView; recipientIds: string[] }> {
  const { id: clientId, conversationId, callerId } = call;
  const { message, recipientIds } = await sendMessage(callerId, { conversationId, clientId, body: describeCall(call) });
  const readers = call.informedIds.filter((id) => recipientIds.includes(id));
  await Promise.all(readers.map((id) => markReceipt(id, { conversationId, messageId: message.id }, true)));
  return { message, recipientIds };
}

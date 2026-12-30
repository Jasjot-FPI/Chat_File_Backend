import { Role } from '@prisma/client';
import { getWorkspaceId } from '../workspace/workspace.service.js';
import { HttpError } from '../../utils/http-error.js';
import * as chatModel from './chat.model.js';
import type { ConversationRecord, MessageView, NewMessage, Peer } from './chat.model.js';

const canChat = (user: Peer): boolean => user.role === Role.USER && user.isActive && user.chatEnabled;
const notFound = () => new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation was not found.');

export async function listContacts(userId: string, search = '') {
  return chatModel.findContacts(userId, search);
}

function toConversationView(conversation: ConversationRecord, userId: string, unreadCount: number) {
  const peerMember = conversation.members.find((member) => member.userId !== userId);
  if (!peerMember) throw notFound();
  const { id, displayName, email } = peerMember.user;
  return {
    id: conversation.id,
    peer: { id, displayName, email, available: canChat(peerMember.user) },
    peerDeliveredAt: peerMember.lastDeliveredAt,
    peerReadAt: peerMember.lastReadAt,
    lastMessage: conversation.messages[0] ?? null,
    unreadCount,
    updatedAt: conversation.updatedAt,
  };
}

/** Conversations without messages are left out: opening a chat should not notify the other person. */
export async function listConversations(userId: string) {
  const conversations = await chatModel.findConversations(userId);
  const unread = await chatModel.countUnread(userId, conversations.map((conversation) => conversation.id));
  return conversations.map((item) => toConversationView(item, userId, unread.get(item.id) ?? 0));
}

export async function openDirectConversation(userId: string, peerId: string) {
  if (userId === peerId) {
    throw new HttpError(400, 'INVALID_PEER', 'You cannot start a conversation with yourself.');
  }
  const peer = await chatModel.findPeer(peerId);
  if (!peer || !canChat(peer)) {
    throw new HttpError(404, 'PEER_UNAVAILABLE', 'This person is not available for chat.');
  }
  const conversation = await chatModel.findOrCreateDirectConversation(await getWorkspaceId(), userId, peerId);
  const unread = await chatModel.countUnread(userId, [conversation.id]);
  return toConversationView(conversation, userId, unread.get(conversation.id) ?? 0);
}

/** Every read or write of a conversation goes through this membership check. */
export async function requireMembership(userId: string, conversationId: string): Promise<{ peer: Peer }> {
  const members = await chatModel.findMembers(conversationId);
  const peer = members.find((member) => member.userId !== userId);
  if (!members.some((member) => member.userId === userId) || !peer) throw notFound();
  return { peer: peer.user };
}

async function requireMessage(conversationId: string, messageId: string) {
  const message = await chatModel.findMessage(conversationId, messageId);
  if (!message) throw new HttpError(404, 'MESSAGE_NOT_FOUND', 'Message was not found.');
  return message;
}

export async function listMessages(userId: string, conversationId: string, options: { before?: string; limit: number }) {
  await requireMembership(userId, conversationId);
  const before = options.before ? await requireMessage(conversationId, options.before) : null;
  // One extra row tells whether there is another page.
  const rows = await chatModel.findMessages(conversationId, before, options.limit + 1);
  return { messages: rows.slice(0, options.limit).reverse(), hasMore: rows.length > options.limit };
}

export async function sendMessage(
  senderId: string,
  input: NewMessage,
): Promise<{ message: MessageView; recipientId: string; created: boolean }> {
  const { peer } = await requireMembership(senderId, input.conversationId);
  const existing = await chatModel.findSentMessage(senderId, input);
  if (existing) return { message: existing, recipientId: peer.id, created: false };
  if (!canChat(peer)) {
    throw new HttpError(409, 'PEER_UNAVAILABLE', 'This person is no longer available for chat.');
  }

  try {
    return { message: await chatModel.insertMessage(senderId, input), recipientId: peer.id, created: true };
  } catch (error) {
    const duplicate = chatModel.isUniqueViolation(error) ? await chatModel.findSentMessage(senderId, input) : null;
    if (!duplicate) throw error;
    return { message: duplicate, recipientId: peer.id, created: false };
  }
}

/** Moves the member's delivered (and optionally read) marker forward to a message; it never moves back. */
export async function markReceipt(userId: string, input: { conversationId: string; messageId: string }, read: boolean) {
  const { peer } = await requireMembership(userId, input.conversationId);
  const message = await requireMessage(input.conversationId, input.messageId);
  const member = { conversationId: input.conversationId, userId };
  const changed = await chatModel.advanceReceipt(member, message.createdAt, read);
  return { receipt: await chatModel.getReceipt(member), peerId: peer.id, changed };
}

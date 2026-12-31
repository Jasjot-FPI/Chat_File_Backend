import { hasModule } from '../../utils/access.js';
import { getWorkspaceId } from '../workspace/workspace.service.js';
import { HttpError } from '../../utils/http-error.js';
import { describeUpload, removeStoredFile, type Upload } from '../files/file-storage.js';
import * as chatModel from './chat.model.js';
import type { ConversationRecord, Member, MessageView, NewAttachment, NewMessage, Peer } from './chat.model.js';

export const canChat = (user: Peer): boolean => user.isActive && hasModule(user, 'CHAT');
const maxGroupMembers = 100;
const notFound = () => new HttpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation was not found.');

export async function listContacts(userId: string, search = '') {
  return chatModel.findContacts(userId, search);
}

function toConversationView(conversation: ConversationRecord, userId: string, unreadCount: number) {
  if (conversation.name !== null) return toGroupView(conversation, conversation.name, userId, unreadCount);
  const peerMember = conversation.members.find((member) => member.userId !== userId);
  if (!peerMember) throw notFound();
  const { id, displayName, email, lastSeenAt } = peerMember.user;
  return {
    id: conversation.id,
    group: null,
    peer: { id, displayName, email, available: canChat(peerMember.user), lastSeenAt },
    ...mySettings(conversation, userId),
    peerDeliveredAt: peerMember.lastDeliveredAt,
    peerReadAt: peerMember.lastReadAt,
    lastMessage: conversation.messages[0] ?? null,
    unreadCount,
    updatedAt: conversation.updatedAt,
  };
}

function mySettings({ members }: ConversationRecord, userId: string) {
  const me = members.find((member) => member.userId === userId);
  return { pinned: Boolean(me?.pinnedAt), archived: me?.isArchived ?? false };
}

function toGroupView(conversation: ConversationRecord, name: string, userId: string, unreadCount: number) {
  const joinedAt = conversation.members.find((member) => member.userId === userId)?.joinedAt;
  const lastMessage = conversation.messages[0];
  return {
    id: conversation.id,
    group: {
      name,
      members: conversation.members.map(({ user, isAdmin, lastDeliveredAt, lastReadAt }) => ({
        id: user.id,
        displayName: user.displayName,
        email: user.email,
        available: canChat(user),
        isAdmin,
        lastDeliveredAt,
        lastReadAt,
      })),
    },
    peer: null,
    ...mySettings(conversation, userId),
    peerDeliveredAt: null,
    peerReadAt: null,
    // Messages from before joining stay hidden.
    lastMessage: lastMessage && joinedAt && lastMessage.createdAt >= joinedAt ? lastMessage : null,
    unreadCount,
    updatedAt: conversation.updatedAt,
  };
}

/** Direct chats without messages are left out: opening a chat should not notify the other person. */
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
export async function requireMembership(userId: string, conversationId: string) {
  const members = await chatModel.findMembers(conversationId);
  const me = members.find((member) => member.userId === userId);
  const others = members.filter((member) => member.userId !== userId);
  const isGroup = Boolean(me && me.conversation.name !== null);
  if (!me || (!isGroup && others.length === 0)) throw notFound();
  return {
    me,
    others,
    isGroup,
    otherIds: others.map((member) => member.userId),
    /** Group members only see messages sent after they joined. */
    since: isGroup ? me.joinedAt : undefined,
  };
}

async function requireMessage(conversationId: string, messageId: string, since?: Date) {
  const message = await chatModel.findMessage(conversationId, messageId, since);
  if (!message) throw new HttpError(404, 'MESSAGE_NOT_FOUND', 'Message was not found.');
  return message;
}

export async function listMessages(userId: string, conversationId: string, options: { before?: string; limit: number }) {
  const { since } = await requireMembership(userId, conversationId);
  const before = options.before ? await requireMessage(conversationId, options.before, since) : null;
  // One extra row tells whether there is another page.
  const rows = await chatModel.findMessages(userId, conversationId, before, options.limit + 1, since);
  return { messages: rows.slice(0, options.limit).reverse(), hasMore: rows.length > options.limit };
}

export async function sendMessage(
  senderId: string,
  input: NewMessage,
  attachment?: NewAttachment,
): Promise<{ message: MessageView; recipientIds: string[]; created: boolean }> {
  const { others, otherIds: recipientIds, isGroup, since } = await requireMembership(senderId, input.conversationId);
  const existing = await chatModel.findSentMessage(senderId, input);
  if (existing) return { message: existing, recipientIds, created: false };
  if (!isGroup && !others.some((member) => canChat(member.user))) {
    throw new HttpError(409, 'PEER_UNAVAILABLE', 'This person is no longer available for chat.');
  }

  if (input.replyToId) await requireMessage(input.conversationId, input.replyToId, since);

  try {
    return { message: await chatModel.insertMessage(senderId, input, attachment), recipientIds, created: true };
  } catch (error) {
    const duplicate = chatModel.isUniqueViolation(error) ? await chatModel.findSentMessage(senderId, input) : null;
    if (!duplicate) throw error;
    return { message: duplicate, recipientIds, created: false };
  }
}

/** Sends an uploaded file as a message of its own. The file is removed again when no new message was stored. */
export async function sendAttachment(senderId: string, input: { conversationId: string; clientId: string; replyToId?: string }, upload: Upload) {
  let stored = false;
  try {
    const attachment = { ...await describeUpload(upload), sizeBytes: upload.size, storageKey: upload.filename };
    const result = await sendMessage(senderId, { ...input, body: '' }, attachment);
    stored = result.created;
    return result;
  } finally {
    if (!stored) await removeStoredFile(upload.filename);
  }
}

export async function getAttachment(userId: string, conversationId: string, messageId: string) {
  const { since } = await requireMembership(userId, conversationId);
  const attachment = await chatModel.findAttachment(conversationId, messageId, since);
  if (!attachment) throw new HttpError(404, 'FILE_NOT_FOUND', 'File was not found.');
  return attachment;
}

/** Moves the member's delivered (and optionally read) marker forward to a message; it never moves back. */
export async function markReceipt(userId: string, input: { conversationId: string; messageId: string }, read: boolean) {
  const { otherIds, since } = await requireMembership(userId, input.conversationId);
  const message = await requireMessage(input.conversationId, input.messageId, since);
  const member = { conversationId: input.conversationId, userId };
  const changed = await chatModel.advanceReceipt(member, message.createdAt, read);
  return { receipt: await chatModel.getReceipt(member), otherIds, changed };
}

async function requireChatUsers(userIds: string[]): Promise<void> {
  if (await chatModel.countChatUsers(userIds) !== userIds.length) {
    throw new HttpError(409, 'PEER_UNAVAILABLE', 'Someone you selected is not available for chat.');
  }
}

function requireRoom(memberCount: number): void {
  if (memberCount > maxGroupMembers) {
    throw new HttpError(409, 'GROUP_FULL', `A group can have at most ${maxGroupMembers} members.`);
  }
}

async function requireGroup(userId: string, conversationId: string) {
  const membership = await requireMembership(userId, conversationId);
  if (!membership.isGroup) throw notFound();
  return { ...membership, memberIds: [userId, ...membership.otherIds] };
}

async function requireGroupAdmin(userId: string, conversationId: string) {
  const group = await requireGroup(userId, conversationId);
  if (!group.me.isAdmin) throw new HttpError(403, 'NOT_GROUP_ADMIN', 'Only group admins can do this.');
  return group;
}

function requireOther(others: Member[], userId: string): void {
  if (!others.some((member) => member.userId === userId)) {
    throw new HttpError(404, 'MEMBER_NOT_FOUND', 'This person is not in the group.');
  }
}

/** The creator becomes the first admin. */
export async function createGroup(userId: string, input: { name: string; memberIds: string[] }) {
  const memberIds = [...new Set(input.memberIds)].filter((id) => id !== userId);
  if (memberIds.length === 0) throw new HttpError(400, 'NO_MEMBERS', 'Add at least one other person.');
  requireRoom(memberIds.length + 1);
  await requireChatUsers(memberIds);
  const group = await chatModel.createGroup(await getWorkspaceId(), input.name, userId, memberIds);
  return { conversation: toConversationView(group, userId, 0), memberIds: [userId, ...memberIds] };
}

/* The functions below return the ids of everyone whose conversation list changes. */

export async function renameGroup(userId: string, conversationId: string, name: string): Promise<string[]> {
  const { memberIds } = await requireGroupAdmin(userId, conversationId);
  await chatModel.renameGroup(conversationId, name);
  return memberIds;
}

export async function addGroupMembers(userId: string, conversationId: string, userIds: string[]): Promise<string[]> {
  const { memberIds } = await requireGroupAdmin(userId, conversationId);
  const added = [...new Set(userIds)].filter((id) => !memberIds.includes(id));
  if (added.length === 0) return [];
  requireRoom(memberIds.length + added.length);
  await requireChatUsers(added);
  await chatModel.addGroupMembers(conversationId, added);
  return [...memberIds, ...added];
}

export async function setGroupAdmin(userId: string, conversationId: string, memberId: string, isAdmin: boolean): Promise<string[]> {
  const { memberIds, others } = await requireGroupAdmin(userId, conversationId);
  requireOther(others, memberId);
  await chatModel.setGroupAdmin(conversationId, memberId, isAdmin);
  return memberIds;
}

/** Admins can remove anyone; everyone can remove themselves, which is leaving the group. */
export async function removeGroupMember(userId: string, conversationId: string, memberId: string): Promise<string[]> {
  const leaving = memberId === userId;
  const { memberIds, others } = await (leaving ? requireGroup : requireGroupAdmin)(userId, conversationId);
  if (!leaving) requireOther(others, memberId);
  await chatModel.removeGroupMember(conversationId, memberId);
  return memberIds;
}

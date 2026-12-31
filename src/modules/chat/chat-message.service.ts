import { randomUUID } from 'node:crypto';
import { HttpError } from '../../utils/http-error.js';
import { copyStoredFile, removeStoredFile } from '../files/file-storage.js';
import * as chatModel from './chat.model.js';
import type { MessageView } from './chat.model.js';
import { requireMembership, sendMessage } from './chat.service.js';

/** What people can do with a message that was already sent. */

export const editWindowMinutes = 15;

/** `memberIds` is everyone who must see the change. */
interface Change { message: MessageView; memberIds: string[] }

async function requireVisibleMessage(userId: string, conversationId: string, messageId: string) {
  const membership = await requireMembership(userId, conversationId);
  const message = await chatModel.findVisibleMessage(userId, conversationId, messageId, membership.since);
  if (!message) throw new HttpError(404, 'MESSAGE_NOT_FOUND', 'Message was not found.');
  return { ...membership, message, memberIds: [userId, ...membership.otherIds] };
}

function requireNotDeleted(message: MessageView): void {
  if (message.deletedAt) throw new HttpError(409, 'MESSAGE_DELETED', 'This message was deleted.');
}

export async function editMessage(userId: string, conversationId: string, messageId: string, body: string): Promise<Change> {
  const { message, memberIds } = await requireVisibleMessage(userId, conversationId, messageId);
  requireNotDeleted(message);
  if (message.senderId !== userId || message.attachment || message.isForwarded) {
    throw new HttpError(403, 'NOT_EDITABLE', 'Only your own text messages can be edited.');
  }
  if (Date.now() - message.createdAt.getTime() > editWindowMinutes * 60_000) {
    throw new HttpError(409, 'EDIT_TOO_LATE', `Messages can be edited for ${editWindowMinutes} minutes.`);
  }
  return { message: await chatModel.editMessage(messageId, body), memberIds };
}

/** Senders can delete their own messages, and group admins every message in the group. */
export async function deleteForEveryone(userId: string, conversationId: string, messageId: string): Promise<Change> {
  const { message, me, isGroup, memberIds } = await requireVisibleMessage(userId, conversationId, messageId);
  requireNotDeleted(message);
  if (message.senderId !== userId && !(isGroup && me.isAdmin)) {
    throw new HttpError(403, 'NOT_YOUR_MESSAGE', 'You can only delete your own messages for everyone.');
  }
  const file = message.attachment ? await chatModel.findAttachment(conversationId, messageId) : null;
  const deleted = await chatModel.clearMessage(messageId);
  if (file) await removeStoredFile(file.storageKey);
  return { message: deleted, memberIds };
}

export async function deleteForMe(userId: string, conversationId: string, messageId: string): Promise<void> {
  await requireVisibleMessage(userId, conversationId, messageId);
  await chatModel.hideMessage(userId, messageId);
}

/** Everyone has at most one reaction per message. Null removes it. */
export async function reactToMessage(userId: string, conversationId: string, messageId: string, emoji: string | null): Promise<Change> {
  const { message, memberIds } = await requireVisibleMessage(userId, conversationId, messageId);
  requireNotDeleted(message);
  return { message: await chatModel.setReaction(userId, messageId, emoji), memberIds };
}

/** One unavailable chat does not stop the others. A file is copied, so deleting one message keeps the other. */
export async function forwardMessage(userId: string, conversationId: string, messageId: string, targetIds: string[]) {
  const { message } = await requireVisibleMessage(userId, conversationId, messageId);
  requireNotDeleted(message);
  const file = message.attachment ? await chatModel.findAttachment(conversationId, messageId) : null;
  const sent: Change[] = [];
  let failed = 0;
  for (const targetId of new Set(targetIds)) {
    let storageKey: string | undefined;
    try {
      if (message.attachment) {
        if (!file) throw new HttpError(404, 'FILE_NOT_FOUND', 'File was not found.');
        storageKey = await copyStoredFile(file.storageKey);
      }
      const result = await sendMessage(
        userId,
        { conversationId: targetId, body: message.body, clientId: randomUUID(), isForwarded: true },
        message.attachment && storageKey ? { ...message.attachment, storageKey } : undefined,
      );
      sent.push({ message: result.message, memberIds: [userId, ...result.recipientIds] });
    } catch (error) {
      if (storageKey) await removeStoredFile(storageKey);
      if (!(error instanceof HttpError)) console.error('Message could not be forwarded', { errorType: error instanceof Error ? error.name : 'UnknownError' });
      failed += 1;
    }
  }
  return { sent, failed };
}

export async function searchMessages(userId: string, conversationId: string, query: string) {
  const { since } = await requireMembership(userId, conversationId);
  return chatModel.searchMessages(userId, conversationId, query, since);
}

/** Only changes the list of this user. */
export async function updateChatSettings(userId: string, conversationId: string, change: { pinned?: boolean; archived?: boolean }) {
  await requireMembership(userId, conversationId);
  await chatModel.updateMemberSettings(userId, conversationId, change);
}

import { z } from 'zod';

export const listContactsRequest = {
  query: z.object({ search: z.string().trim().max(100).optional() }).strict(),
};

export const openConversationRequest = { body: z.object({ userId: z.uuid() }).strict() };

export const listMessagesRequest = {
  params: z.object({ conversationId: z.uuid() }),
  query: z.object({
    before: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  }).strict(),
};

export const sendAttachmentRequest = {
  params: z.object({ conversationId: z.uuid() }),
  query: z.object({ clientId: z.uuid(), replyToId: z.uuid().optional() }).strict(),
};

const messageParams = z.object({ conversationId: z.uuid(), messageId: z.uuid() });
const messageBody = z.string().trim().min(1).max(4000);

export const getAttachmentRequest = { params: messageParams };
export const editMessageRequest = { params: messageParams, body: z.object({ body: messageBody }).strict() };
export const deleteMessageRequest = { params: messageParams, query: z.object({ for: z.enum(['me', 'everyone']) }).strict() };
/** An emoji can consist of several code points, but never contains letters. */
export const reactRequest = {
  params: messageParams,
  body: z.object({ emoji: z.string().min(1).max(20).regex(/^[^\p{L}\s<>]*[\p{Extended_Pictographic}\p{RI}][^\p{L}\s<>]*$/u).nullable() }).strict(),
};
export const forwardMessageRequest = {
  params: messageParams,
  body: z.object({ conversationIds: z.array(z.uuid()).min(1).max(20) }).strict(),
};
export const searchMessagesRequest = {
  params: z.object({ conversationId: z.uuid() }),
  query: z.object({ q: z.string().trim().min(1).max(100) }).strict(),
};
export const chatSettingsRequest = {
  params: z.object({ conversationId: z.uuid() }),
  body: z.object({ pinned: z.boolean().optional(), archived: z.boolean().optional() }).strict(),
};

const groupParams = z.object({ conversationId: z.uuid() });
const memberParams = z.object({ conversationId: z.uuid(), userId: z.uuid() });
const groupName = z.string().trim().min(1).max(100);
const userIds = z.array(z.uuid()).min(1).max(100);

export const createGroupRequest = { body: z.object({ name: groupName, memberIds: userIds }).strict() };
export const renameGroupRequest = { params: groupParams, body: z.object({ name: groupName }).strict() };
export const addGroupMembersRequest = { params: groupParams, body: z.object({ userIds }).strict() };
export const setGroupAdminRequest = { params: memberParams, body: z.object({ isAdmin: z.boolean() }).strict() };
export const removeGroupMemberRequest = { params: memberParams };

const conversation = { conversationId: z.uuid() };

/** Payloads of the Socket.IO events. */
export const sendMessageEvent = z.object({
  ...conversation,
  clientId: z.uuid(),
  body: messageBody,
  replyToId: z.uuid().optional(),
}).strict();
export const receiptEvent = z.object({ ...conversation, messageId: z.uuid() }).strict();
export const typingEvent = z.object({ ...conversation, isTyping: z.boolean() }).strict();

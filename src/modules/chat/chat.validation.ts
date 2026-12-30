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

const conversation = { conversationId: z.uuid() };

/** Payloads of the Socket.IO events. */
export const sendMessageEvent = z.object({
  ...conversation,
  clientId: z.uuid(),
  body: z.string().trim().min(1).max(4000),
}).strict();
export const receiptEvent = z.object({ ...conversation, messageId: z.uuid() }).strict();
export const typingEvent = z.object({ ...conversation, isTyping: z.boolean() }).strict();

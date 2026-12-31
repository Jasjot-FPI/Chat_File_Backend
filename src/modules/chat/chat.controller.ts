import type { RequestHandler } from 'express';
import { getValidated, validate } from '../../middleware/validate.js';
import { HttpError } from '../../utils/http-error.js';
import { getAuthenticatedUser } from '../../utils/request-auth.js';
import { removeFromCall } from '../calls/calls.socket.js';
import { sendStoredFile } from '../files/file-storage.js';
import * as messageService from './chat-message.service.js';
import * as chatService from './chat.service.js';
import { publishConversationChange, publishMessage, publishMessageChange } from './chat.socket.js';
import {
  addGroupMembersRequest, chatSettingsRequest, createGroupRequest, deleteMessageRequest, editMessageRequest,
  forwardMessageRequest, getAttachmentRequest, listContactsRequest, listMessagesRequest, openConversationRequest,
  reactRequest, removeGroupMemberRequest, renameGroupRequest, searchMessagesRequest, sendAttachmentRequest, setGroupAdminRequest,
} from './chat.validation.js';

export const validateListContacts = validate(listContactsRequest);
export const validateOpenConversation = validate(openConversationRequest);
export const validateListMessages = validate(listMessagesRequest);
export const validateSendAttachment = validate(sendAttachmentRequest);
export const validateGetAttachment = validate(getAttachmentRequest);
export const validateEditMessage = validate(editMessageRequest);
export const validateDeleteMessage = validate(deleteMessageRequest);
export const validateReact = validate(reactRequest);
export const validateForwardMessage = validate(forwardMessageRequest);
export const validateSearchMessages = validate(searchMessagesRequest);
export const validateChatSettings = validate(chatSettingsRequest);
export const validateCreateGroup = validate(createGroupRequest);
export const validateRenameGroup = validate(renameGroupRequest);
export const validateAddGroupMembers = validate(addGroupMembersRequest);
export const validateSetGroupAdmin = validate(setGroupAdminRequest);
export const validateRemoveGroupMember = validate(removeGroupMemberRequest);

export const listContacts: RequestHandler = async (request, response) => {
  const { search } = getValidated<typeof listContactsRequest>(request).query;
  response.success({ contacts: await chatService.listContacts(getAuthenticatedUser(request).id, search) });
};

export const listConversations: RequestHandler = async (request, response) => {
  response.success({ conversations: await chatService.listConversations(getAuthenticatedUser(request).id) });
};

export const openConversation: RequestHandler = async (request, response) => {
  const { userId } = getValidated<typeof openConversationRequest>(request).body;
  response.success({ conversation: await chatService.openDirectConversation(getAuthenticatedUser(request).id, userId) });
};

export const listMessages: RequestHandler = async (request, response) => {
  const { params, query } = getValidated<typeof listMessagesRequest>(request);
  response.success(await chatService.listMessages(getAuthenticatedUser(request).id, params.conversationId, query));
};

/** Runs before the body is read, so nothing is written for a conversation of other people. */
export const checkAttachmentConversation: RequestHandler = async (request, _response, next) => {
  const { conversationId } = getValidated<typeof sendAttachmentRequest>(request).params;
  await chatService.requireMembership(getAuthenticatedUser(request).id, conversationId);
  next();
};

export const sendAttachment: RequestHandler = async (request, response) => {
  if (!request.file) throw new HttpError(400, 'FILE_REQUIRED', 'Choose a file to send.');
  const { params: { conversationId }, query } = getValidated<typeof sendAttachmentRequest>(request);
  const { id } = getAuthenticatedUser(request);
  const { message, recipientIds, created } = await chatService.sendAttachment(id, { conversationId, ...query }, request.file);
  if (created) publishMessage(message, [id, ...recipientIds]);
  response.success({ message }, created ? 201 : 200);
};

export const getAttachment: RequestHandler = async (request, response) => {
  const { conversationId, messageId } = getValidated<typeof getAttachmentRequest>(request).params;
  const file = await chatService.getAttachment(getAuthenticatedUser(request).id, conversationId, messageId);
  await sendStoredFile(response, file, 'attachment');
};

export const editMessage: RequestHandler = async (request, response) => {
  const { params: { conversationId, messageId }, body } = getValidated<typeof editMessageRequest>(request);
  const { message, memberIds } = await messageService.editMessage(getAuthenticatedUser(request).id, conversationId, messageId, body.body);
  publishMessageChange(message, memberIds);
  response.success({ message });
};

export const deleteMessage: RequestHandler = async (request, response) => {
  const { params: { conversationId, messageId }, query } = getValidated<typeof deleteMessageRequest>(request);
  const { id } = getAuthenticatedUser(request);
  if (query.for === 'me') {
    await messageService.deleteForMe(id, conversationId, messageId);
    publishConversationChange(conversationId, [id]);
  } else {
    const { message, memberIds } = await messageService.deleteForEveryone(id, conversationId, messageId);
    publishMessageChange(message, memberIds);
  }
  response.status(204).end();
};

export const react: RequestHandler = async (request, response) => {
  const { params: { conversationId, messageId }, body } = getValidated<typeof reactRequest>(request);
  const { message, memberIds } = await messageService.reactToMessage(getAuthenticatedUser(request).id, conversationId, messageId, body.emoji);
  publishMessageChange(message, memberIds);
  response.success({ message });
};

export const forwardMessage: RequestHandler = async (request, response) => {
  const { params: { conversationId, messageId }, body } = getValidated<typeof forwardMessageRequest>(request);
  const { sent, failed } = await messageService.forwardMessage(getAuthenticatedUser(request).id, conversationId, messageId, body.conversationIds);
  for (const { message, memberIds } of sent) publishMessage(message, memberIds);
  response.success({ sent: sent.length, failed });
};

export const searchMessages: RequestHandler = async (request, response) => {
  const { params, query } = getValidated<typeof searchMessagesRequest>(request);
  response.success({ messages: await messageService.searchMessages(getAuthenticatedUser(request).id, params.conversationId, query.q) });
};

export const updateChatSettings: RequestHandler = async (request, response) => {
  const { params: { conversationId }, body } = getValidated<typeof chatSettingsRequest>(request);
  const { id } = getAuthenticatedUser(request);
  await messageService.updateChatSettings(id, conversationId, body);
  publishConversationChange(conversationId, [id]);
  response.status(204).end();
};

export const createGroup: RequestHandler = async (request, response) => {
  const { body } = getValidated<typeof createGroupRequest>(request);
  const { conversation, memberIds } = await chatService.createGroup(getAuthenticatedUser(request).id, body);
  publishConversationChange(conversation.id, memberIds);
  response.success({ conversation }, 201);
};

export const renameGroup: RequestHandler = async (request, response) => {
  const { params: { conversationId }, body } = getValidated<typeof renameGroupRequest>(request);
  publishConversationChange(conversationId, await chatService.renameGroup(getAuthenticatedUser(request).id, conversationId, body.name));
  response.status(204).end();
};

export const addGroupMembers: RequestHandler = async (request, response) => {
  const { params: { conversationId }, body } = getValidated<typeof addGroupMembersRequest>(request);
  publishConversationChange(conversationId, await chatService.addGroupMembers(getAuthenticatedUser(request).id, conversationId, body.userIds));
  response.status(204).end();
};

export const setGroupAdmin: RequestHandler = async (request, response) => {
  const { params: { conversationId, userId }, body } = getValidated<typeof setGroupAdminRequest>(request);
  const changed = await chatService.setGroupAdmin(getAuthenticatedUser(request).id, conversationId, userId, body.isAdmin);
  publishConversationChange(conversationId, changed);
  response.status(204).end();
};

export const removeGroupMember: RequestHandler = async (request, response) => {
  const { params: { conversationId, userId } } = getValidated<typeof removeGroupMemberRequest>(request);
  publishConversationChange(conversationId, await chatService.removeGroupMember(getAuthenticatedUser(request).id, conversationId, userId));
  removeFromCall(conversationId, userId);
  response.status(204).end();
};

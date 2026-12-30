import type { RequestHandler } from 'express';
import { getValidated, validate } from '../../middleware/validate.js';
import { getAuthenticatedUser } from '../../utils/request-auth.js';
import * as chatService from './chat.service.js';
import { listContactsRequest, listMessagesRequest, openConversationRequest } from './chat.validation.js';

export const validateListContacts = validate(listContactsRequest);
export const validateOpenConversation = validate(openConversationRequest);
export const validateListMessages = validate(listMessagesRequest);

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

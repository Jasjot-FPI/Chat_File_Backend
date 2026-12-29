import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/authenticate.js';
import { authorizeModule } from '../middleware/authorize.js';
import { listContacts, listConversations, listMessages, openDirectConversation } from '../services/chat.service.js';
import { getAuthenticatedUser } from '../utils/request-auth.js';

const contactQuery = z.object({ search: z.string().trim().max(100).optional() }).strict();
const openSchema = z.object({ userId: z.uuid() }).strict();
const historyQuery = z.object({
  before: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
}).strict();

export const chatRouter = Router();
chatRouter.use(authenticate, authorizeModule('CHAT'));

chatRouter.get('/contacts', async (request, response) => {
  const { search } = contactQuery.parse(request.query);
  response.json({ contacts: await listContacts(getAuthenticatedUser(request).id, search) });
});

chatRouter.get('/conversations', async (request, response) => {
  response.json({ conversations: await listConversations(getAuthenticatedUser(request).id) });
});

chatRouter.post('/conversations', async (request, response) => {
  const { userId } = openSchema.parse(request.body);
  response.json({ conversation: await openDirectConversation(getAuthenticatedUser(request).id, userId) });
});

chatRouter.get('/conversations/:conversationId/messages', async (request, response) => {
  const conversationId = z.uuid().parse(request.params.conversationId);
  const query = historyQuery.parse(request.query);
  response.json(await listMessages(getAuthenticatedUser(request).id, conversationId, query));
});

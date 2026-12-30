import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { authorizeModule } from '../../middleware/authorize.js';
import * as controller from './chat.controller.js';

export const chatRouter = Router();
chatRouter.use(authenticate, authorizeModule('CHAT'));

chatRouter.get('/contacts', controller.validateListContacts, controller.listContacts);
chatRouter.get('/conversations', controller.listConversations);
chatRouter.post('/conversations', controller.validateOpenConversation, controller.openConversation);
chatRouter.get('/conversations/:conversationId/messages', controller.validateListMessages, controller.listMessages);

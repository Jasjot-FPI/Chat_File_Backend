import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { authorizeModule } from '../../middleware/authorize.js';
import { uploadLimiter } from '../../middleware/rate-limit.js';
import { receiveFile } from '../files/files.upload.js';
import * as controller from './chat.controller.js';

export const chatRouter = Router();
chatRouter.use(authenticate, authorizeModule('CHAT'));

chatRouter.get('/contacts', controller.validateListContacts, controller.listContacts);
chatRouter.get('/conversations', controller.listConversations);
chatRouter.post('/conversations', controller.validateOpenConversation, controller.openConversation);
chatRouter.get('/conversations/:conversationId/messages', controller.validateListMessages, controller.listMessages);
chatRouter.post(
  '/conversations/:conversationId/attachments',
  uploadLimiter,
  controller.validateSendAttachment,
  controller.checkAttachmentConversation,
  receiveFile,
  controller.sendAttachment,
);
chatRouter.get('/conversations/:conversationId/messages/:messageId/attachment', controller.validateGetAttachment, controller.getAttachment);

chatRouter.patch('/conversations/:conversationId', controller.validateChatSettings, controller.updateChatSettings);
chatRouter.get('/conversations/:conversationId/search', controller.validateSearchMessages, controller.searchMessages);
chatRouter.patch('/conversations/:conversationId/messages/:messageId', controller.validateEditMessage, controller.editMessage);
chatRouter.delete('/conversations/:conversationId/messages/:messageId', controller.validateDeleteMessage, controller.deleteMessage);
chatRouter.put('/conversations/:conversationId/messages/:messageId/reaction', controller.validateReact, controller.react);
chatRouter.post('/conversations/:conversationId/messages/:messageId/forward', controller.validateForwardMessage, controller.forwardMessage);

chatRouter.post('/groups', controller.validateCreateGroup, controller.createGroup);
chatRouter.patch('/groups/:conversationId', controller.validateRenameGroup, controller.renameGroup);
chatRouter.post('/groups/:conversationId/members', controller.validateAddGroupMembers, controller.addGroupMembers);
chatRouter.patch('/groups/:conversationId/members/:userId', controller.validateSetGroupAdmin, controller.setGroupAdmin);
chatRouter.delete('/groups/:conversationId/members/:userId', controller.validateRemoveGroupMember, controller.removeGroupMember);

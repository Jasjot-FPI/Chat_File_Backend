import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { authorizeModule } from '../../middleware/authorize.js';
import { uploadLimiter } from '../../middleware/rate-limit.js';
import * as controller from './files.controller.js';
import { receiveFile } from './files.upload.js';

export const filesRouter = Router();
filesRouter.use(authenticate, authorizeModule('FILE_MANAGER'));

filesRouter.get('/items', controller.validateFolderQuery, controller.listItems);
filesRouter.get('/search', controller.validateSearch, controller.search);

filesRouter.get('/folders', controller.listFolders);
filesRouter.post('/folders', controller.validateCreateFolder, controller.createFolder);
filesRouter.patch('/folders/:folderId', controller.validateUpdateFolder, controller.updateFolder);
filesRouter.delete('/folders/:folderId', controller.validateFolderId, controller.deleteFolder);

filesRouter.post(
  '/upload',
  uploadLimiter,
  controller.validateFolderQuery,
  controller.checkUploadFolder,
  receiveFile,
  controller.upload,
);

filesRouter.get('/:fileId/preview', controller.validateFileId, controller.preview);
filesRouter.get('/:fileId/download', controller.validateFileId, controller.download);
filesRouter.patch('/:fileId', controller.validateUpdateFile, controller.updateFile);
filesRouter.delete('/:fileId', controller.validateFileId, controller.deleteFile);

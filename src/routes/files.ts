import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../config/env.js';
import { storagePath } from '../config/storage.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorizeModule } from '../middleware/authorize.js';
import { uploadLimiter } from '../middleware/rate-limit.js';
import {
  createFolder,
  deleteFile,
  deleteFolder,
  listAllFolders,
  listFolder,
  requireFile,
  requireFolder,
  searchItems,
  storeUpload,
  updateFile,
  updateFolder,
} from '../services/files.service.js';
import { previewKindFor, requireSupportedType } from '../utils/file-types.js';
import { HttpError } from '../utils/http-error.js';
import { getAuthenticatedUser } from '../utils/request-auth.js';

const name = z.string().max(500);
const folderId = z.uuid().nullable();
const hasChange = (value: object) => Object.values(value).some((entry) => entry !== undefined);

const folderQuery = z.object({ folderId: z.uuid().optional() }).strict();
const searchQuery = z.object({ q: z.string().trim().min(1).max(100) }).strict();
const createFolderSchema = z.object({ name, parentFolderId: folderId.default(null) }).strict();
const updateFolderSchema = z.object({ name: name.optional(), parentFolderId: folderId.optional() }).strict()
  .refine(hasChange, { message: 'Supply a name or a destination.' });
const updateFileSchema = z.object({ name: name.optional(), folderId: folderId.optional() }).strict()
  .refine(hasChange, { message: 'Supply a name or a destination.' });
const parseId = (value: unknown): string => z.uuid().parse(value);

const upload = multer({
  // Files are stored under a random name with no extension; the original name lives only in the database.
  storage: multer.diskStorage({ destination: storagePath, filename: (_request, _file, done) => done(null, randomUUID()) }),
  defParamCharset: 'utf8',
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 0 },
  fileFilter: (_request, file, done) => {
    try {
      requireSupportedType(file.originalname);
      done(null, true);
    } catch (error) {
      done(error as Error);
    }
  },
});

/** Runs before the body is read, so nothing is written for a folder that does not exist. */
const checkUploadFolder: RequestHandler = async (request, _response, next) => {
  const query = folderQuery.parse(request.query);
  if (query.folderId) await requireFolder(query.folderId);
  next();
};

export const filesRouter = Router();
filesRouter.use(authenticate, authorizeModule('FILE_MANAGER'));

filesRouter.get('/items', async (request, response) => {
  const query = folderQuery.parse(request.query);
  response.json(await listFolder(query.folderId ?? null));
});

filesRouter.get('/search', async (request, response) => {
  response.json(await searchItems(searchQuery.parse(request.query).q));
});

filesRouter.get('/folders', async (_request, response) => {
  response.json({ folders: await listAllFolders() });
});

filesRouter.post('/folders', async (request, response) => {
  const input = createFolderSchema.parse(request.body);
  response.status(201).json({ folder: await createFolder(getAuthenticatedUser(request).id, input) });
});

filesRouter.patch('/folders/:folderId', async (request, response) => {
  const input = updateFolderSchema.parse(request.body);
  response.json({ folder: await updateFolder(parseId(request.params.folderId), input) });
});

filesRouter.delete('/folders/:folderId', async (request, response) => {
  await deleteFolder(parseId(request.params.folderId));
  response.status(204).end();
});

filesRouter.post('/upload', uploadLimiter, checkUploadFolder, upload.single('file'), async (request, response) => {
  if (!request.file) throw new HttpError(400, 'FILE_REQUIRED', 'Choose a file to upload.');
  const query = folderQuery.parse(request.query);
  const file = await storeUpload(getAuthenticatedUser(request).id, query.folderId ?? null, request.file);
  response.status(201).json({ file });
});

filesRouter.get('/:fileId/preview', async (request, response) => {
  const file = await requireFile(parseId(request.params.fileId));
  if (!previewKindFor(file.mimeType)) {
    throw new HttpError(415, 'PREVIEW_UNAVAILABLE', 'This format cannot be previewed. Download it instead.');
  }
  await streamFile(response, file, 'inline');
});

filesRouter.get('/:fileId/download', async (request, response) => {
  await streamFile(response, await requireFile(parseId(request.params.fileId)), 'attachment');
});

filesRouter.patch('/:fileId', async (request, response) => {
  const input = updateFileSchema.parse(request.body);
  response.json({ file: await updateFile(parseId(request.params.fileId), input) });
});

filesRouter.delete('/:fileId', async (request, response) => {
  await deleteFile(parseId(request.params.fileId));
  response.status(204).end();
});

async function streamFile(
  response: Response,
  file: { originalName: string; mimeType: string; storageKey: string },
  disposition: 'inline' | 'attachment',
): Promise<void> {
  const encodedName = encodeURIComponent(file.originalName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
  response.set({
    'Content-Type': file.mimeType,
    'Content-Disposition': `${disposition}; filename*=UTF-8''${encodedName}`,
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  await new Promise<void>((resolve, reject) => {
    response.sendFile(file.storageKey, { root: storagePath, cacheControl: false }, (error?: NodeJS.ErrnoException) => {
      // Once streaming has started, an error means the client went away.
      if (!error || response.headersSent) resolve();
      else {
        // Otherwise the JSON error would be labelled with the type of the missing file.
        response.removeHeader('Content-Type');
        response.removeHeader('Content-Disposition');
        reject(new HttpError(404, 'FILE_CONTENT_MISSING', 'The stored file is no longer available.'));
      }
    });
  });
}

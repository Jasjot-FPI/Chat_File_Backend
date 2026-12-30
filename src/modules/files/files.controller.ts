import type { RequestHandler } from 'express';
import { getValidated, validate } from '../../middleware/validate.js';
import { HttpError } from '../../utils/http-error.js';
import { getAuthenticatedUser } from '../../utils/request-auth.js';
import { sendStoredFile } from './file-storage.js';
import { previewKindFor } from './file-types.js';
import * as filesService from './files.service.js';
import {
  createFolderRequest,
  fileIdRequest,
  folderIdRequest,
  folderQueryRequest,
  searchRequest,
  updateFileRequest,
  updateFolderRequest,
} from './files.validation.js';

export const validateFolderQuery = validate(folderQueryRequest);
export const validateSearch = validate(searchRequest);
export const validateCreateFolder = validate(createFolderRequest);
export const validateUpdateFolder = validate(updateFolderRequest);
export const validateFolderId = validate(folderIdRequest);
export const validateUpdateFile = validate(updateFileRequest);
export const validateFileId = validate(fileIdRequest);

export const listItems: RequestHandler = async (request, response) => {
  const { folderId } = getValidated<typeof folderQueryRequest>(request).query;
  response.success(await filesService.listFolder(folderId ?? null));
};

export const search: RequestHandler = async (request, response) => {
  const { q } = getValidated<typeof searchRequest>(request).query;
  response.success(await filesService.searchItems(q));
};

export const listFolders: RequestHandler = async (_request, response) => {
  response.success({ folders: await filesService.listAllFolders() });
};

export const createFolder: RequestHandler = async (request, response) => {
  const { body } = getValidated<typeof createFolderRequest>(request);
  response.success({ folder: await filesService.createFolder(getAuthenticatedUser(request).id, body) }, 201);
};

export const updateFolder: RequestHandler = async (request, response) => {
  const { params, body } = getValidated<typeof updateFolderRequest>(request);
  response.success({ folder: await filesService.updateFolder(params.folderId, body) });
};

export const deleteFolder: RequestHandler = async (request, response) => {
  await filesService.deleteFolder(getValidated<typeof folderIdRequest>(request).params.folderId);
  response.status(204).end();
};

/** Runs before the body is read, so nothing is written for a folder that does not exist. */
export const checkUploadFolder: RequestHandler = async (request, _response, next) => {
  const { folderId } = getValidated<typeof folderQueryRequest>(request).query;
  if (folderId) await filesService.requireFolder(folderId);
  next();
};

export const upload: RequestHandler = async (request, response) => {
  if (!request.file) throw new HttpError(400, 'FILE_REQUIRED', 'Choose a file to upload.');
  const { folderId } = getValidated<typeof folderQueryRequest>(request).query;
  const file = await filesService.storeUpload(getAuthenticatedUser(request).id, folderId ?? null, request.file);
  response.success({ file }, 201);
};

export const preview: RequestHandler = async (request, response) => {
  const file = await filesService.requireFile(getValidated<typeof fileIdRequest>(request).params.fileId);
  if (!previewKindFor(file.mimeType)) {
    throw new HttpError(415, 'PREVIEW_UNAVAILABLE', 'This format cannot be previewed. Download it instead.');
  }
  await sendStoredFile(response, { ...file, name: file.originalName }, 'inline');
};

export const download: RequestHandler = async (request, response) => {
  const file = await filesService.requireFile(getValidated<typeof fileIdRequest>(request).params.fileId);
  await sendStoredFile(response, { ...file, name: file.originalName }, 'attachment');
};

export const updateFile: RequestHandler = async (request, response) => {
  const { params, body } = getValidated<typeof updateFileRequest>(request);
  response.success({ file: await filesService.updateFile(params.fileId, body) });
};

export const deleteFile: RequestHandler = async (request, response) => {
  await filesService.deleteFile(getValidated<typeof fileIdRequest>(request).params.fileId);
  response.status(204).end();
};

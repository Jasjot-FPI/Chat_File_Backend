import { open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import { storagePath } from '../../config/storage.js';
import { getWorkspaceId } from '../workspace/workspace.service.js';
import { HttpError } from '../../utils/http-error.js';
import {
  fileExtension,
  normalizeItemName,
  previewKindFor,
  requireSupportedType,
  signatureLength,
} from './file-types.js';
import * as filesModel from './files.model.js';
import type { Database, FileRecord } from './files.model.js';

/*
 * Access model: everyone with File Manager access, and the Super Admin, shares one workspace, so the route-level module
 * check is the permission and every query below is limited to that workspace. Owner and
 * FilePermission are stored per item; per-item sharing would be enforced in requireFile/requireFolder.
 */
function toFileView({ originalName, sizeBytes, ...file }: FileRecord) {
  return { ...file, name: originalName, sizeBytes: Number(sizeBytes), preview: previewKindFor(file.mimeType) };
}

export async function requireFolder(folderId: string, db?: Database) {
  const folder = await filesModel.findFolder(await getWorkspaceId(), folderId, db);
  if (!folder) throw new HttpError(404, 'FOLDER_NOT_FOUND', 'Folder was not found.');
  return folder;
}

export async function requireFile(fileId: string) {
  const file = await filesModel.findFile(await getWorkspaceId(), fileId);
  if (!file) throw new HttpError(404, 'FILE_NOT_FOUND', 'File was not found.');
  return file;
}

/** An item can be deleted by someone else between our check and the write; report that as a 404. */
function toNotFound(error: unknown): unknown {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2003') return new HttpError(404, 'FOLDER_NOT_FOUND', 'Folder was not found.');
    if (error.code === 'P2025') return new HttpError(404, 'FILE_NOT_FOUND', 'File was not found.');
  }
  return error;
}

export async function listFolder(folderId: string | null) {
  const organizationId = await getWorkspaceId();
  if (folderId) await requireFolder(folderId);
  const [breadcrumbs, folders, files] = await Promise.all([
    folderId ? filesModel.getFolderPath(folderId) : [],
    filesModel.findSubfolders(organizationId, folderId),
    filesModel.findFilesIn(organizationId, folderId),
  ]);
  return { breadcrumbs, folders, files: files.map(toFileView) };
}

export async function searchItems(query: string) {
  const organizationId = await getWorkspaceId();
  const [folders, files] = await Promise.all([
    filesModel.searchFolders(organizationId, query),
    filesModel.searchFiles(organizationId, query),
  ]);
  return { folders, files: files.map(toFileView) };
}

/** Flat list used by the "Move to" picker. */
export async function listAllFolders() {
  return filesModel.findAllFolders(await getWorkspaceId());
}

export async function createFolder(ownerId: string, input: { name: string; parentFolderId: string | null }) {
  if (input.parentFolderId) await requireFolder(input.parentFolderId);
  return filesModel.insertFolder({
    name: normalizeItemName(input.name),
    parentFolderId: input.parentFolderId,
    ownerId,
    organizationId: await getWorkspaceId(),
  }).catch((error: unknown) => { throw toNotFound(error); });
}

export async function updateFolder(folderId: string, input: { name?: string; parentFolderId?: string | null }) {
  const name = input.name === undefined ? undefined : normalizeItemName(input.name);
  return filesModel.withFolderLock(async (transaction) => {
    await requireFolder(folderId, transaction);
    if (input.parentFolderId) {
      await requireFolder(input.parentFolderId, transaction);
      const path = await filesModel.getFolderPath(input.parentFolderId, transaction);
      if (path.some((ancestor) => ancestor.id === folderId)) {
        throw new HttpError(409, 'INVALID_MOVE', 'A folder cannot be moved into itself or one of its subfolders.');
      }
    }
    return filesModel.changeFolder(transaction, folderId, { name, parentFolderId: input.parentFolderId });
  });
}

export async function deleteFolder(folderId: string): Promise<void> {
  const storageKeys = await filesModel.withFolderLock(async (transaction) => {
    await requireFolder(folderId, transaction);
    return filesModel.removeFolderTree(transaction, folderId);
  });
  await Promise.all(storageKeys.map(removeStoredFile));
}

export async function storeUpload(
  ownerId: string,
  folderId: string | null,
  upload: { originalname: string; filename: string; size: number },
) {
  try {
    const originalName = normalizeItemName(upload.originalname);
    const type = requireSupportedType(originalName);
    if (!type.matches(await readHead(upload.filename))) {
      throw new HttpError(415, 'FILE_CONTENT_MISMATCH', 'The file content does not match its extension.');
    }
    const file = await filesModel.insertFile({
      originalName,
      storedName: upload.filename,
      storageKey: upload.filename,
      mimeType: type.mimeType,
      sizeBytes: upload.size,
      ownerId,
      folderId,
      organizationId: await getWorkspaceId(),
    });
    return toFileView(file);
  } catch (error) {
    await removeStoredFile(upload.filename);
    throw toNotFound(error);
  }
}

export async function updateFile(fileId: string, input: { name?: string; folderId?: string | null }) {
  const current = await requireFile(fileId);
  if (input.folderId) await requireFolder(input.folderId);
  let originalName: string | undefined;
  if (input.name !== undefined) {
    // Keep the extension so the name always agrees with the verified content type.
    const extension = fileExtension(current.originalName);
    const requested = normalizeItemName(input.name);
    originalName = normalizeItemName(fileExtension(requested) === extension ? requested : `${requested}${extension}`);
  }
  const file = await filesModel.changeFile(fileId, { originalName, folderId: input.folderId })
    .catch((error: unknown) => { throw toNotFound(error); });
  return toFileView(file);
}

export async function deleteFile(fileId: string): Promise<void> {
  const file = await requireFile(fileId);
  await filesModel.removeFile(fileId).catch((error: unknown) => { throw toNotFound(error); });
  await removeStoredFile(file.storageKey);
}

async function readHead(storageKey: string): Promise<Buffer> {
  const handle = await open(join(storagePath, storageKey), 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(signatureLength), 0, signatureLength, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** The database row is already gone, so a leftover file is unreachable; log it for cleanup. */
async function removeStoredFile(storageKey: string): Promise<void> {
  try {
    await unlink(join(storagePath, storageKey));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Stored file could not be removed', { storageKey });
  }
}

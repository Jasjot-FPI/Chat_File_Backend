import { open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { storagePath } from '../config/storage.js';
import {
  fileExtension,
  normalizeItemName,
  previewKindFor,
  requireSupportedType,
  signatureLength,
} from '../utils/file-types.js';
import { HttpError } from '../utils/http-error.js';
import { getWorkspaceId } from './workspace.service.js';

/*
 * Access model: everyone with File Manager access, and the Super Admin, shares one workspace, so the route-level module
 * check is the permission and every query below is limited to that workspace. Owner and
 * FilePermission are stored per item; per-item sharing would be enforced in requireFile/requireFolder.
 */
const ownerSelect = { select: { id: true, displayName: true } } as const;
const folderSelect = {
  id: true, name: true, parentFolderId: true, createdAt: true, updatedAt: true, owner: ownerSelect,
} satisfies Prisma.FolderSelect;
const fileSelect = {
  id: true, originalName: true, mimeType: true, sizeBytes: true, folderId: true, createdAt: true, updatedAt: true,
  owner: ownerSelect, folder: { select: { id: true, name: true } },
} satisfies Prisma.FileSelect;

function toFileView({ originalName, sizeBytes, ...file }: Prisma.FileGetPayload<{ select: typeof fileSelect }>) {
  return { ...file, name: originalName, sizeBytes: Number(sizeBytes), preview: previewKindFor(file.mimeType) };
}

export async function requireFolder(folderId: string, db: Prisma.TransactionClient = prisma) {
  const folder = await db.folder.findFirst({
    where: { id: folderId, organizationId: await getWorkspaceId() },
    select: folderSelect,
  });
  if (!folder) throw new HttpError(404, 'FOLDER_NOT_FOUND', 'Folder was not found.');
  return folder;
}

export async function requireFile(fileId: string) {
  const file = await prisma.file.findFirst({
    where: { id: fileId, organizationId: await getWorkspaceId() },
    select: { ...fileSelect, storageKey: true },
  });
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

/** Folders from the root down to and including the given folder. */
async function getFolderPath(folderId: string, db: Prisma.TransactionClient = prisma) {
  return db.$queryRaw<{ id: string; name: string }[]>`
    WITH RECURSIVE path AS (
      SELECT id, name, "parentFolderId", 0 AS depth FROM "Folder" WHERE id = ${folderId}::uuid
      UNION ALL
      SELECT f.id, f.name, f."parentFolderId", path.depth + 1
      FROM "Folder" f JOIN path ON f.id = path."parentFolderId"
    )
    SELECT id, name FROM path ORDER BY depth DESC`;
}

export async function listFolder(folderId: string | null) {
  const organizationId = await getWorkspaceId();
  if (folderId) await requireFolder(folderId);
  const [breadcrumbs, folders, files] = await Promise.all([
    folderId ? getFolderPath(folderId) : [],
    prisma.folder.findMany({ where: { organizationId, parentFolderId: folderId }, orderBy: { name: 'asc' }, select: folderSelect }),
    prisma.file.findMany({ where: { organizationId, folderId }, orderBy: { originalName: 'asc' }, select: fileSelect }),
  ]);
  return { breadcrumbs, folders, files: files.map(toFileView) };
}

export async function searchItems(query: string) {
  const organizationId = await getWorkspaceId();
  const contains = { contains: query, mode: 'insensitive' } as const;
  const [folders, files] = await Promise.all([
    prisma.folder.findMany({ where: { organizationId, name: contains }, orderBy: { name: 'asc' }, take: 100, select: folderSelect }),
    prisma.file.findMany({ where: { organizationId, originalName: contains }, orderBy: { originalName: 'asc' }, take: 100, select: fileSelect }),
  ]);
  return { folders, files: files.map(toFileView) };
}

/** Flat list used by the "Move to" picker. */
export async function listAllFolders() {
  return prisma.folder.findMany({
    where: { organizationId: await getWorkspaceId() },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, parentFolderId: true },
  });
}

export async function createFolder(ownerId: string, input: { name: string; parentFolderId: string | null }) {
  if (input.parentFolderId) await requireFolder(input.parentFolderId);
  return prisma.folder.create({
    data: {
      name: normalizeItemName(input.name),
      parentFolderId: input.parentFolderId,
      ownerId,
      organizationId: await getWorkspaceId(),
    },
    select: folderSelect,
  }).catch((error: unknown) => { throw toNotFound(error); });
}

export async function updateFolder(folderId: string, input: { name?: string; parentFolderId?: string | null }) {
  const name = input.name === undefined ? undefined : normalizeItemName(input.name);
  return prisma.$transaction(async (transaction) => {
    // Serialize structure changes: two simultaneous moves could otherwise form a cycle.
    await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('folder-structure'))`;
    await requireFolder(folderId, transaction);
    if (input.parentFolderId) {
      await requireFolder(input.parentFolderId, transaction);
      const path = await getFolderPath(input.parentFolderId, transaction);
      if (path.some((ancestor) => ancestor.id === folderId)) {
        throw new HttpError(409, 'INVALID_MOVE', 'A folder cannot be moved into itself or one of its subfolders.');
      }
    }
    return transaction.folder.update({
      where: { id: folderId },
      data: { name, parentFolderId: input.parentFolderId },
      select: folderSelect,
    });
  });
}

export async function deleteFolder(folderId: string): Promise<void> {
  const storageKeys = await prisma.$transaction(async (transaction) => {
    await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('folder-structure'))`;
    await requireFolder(folderId, transaction);
    const tree = await transaction.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE tree AS (
        SELECT id FROM "Folder" WHERE id = ${folderId}::uuid
        UNION ALL
        SELECT f.id FROM "Folder" f JOIN tree ON f."parentFolderId" = tree.id
      )
      SELECT id FROM tree`;
    const inTree = { folderId: { in: tree.map((folder) => folder.id) } };
    const files = await transaction.file.findMany({ where: inTree, select: { id: true, storageKey: true } });
    await transaction.file.deleteMany({ where: { id: { in: files.map((file) => file.id) } } });
    await transaction.folder.delete({ where: { id: folderId } });
    return files.map((file) => file.storageKey);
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
    const file = await prisma.file.create({
      data: {
        originalName,
        storedName: upload.filename,
        storageKey: upload.filename,
        mimeType: type.mimeType,
        sizeBytes: upload.size,
        ownerId,
        folderId,
        organizationId: await getWorkspaceId(),
      },
      select: fileSelect,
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
  const file = await prisma.file.update({
    where: { id: fileId },
    data: { originalName, folderId: input.folderId },
    select: fileSelect,
  }).catch((error: unknown) => { throw toNotFound(error); });
  return toFileView(file);
}

export async function deleteFile(fileId: string): Promise<void> {
  const file = await requireFile(fileId);
  await prisma.file.delete({ where: { id: fileId } }).catch((error: unknown) => { throw toNotFound(error); });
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

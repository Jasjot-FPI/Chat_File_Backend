import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';

export type Database = Prisma.TransactionClient;

const ownerSelect = { select: { id: true, displayName: true } } as const;
const folderSelect = {
  id: true, name: true, parentFolderId: true, createdAt: true, updatedAt: true, owner: ownerSelect,
} satisfies Prisma.FolderSelect;
const fileSelect = {
  id: true, originalName: true, mimeType: true, sizeBytes: true, folderId: true, createdAt: true, updatedAt: true,
  owner: ownerSelect, folder: { select: { id: true, name: true } },
} satisfies Prisma.FileSelect;

export type FileRecord = Prisma.FileGetPayload<{ select: typeof fileSelect }>;

const containing = (query: string) => ({ contains: query, mode: 'insensitive' }) as const;

// Folders

export function findFolder(organizationId: string, folderId: string, db: Database = prisma) {
  return db.folder.findFirst({ where: { id: folderId, organizationId }, select: folderSelect });
}

export function findSubfolders(organizationId: string, parentFolderId: string | null) {
  return prisma.folder.findMany({ where: { organizationId, parentFolderId }, orderBy: { name: 'asc' }, select: folderSelect });
}

export function searchFolders(organizationId: string, query: string) {
  return prisma.folder.findMany({
    where: { organizationId, name: containing(query) }, orderBy: { name: 'asc' }, take: 100, select: folderSelect,
  });
}

export function findAllFolders(organizationId: string) {
  return prisma.folder.findMany({
    where: { organizationId },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, parentFolderId: true },
  });
}

/** Folders from the root down to and including the given folder. */
export function getFolderPath(folderId: string, db: Database = prisma) {
  return db.$queryRaw<{ id: string; name: string }[]>`
    WITH RECURSIVE path AS (
      SELECT id, name, "parentFolderId", 0 AS depth FROM "Folder" WHERE id = ${folderId}::uuid
      UNION ALL
      SELECT f.id, f.name, f."parentFolderId", path.depth + 1
      FROM "Folder" f JOIN path ON f.id = path."parentFolderId"
    )
    SELECT id, name FROM path ORDER BY depth DESC`;
}

/** Serializes structure changes: two simultaneous moves could otherwise form a cycle. */
export function withFolderLock<T>(work: (transaction: Database) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (transaction) => {
    await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('folder-structure'))`;
    return work(transaction);
  });
}

export function insertFolder(data: Prisma.FolderUncheckedCreateInput) {
  return prisma.folder.create({ data, select: folderSelect });
}

export function changeFolder(db: Database, folderId: string, data: { name?: string; parentFolderId?: string | null }) {
  return db.folder.update({ where: { id: folderId }, data, select: folderSelect });
}

/** Deletes a folder with everything in it and returns the storage keys of the deleted files. */
export async function removeFolderTree(db: Database, folderId: string): Promise<string[]> {
  const tree = await db.$queryRaw<{ id: string }[]>`
    WITH RECURSIVE tree AS (
      SELECT id FROM "Folder" WHERE id = ${folderId}::uuid
      UNION ALL
      SELECT f.id FROM "Folder" f JOIN tree ON f."parentFolderId" = tree.id
    )
    SELECT id FROM tree`;
  const inTree = { folderId: { in: tree.map((folder) => folder.id) } };
  const files = await db.file.findMany({ where: inTree, select: { id: true, storageKey: true } });
  await db.file.deleteMany({ where: { id: { in: files.map((file) => file.id) } } });
  await db.folder.delete({ where: { id: folderId } });
  return files.map((file) => file.storageKey);
}

// Files

export function findFile(organizationId: string, fileId: string) {
  return prisma.file.findFirst({ where: { id: fileId, organizationId }, select: { ...fileSelect, storageKey: true } });
}

export function findFilesIn(organizationId: string, folderId: string | null) {
  return prisma.file.findMany({ where: { organizationId, folderId }, orderBy: { originalName: 'asc' }, select: fileSelect });
}

export function searchFiles(organizationId: string, query: string) {
  return prisma.file.findMany({
    where: { organizationId, originalName: containing(query) }, orderBy: { originalName: 'asc' }, take: 100, select: fileSelect,
  });
}

export function insertFile(data: Prisma.FileUncheckedCreateInput) {
  return prisma.file.create({ data, select: fileSelect });
}

export function changeFile(fileId: string, data: { originalName?: string; folderId?: string | null }) {
  return prisma.file.update({ where: { id: fileId }, data, select: fileSelect });
}

export function removeFile(fileId: string) {
  return prisma.file.delete({ where: { id: fileId } });
}

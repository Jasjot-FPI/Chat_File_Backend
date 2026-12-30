import { randomUUID } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { storagePath } from '../../../config/storage.js';
import {
  createFolder, deleteFile, deleteFolder, listAllFolders, listFolder, requireFile, requireFolder, searchItems, storeUpload,
  updateFile, updateFolder,
} from '../files.service.js';
import { prisma, resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids, prismaError } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
jest.mock('../../workspace/workspace.service.js', () => ({ getWorkspaceId: async () => '33333333-3333-4333-8333-333333333333' }));
beforeEach(resetDatabase);
afterEach(() => { jest.restoreAllMocks(); });

const folder = { id: ids.folder, name: 'Reports', parentFolderId: null };
const file = { id: ids.file, originalName: 'Plan.pdf', mimeType: 'application/pdf', sizeBytes: 12n, folderId: null, storageKey: 'key' };
const inWorkspace = { organizationId: ids.organization };

async function storeOnDisk(content: string | Buffer): Promise<string> {
  const key = randomUUID();
  await writeFile(join(storagePath, key), content);
  return key;
}
const exists = (key: string) => access(join(storagePath, key)).then(() => true, () => false);

describe('requireFolder and requireFile', () => {
  test('look only inside the workspace', async () => {
    prisma.folder.findFirst.mockResolvedValue(folder);
    prisma.file.findFirst.mockResolvedValue(file);
    await expect(requireFolder(ids.folder)).resolves.toBe(folder);
    await expect(requireFile(ids.file)).resolves.toBe(file);
    expect(prisma.folder.findFirst.mock.calls[0]![0].where).toEqual({ id: ids.folder, ...inWorkspace });
    expect(prisma.file.findFirst.mock.calls[0]![0].where).toEqual({ id: ids.file, ...inWorkspace });
  });

  test('are a 404 when nothing is found', async () => {
    prisma.folder.findFirst.mockResolvedValue(null);
    prisma.file.findFirst.mockResolvedValue(null);
    await expect(requireFolder(ids.folder)).rejects.toMatchObject({ status: 404, code: 'FOLDER_NOT_FOUND' });
    await expect(requireFile(ids.file)).rejects.toMatchObject({ status: 404, code: 'FILE_NOT_FOUND' });
  });
});

describe('listing', () => {
  beforeEach(() => {
    prisma.folder.findMany.mockResolvedValue([folder]);
    prisma.file.findMany.mockResolvedValue([file]);
  });
  const fileView = expect.objectContaining({ name: 'Plan.pdf', sizeBytes: 12, preview: 'pdf' });

  test('the root has no breadcrumbs', async () => {
    await expect(listFolder(null)).resolves.toEqual({ breadcrumbs: [], folders: [folder], files: [fileView] });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  test('a folder has breadcrumbs', async () => {
    const path = [{ id: ids.folder, name: 'Reports' }];
    prisma.folder.findFirst.mockResolvedValue(folder);
    prisma.$queryRaw.mockResolvedValue(path);
    await expect(listFolder(ids.folder)).resolves.toMatchObject({ breadcrumbs: path });
    expect(prisma.file.findMany.mock.calls[0]![0].where).toEqual({ ...inWorkspace, folderId: ids.folder });
  });

  test('search covers folder and file names', async () => {
    await expect(searchItems('pl')).resolves.toEqual({ folders: [folder], files: [fileView] });
    const contains = { contains: 'pl', mode: 'insensitive' };
    expect(prisma.folder.findMany.mock.calls[0]![0].where).toEqual({ ...inWorkspace, name: contains });
    expect(prisma.file.findMany.mock.calls[0]![0].where).toEqual({ ...inWorkspace, originalName: contains });
  });

  test('listAllFolders returns every folder in the workspace', async () => {
    await expect(listAllFolders()).resolves.toEqual([folder]);
    expect(prisma.folder.findMany.mock.calls[0]![0].where).toEqual(inWorkspace);
  });
});

describe('createFolder', () => {
  test('stores a cleaned name', async () => {
    prisma.folder.create.mockResolvedValue(folder);
    await createFolder(ids.user, { name: ' Reports ', parentFolderId: null });
    expect(prisma.folder.create.mock.calls[0]![0].data).toEqual({ name: 'Reports', parentFolderId: null, ownerId: ids.user, ...inWorkspace });
  });

  test('refuses a missing parent and an invalid name', async () => {
    prisma.folder.findFirst.mockResolvedValue(null);
    await expect(createFolder(ids.user, { name: 'A', parentFolderId: ids.folder })).rejects.toMatchObject({ code: 'FOLDER_NOT_FOUND' });
    await expect(createFolder(ids.user, { name: 'a/b', parentFolderId: null })).rejects.toMatchObject({ code: 'INVALID_NAME' });
    expect(prisma.folder.create).not.toHaveBeenCalled();
  });
});

test('conflict: creating a folder inside one that was just deleted is a 404', async () => {
  prisma.folder.findFirst.mockResolvedValue(folder);
  prisma.folder.create.mockRejectedValue(prismaError('P2003'));
  await expect(createFolder(ids.user, { name: 'A', parentFolderId: ids.folder })).rejects.toMatchObject({ status: 404, code: 'FOLDER_NOT_FOUND' });
});

describe('updateFolder', () => {
  beforeEach(() => {
    prisma.folder.findFirst.mockResolvedValue(folder);
    prisma.folder.update.mockResolvedValue(folder);
  });

  test('renames without checking the destination', async () => {
    await updateFolder(ids.folder, { name: ' New ' });
    expect(prisma.folder.update.mock.calls[0]![0].data).toEqual({ name: 'New', parentFolderId: undefined });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  test('takes the lock before it moves a folder', async () => {
    prisma.$queryRaw.mockResolvedValue([{ id: ids.otherFolder, name: 'Other' }]);
    await updateFolder(ids.folder, { parentFolderId: ids.otherFolder });
    expect(prisma.folder.update.mock.calls[0]![0].data).toEqual({ name: undefined, parentFolderId: ids.otherFolder });
    expect(prisma.$executeRaw.mock.calls[0]![0].join('')).toContain('pg_advisory_xact_lock');
    expect(prisma.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(prisma.$queryRaw.mock.invocationCallOrder[0]!);
  });

  test('moves a folder to the root', async () => {
    await updateFolder(ids.folder, { parentFolderId: null });
    expect(prisma.folder.update.mock.calls[0]![0].data.parentFolderId).toBeNull();
  });

  test.each([
    ['itself', ids.folder, [{ id: ids.folder }]],
    ['its own subfolder', ids.otherFolder, [{ id: ids.folder }, { id: ids.otherFolder }]],
  ])('conflict: moving a folder into %s is a 409', async (_label, parentFolderId, path) => {
    prisma.$queryRaw.mockResolvedValue(path);
    await expect(updateFolder(ids.folder, { parentFolderId })).rejects.toMatchObject({ status: 409, code: 'INVALID_MOVE' });
    expect(prisma.folder.update).not.toHaveBeenCalled();
  });
});

describe('deleteFolder', () => {
  test('deletes every file in the tree, then the stored content', async () => {
    const keys = [await storeOnDisk('a'), await storeOnDisk('b')];
    prisma.folder.findFirst.mockResolvedValue(folder);
    prisma.$queryRaw.mockResolvedValue([{ id: ids.folder }, { id: ids.otherFolder }]);
    prisma.file.findMany.mockResolvedValue(keys.map((storageKey, index) => ({ id: `file-${index}`, storageKey })));
    await deleteFolder(ids.folder);
    expect(prisma.file.findMany.mock.calls[0]![0].where).toEqual({ folderId: { in: [ids.folder, ids.otherFolder] } });
    expect(prisma.file.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['file-0', 'file-1'] } } });
    expect(prisma.folder.delete).toHaveBeenCalledWith({ where: { id: ids.folder } });
    expect(await Promise.all(keys.map(exists))).toEqual([false, false]);
  });

  test('keeps the stored content when the database refuses', async () => {
    const storageKey = await storeOnDisk('a');
    prisma.folder.findFirst.mockResolvedValue(folder);
    prisma.$queryRaw.mockResolvedValue([{ id: ids.folder }]);
    prisma.file.findMany.mockResolvedValue([{ id: ids.file, storageKey }]);
    prisma.folder.delete.mockRejectedValue(prismaError('P2025'));
    await expect(deleteFolder(ids.folder)).rejects.toMatchObject({ code: 'P2025' });
    expect(await exists(storageKey)).toBe(true);
  });
});

describe('storeUpload', () => {
  const upload = (originalname: string, filename: string) => ({ originalname, filename, size: 8 });

  test('stores the verified type and keeps the content', async () => {
    const key = await storeOnDisk('%PDF-1.7');
    prisma.file.create.mockResolvedValue(file);
    await expect(storeUpload(ids.user, ids.folder, upload('Plan.pdf', key))).resolves.toMatchObject({ name: 'Plan.pdf' });
    expect(prisma.file.create.mock.calls[0]![0].data).toEqual({
      originalName: 'Plan.pdf', storedName: key, storageKey: key, mimeType: 'application/pdf', sizeBytes: 8,
      ownerId: ids.user, folderId: ids.folder, ...inWorkspace,
    });
    expect(await exists(key)).toBe(true);
  });

  test.each([
    ['content that does not match', 'Plan.pdf'],
    ['an unknown type', 'film.mp4'],
  ])('stores %s as a plain download', async (_label, name) => {
    const key = await storeOnDisk('MZ');
    prisma.file.create.mockResolvedValue(file);
    await storeUpload(ids.user, null, upload(name, key));
    expect(prisma.file.create.mock.calls[0]![0].data).toMatchObject({ originalName: name, mimeType: 'application/octet-stream' });
    expect(await exists(key)).toBe(true);
  });

  test('refuses an invalid name and removes the content', async () => {
    const key = await storeOnDisk('MZ');
    await expect(storeUpload(ids.user, null, upload('../a.pdf', key))).rejects.toMatchObject({ status: 400, code: 'INVALID_NAME' });
    expect(prisma.file.create).not.toHaveBeenCalled();
    expect(await exists(key)).toBe(false);
  });

  test('conflict: a folder deleted during the upload is a 404 and leaves no content', async () => {
    const key = await storeOnDisk('text');
    prisma.file.create.mockRejectedValue(prismaError('P2003'));
    await expect(storeUpload(ids.user, ids.folder, upload('a.txt', key))).rejects.toMatchObject({ status: 404, code: 'FOLDER_NOT_FOUND' });
    expect(await exists(key)).toBe(false);
  });

  test('conflict: a duplicate storage key is passed on for the 409 mapping', async () => {
    const key = await storeOnDisk('text');
    prisma.file.create.mockRejectedValue(prismaError('P2002'));
    await expect(storeUpload(ids.user, null, upload('a.txt', key))).rejects.toMatchObject({ code: 'P2002' });
  });
});

describe('updateFile', () => {
  beforeEach(() => {
    prisma.file.findFirst.mockResolvedValue(file);
    prisma.file.update.mockResolvedValue(file);
  });

  test.each([['Budget', 'Budget.pdf'], ['Budget.PDF', 'Budget.PDF'], ['Budget.exe', 'Budget.exe.pdf']])('renaming to %s stores %s', async (name, stored) => {
    await updateFile(ids.file, { name });
    expect(prisma.file.update.mock.calls[0]![0].data).toEqual({ originalName: stored, folderId: undefined });
  });

  test('moves to an existing folder or the root', async () => {
    prisma.folder.findFirst.mockResolvedValue(folder);
    await updateFile(ids.file, { folderId: ids.folder });
    await updateFile(ids.file, { folderId: null });
    expect(prisma.file.update.mock.calls.map(([query]) => query.data.folderId)).toEqual([ids.folder, null]);
  });

  test('refuses a missing folder and a name that is too long once the extension is added', async () => {
    prisma.folder.findFirst.mockResolvedValue(null);
    await expect(updateFile(ids.file, { folderId: ids.folder })).rejects.toMatchObject({ code: 'FOLDER_NOT_FOUND' });
    await expect(updateFile(ids.file, { name: 'x'.repeat(198) })).rejects.toMatchObject({ code: 'INVALID_NAME' });
    expect(prisma.file.update).not.toHaveBeenCalled();
  });
});

describe('conflict: updating a file', () => {
  test.each([
    ['that was just deleted', 'P2025', 'FILE_NOT_FOUND'],
    ['into a folder that was just deleted', 'P2003', 'FOLDER_NOT_FOUND'],
  ])('%s is a 404', async (_label, databaseCode, code) => {
    prisma.file.findFirst.mockResolvedValue(file);
    prisma.folder.findFirst.mockResolvedValue(folder);
    prisma.file.update.mockRejectedValue(prismaError(databaseCode));
    await expect(updateFile(ids.file, { folderId: ids.folder })).rejects.toMatchObject({ status: 404, code });
  });
});

describe('deleteFile', () => {
  test('conflict: when someone else deletes the file first it is a 404', async () => {
    prisma.file.findFirst.mockResolvedValue(file);
    prisma.file.delete.mockRejectedValue(prismaError('P2025'));
    await expect(deleteFile(ids.file)).rejects.toMatchObject({ status: 404, code: 'FILE_NOT_FOUND' });
  });

  test('other database errors are passed on', async () => {
    const error = new Error('connection lost');
    prisma.file.findFirst.mockResolvedValue(file);
    prisma.file.delete.mockRejectedValue(error);
    await expect(deleteFile(ids.file)).rejects.toBe(error);
  });

  test('removes the row and the content', async () => {
    const storageKey = await storeOnDisk('a');
    prisma.file.findFirst.mockResolvedValue({ ...file, storageKey });
    await deleteFile(ids.file);
    expect(prisma.file.delete).toHaveBeenCalledWith({ where: { id: ids.file } });
    expect(await exists(storageKey)).toBe(false);
  });

  test('ignores content that is already gone and logs content that cannot be removed', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    prisma.file.findFirst.mockResolvedValue({ ...file, storageKey: randomUUID() });
    await deleteFile(ids.file);
    expect(log).not.toHaveBeenCalled();

    const storageKey = randomUUID();
    await mkdir(join(storagePath, storageKey)); // unlink() cannot remove a directory
    prisma.file.findFirst.mockResolvedValue({ ...file, storageKey });
    await deleteFile(ids.file);
    expect(log).toHaveBeenCalledWith('Stored file could not be removed', { storageKey });
  });
});

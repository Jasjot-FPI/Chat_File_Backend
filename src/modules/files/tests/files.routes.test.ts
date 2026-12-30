import { randomUUID } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from '@jest/globals';
import { Role } from '@prisma/client';
import request from 'supertest';
import { app } from '../../../app.js';
import { storagePath } from '../../../config/storage.js';
import * as filesService from '../files.service.js';
import { HttpError } from '../../../utils/http-error.js';
import { resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids, prismaError, signIn } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
jest.mock('../files.service.js');
const service = jest.mocked(filesService);
beforeEach(() => {
  jest.resetAllMocks();
  resetDatabase();
});

const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string) =>
  request(app)[method](`/api/files${path}`).set('Authorization', signIn());
const folderPath = `/folders/${ids.folder}`;
const filePath = `/${ids.file}`;

test('requires sign-in and the file module, which a Super Admin always has', async () => {
  service.listAllFolders.mockResolvedValue([]);
  const folders = () => request(app).get('/api/files/folders');
  expect((await folders()).status).toBe(401);
  expect((await folders().set('Authorization', signIn({ fileManagerEnabled: false }))).status).toBe(403);
  expect((await folders().set('Authorization', signIn({ fileManagerEnabled: false, role: Role.SUPER_ADMIN }))).status).toBe(200);
});

test('GET /items lists the root or one folder', async () => {
  service.listFolder.mockResolvedValue({ breadcrumbs: [], folders: [], files: [] });
  expect((await call('get', '/items')).status).toBe(200);
  await call('get', `/items?folderId=${ids.folder}`);
  expect(service.listFolder.mock.calls).toEqual([[null], [ids.folder]]);
  expect((await call('get', '/items?folderId=nope')).status).toBe(400);
});

test('GET /search needs a query', async () => {
  service.searchItems.mockResolvedValue({ folders: [], files: [] });
  expect((await call('get', '/search?q=plan')).status).toBe(200);
  expect(service.searchItems).toHaveBeenCalledWith('plan');
  expect((await call('get', '/search?q=%20')).status).toBe(400);
});

describe('folders', () => {
  test('POST creates a folder in the root by default', async () => {
    service.createFolder.mockResolvedValue({ id: ids.folder } as never);
    const response = await call('post', '/folders').send({ name: 'Reports' });
    expect(response.status).toBe(201);
    expect(service.createFolder).toHaveBeenCalledWith(ids.user, { name: 'Reports', parentFolderId: null });
  });

  test('PATCH needs a change', async () => {
    service.updateFolder.mockResolvedValue({ id: ids.folder } as never);
    expect((await call('patch', folderPath).send({ name: 'New' })).status).toBe(200);
    expect((await call('patch', folderPath).send({})).status).toBe(400);
  });

  test('conflict: PATCH into a subfolder is a 409', async () => {
    service.updateFolder.mockRejectedValue(new HttpError(409, 'INVALID_MOVE', 'No.'));
    const response = await call('patch', folderPath).send({ parentFolderId: ids.otherFolder });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('INVALID_MOVE');
  });

  test('DELETE removes the folder', async () => {
    expect((await call('delete', folderPath)).status).toBe(204);
    expect(service.deleteFolder).toHaveBeenCalledWith(ids.folder);
    expect((await call('delete', '/folders/nope')).status).toBe(400);
  });
});

describe('POST /upload', () => {
  test('stores the file under a random name', async () => {
    service.storeUpload.mockResolvedValue({ id: ids.file } as never);
    const response = await call('post', `/upload?folderId=${ids.folder}`).attach('file', Buffer.from('hello'), 'notes.txt');
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ success: true, data: { file: { id: ids.file } } });
    const [owner, folder, upload] = service.storeUpload.mock.calls[0]!;
    expect([owner, folder]).toEqual([ids.user, ids.folder]);
    expect(upload).toMatchObject({ originalname: 'notes.txt', size: 5, filename: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  });

  test('refuses a request without a file, an unsupported type and a file over the limit', async () => {
    const before = await readdir(storagePath);
    const missing = await call('post', '/upload');
    expect([missing.status, missing.body.error.code]).toEqual([400, 'FILE_REQUIRED']);
    expect((await call('post', '/upload').attach('file', Buffer.from('x'), 'run.exe')).status).toBe(415);
    const large = await call('post', '/upload').attach('file', Buffer.alloc(1024 * 1024 + 1), 'big.txt');
    expect([large.status, large.body.error.code]).toEqual([413, 'FILE_TOO_LARGE']);
    expect(service.storeUpload).not.toHaveBeenCalled();
    expect(await readdir(storagePath)).toEqual(before);
  });

  test('checks the folder before it reads the file', async () => {
    service.requireFolder.mockRejectedValue(new HttpError(404, 'FOLDER_NOT_FOUND', 'No.'));
    expect((await call('post', `/upload?folderId=${ids.folder}`)).status).toBe(404);
    expect(service.storeUpload).not.toHaveBeenCalled();
  });

  test('conflict: a duplicate storage key is a 409', async () => {
    service.storeUpload.mockRejectedValue(prismaError('P2002'));
    const response = await call('post', '/upload').attach('file', Buffer.from('hello'), 'notes.txt');
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('CONFLICT');
  });
});

describe('content', () => {
  async function stored(changes: object = {}) {
    const storageKey = randomUUID();
    await writeFile(join(storagePath, storageKey), 'hello');
    service.requireFile.mockResolvedValue({ originalName: "it's (1).txt", mimeType: 'text/plain', storageKey, ...changes } as never);
  }

  test.each([['preview', 'inline'], ['download', 'attachment']])('GET /%s is sent as %s with safe headers', async (action, disposition) => {
    await stored();
    const response = await call('get', `${filePath}/${action}`);
    expect(response.status).toBe(200);
    expect(response.text).toBe('hello');
    expect(response.headers).toMatchObject({
      'content-disposition': `${disposition}; filename*=UTF-8''it%27s%20%281%29.txt`,
      'cache-control': 'private, no-store',
      'content-security-policy': "default-src 'none'; sandbox",
    });
  });

  test('a format without a preview is a 415', async () => {
    await stored({ mimeType: 'application/zip' });
    const response = await call('get', `${filePath}/preview`);
    expect([response.status, response.body.error.code]).toEqual([415, 'PREVIEW_UNAVAILABLE']);
  });

  test('missing content is a 404 without a download header', async () => {
    await stored({ storageKey: randomUUID(), mimeType: 'application/pdf' });
    const response = await call('get', `${filePath}/download`);
    expect(response.headers['content-type']).toMatch(/^application\/json/);
    expect([response.status, response.body.error.code]).toEqual([404, 'FILE_CONTENT_MISSING']);
    expect(response.headers['content-disposition']).toBeUndefined();
  });
});

test('PATCH and DELETE change one file', async () => {
  service.updateFile.mockResolvedValue({ id: ids.file } as never);
  expect((await call('patch', filePath).send({ folderId: null })).status).toBe(200);
  expect(service.updateFile).toHaveBeenCalledWith(ids.file, { folderId: null });
  expect((await call('patch', filePath).send({})).status).toBe(400);
  expect((await call('delete', filePath)).status).toBe(204);
  expect(service.deleteFile).toHaveBeenCalledWith(ids.file);
});

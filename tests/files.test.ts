import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { api, createUser, login, prisma, startTestServer, storageDirectory } from './helpers.js';

let server: Awaited<ReturnType<typeof startTestServer>>;
let token = '';

before(async () => {
  server = await startTestServer();
  token = (await login(await createUser('Ram', { fileManagerEnabled: true }))).token;
});
after(() => server.stop());

const pdf = '%PDF-1.4 test document';
const folder = async (name: string, parentFolderId: string | null = null) =>
  (await api('POST', '/api/files/folders', { token, body: { name, parentFolderId } })).body.folder;
const upload = (name: string, content: string | Uint8Array<ArrayBuffer>, folderId?: string, as = token) => {
  const form = new FormData();
  form.append('file', new Blob([content]), name);
  return api('POST', `/api/files/upload${folderId ? `?folderId=${folderId}` : ''}`, { token: as, form });
};
const items = async (folderId?: string) =>
  (await api('GET', `/api/files/items${folderId ? `?folderId=${folderId}` : ''}`, { token })).body;

test('nested folders list with breadcrumbs', async () => {
  const top = await folder('Projects');
  const child = await folder('2026', top.id);
  const leaf = await folder('Q1', child.id);
  assert.deepEqual((await items(leaf.id)).breadcrumbs.map((item: { name: string }) => item.name), ['Projects', '2026', 'Q1']);
  assert.deepEqual((await items(top.id)).folders.map((item: { id: string }) => item.id), [child.id]);
  assert.equal((await api('POST', '/api/files/folders', { token, body: { name: '../up' } })).status, 400);
});

test('upload stores privately; preview is inline and download is an attachment', async () => {
  const target = await folder('Uploads');
  const result = await upload('रिपोर्ट 1.pdf', pdf, target.id);
  assert.equal(result.status, 201);
  const { file } = result.body;
  assert.deepEqual([file.name, file.mimeType, file.sizeBytes, file.owner.displayName, file.folder.name, file.preview],
    ['रिपोर्ट 1.pdf', 'application/pdf', pdf.length, 'Ram', 'Uploads', 'pdf']);
  assert.equal(/storage|storedName/i.test(JSON.stringify(result.body)), false);

  const preview = await api('GET', `/api/files/${file.id}/preview`, { token });
  assert.equal(preview.body, pdf);
  assert.match(preview.headers.get('content-disposition')!, /^inline/);
  assert.equal(preview.headers.get('x-content-type-options'), 'nosniff');
  const download = await api('GET', `/api/files/${file.id}/download`, { token });
  assert.equal(download.body, pdf);
  assert.match(download.headers.get('content-disposition')!, /^attachment/);
  for (const action of ['preview', 'download']) {
    assert.equal((await api('GET', `/api/files/${file.id}/${action}`)).status, 401);
  }
});

test('other file types are stored as downloads without a preview', async () => {
  for (const [name, content] of [['page.html', '<script>1</script>'], ['fake.pdf', 'MZ executable'], ['noextension', 'x']] as const) {
    const { status, body } = await upload(name, content);
    assert.deepEqual([status, body.file.mimeType, body.file.preview], [201, 'application/octet-stream', null]);
    assert.equal((await api('GET', `/api/files/${body.file.id}/preview`, { token })).status, 415);
    assert.equal((await api('DELETE', `/api/files/${body.file.id}`, { token })).status, 204);
  }
});

test('refused uploads leave nothing on disk', async () => {
  const before = (await readdir(storageDirectory)).length;
  assert.equal((await upload('big.txt', 'x'.repeat(1024 * 1024 + 1))).status, 413);
  assert.equal((await upload('lost.pdf', pdf, randomUUID())).status, 404);
  assert.equal((await api('POST', '/api/files/upload', { token, form: new FormData() })).status, 400);
  assert.equal((await readdir(storageDirectory)).length, before);
});

test('unsupported preview formats can still be downloaded', async () => {
  const { file } = (await upload('archive.zip', new Uint8Array([0x50, 0x4b, 3, 4, 0]))).body;
  assert.equal(file.preview, null);
  assert.equal((await api('GET', `/api/files/${file.id}/preview`, { token })).status, 415);
  assert.equal((await api('GET', `/api/files/${file.id}/download`, { token })).status, 200);
});

test('rename keeps the extension; move changes location and can return to the root', async () => {
  const target = await folder('Target');
  const { file } = (await upload('draft.pdf', pdf)).body;
  const patch = (body: object) => api('PATCH', `/api/files/${file.id}`, { token, body });
  assert.equal((await patch({ name: 'final' })).body.file.name, 'final.pdf');
  assert.equal((await patch({ name: 'evil.html' })).body.file.name, 'evil.html.pdf');
  assert.equal((await patch({ folderId: target.id })).body.file.folder.id, target.id);
  assert.equal((await patch({ folderId: null })).body.file.folder, null);
  assert.equal((await patch({ folderId: randomUUID() })).status, 404);
  assert.equal((await patch({})).status, 400);
});

test('folders rename and move, but never into their own subtree, even concurrently', async () => {
  const [a, b] = [await folder('A'), await folder('B')];
  const inner = await folder('Inner', a.id);
  const patch = (id: string, body: object) => api('PATCH', `/api/files/folders/${id}`, { token, body });
  assert.equal((await patch(a.id, { name: 'Alpha' })).body.folder.name, 'Alpha');
  assert.equal((await patch(a.id, { parentFolderId: a.id })).status, 409);
  assert.equal((await patch(a.id, { parentFolderId: inner.id })).status, 409);
  const statuses = (await Promise.all([patch(a.id, { parentFolderId: b.id }), patch(b.id, { parentFolderId: a.id })]))
    .map((result) => result.status).sort();
  assert.deepEqual(statuses, [200, 409]);
});

test('deleting a folder removes nested files from the database and disk', async () => {
  const top = await folder('Delete me');
  const nested = await folder('Nested', top.id);
  const { file } = (await upload('inside.pdf', pdf, nested.id)).body;
  const { storageKey } = await prisma.file.findUniqueOrThrow({ where: { id: file.id } });
  assert.ok((await readdir(storageDirectory)).includes(storageKey));
  assert.equal((await api('DELETE', `/api/files/folders/${top.id}`, { token })).status, 204);
  assert.equal(await prisma.file.count({ where: { id: file.id } }), 0);
  assert.equal(await prisma.folder.count({ where: { id: nested.id } }), 0);
  assert.equal((await readdir(storageDirectory)).includes(storageKey), false);
});

test('deleting a file removes it, and search finds files and folders by name', async () => {
  const key = randomUUID().slice(0, 8);
  const found = await folder(`Search ${key}`);
  const { file } = (await upload(`note-${key}.txt`, 'hello', found.id)).body;
  const search = async () => (await api('GET', `/api/files/search?q=${key.toUpperCase()}`, { token })).body;
  assert.deepEqual([(await search()).folders.length, (await search()).files[0].folder.name], [1, `Search ${key}`]);
  assert.equal((await api('DELETE', `/api/files/${file.id}`, { token })).status, 204);
  assert.equal((await search()).files.length, 0);
  assert.equal((await api('GET', `/api/files/${file.id}/download`, { token })).status, 404);
});

test('the workspace is shared, but every operation is refused without File Manager access', async () => {
  const { file } = (await upload('shared.pdf', pdf)).body;
  const target = await folder('Protected');
  const colleague = (await login(await createUser('Rahul', { fileManagerEnabled: true }))).token;
  assert.equal((await api('GET', `/api/files/${file.id}/download`, { token: colleague })).status, 200);

  const sham = (await login(await createUser('Sham', { chatEnabled: true }))).token;
  const stored = (await readdir(storageDirectory)).length;
  for (const [method, path, body] of [
    ['GET', '/items', undefined], ['GET', '/search?q=a', undefined], ['GET', '/folders', undefined],
    ['POST', '/folders', { name: 'x' }], ['PATCH', `/folders/${target.id}`, { name: 'x' }], ['DELETE', `/folders/${target.id}`, undefined],
    ['GET', `/${file.id}/preview`, undefined], ['GET', `/${file.id}/download`, undefined],
    ['PATCH', `/${file.id}`, { name: 'x' }], ['DELETE', `/${file.id}`, undefined],
  ] as const) {
    const result = await api(method, `/api/files${path}`, { token: sham, body });
    assert.deepEqual([result.status, result.body.error?.code], [403, 'MODULE_DISABLED'], `${method} ${path}`);
  }
  assert.equal((await upload('sneaky.pdf', pdf, undefined, sham)).status, 403);
  assert.equal((await readdir(storageDirectory)).length, stored);
});

test('the Super Admin manages every file and folder without a module flag', async () => {
  const { file } = (await upload('user-file.pdf', pdf)).body;
  const target = await folder('User folder');
  const admin = (await login(await createUser('Root', { role: 'SUPER_ADMIN' }))).token;
  assert.equal((await api('GET', '/api/files/items', { token: admin })).status, 200);
  assert.equal((await api('GET', `/api/files/${file.id}/preview`, { token: admin })).status, 200);
  assert.equal((await api('GET', `/api/files/${file.id}/download`, { token: admin })).status, 200);
  assert.equal((await api('PATCH', `/api/files/${file.id}`, { token: admin, body: { name: 'reviewed', folderId: target.id } })).body.file.name, 'reviewed.pdf');
  assert.equal((await upload('admin.pdf', pdf, target.id, admin)).body.file.owner.displayName, 'Root');
  assert.equal((await api('DELETE', `/api/files/folders/${target.id}`, { token: admin })).status, 204);
  assert.equal((await api('GET', `/api/files/${file.id}/download`, { token })).status, 404);
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { api, createUser, login, password, prisma, startTestServer } from './helpers.js';

let server: Awaited<ReturnType<typeof startTestServer>>;
let adminToken = '';

before(async () => {
  server = await startTestServer();
  const admin = await createUser('Root', { role: 'SUPER_ADMIN' });
  adminToken = (await login(admin)).token;
});
after(() => server.stop());

test('login, refresh rotation, replay rejection and logout over HTTP', async () => {
  const user = await createUser('Auth');
  assert.equal((await login(user, 'wrong-password')).status, 401);

  const session = await login(user);
  assert.equal(session.status, 200);
  assert.match(session.headers.get('set-cookie') ?? '', /HttpOnly/i);
  assert.equal(JSON.stringify(session.body).includes('passwordHash'), false);
  assert.equal(JSON.stringify(session.body).includes(session.cookie!.split('=')[1]!), false);

  const refreshed = await api('POST', '/api/auth/refresh', { cookie: session.cookie });
  assert.equal(refreshed.status, 200);
  assert.notEqual(refreshed.cookie, session.cookie);
  assert.equal((await api('POST', '/api/auth/refresh', { cookie: session.cookie })).status, 401);

  assert.equal((await api('POST', '/api/auth/logout', { cookie: refreshed.cookie })).status, 204);
  assert.equal((await api('POST', '/api/auth/refresh', { cookie: refreshed.cookie })).status, 401);
});

test('repeated failed logins for one account are rate limited without blocking others', async () => {
  const user = await createUser('Limited');
  for (let attempt = 0; attempt < 10; attempt += 1) assert.equal((await login(user, 'nope')).status, 401);
  assert.equal((await login(user)).status, 429);
  assert.equal((await login(await createUser('Unaffected'))).status, 200);
});

test('Super Admin creates a user who can sign in with both modules off by default', async () => {
  const email = `ram-${randomUUID()}@example.test`;
  const created = await api('POST', '/api/super-admin/users', { token: adminToken, body: { displayName: 'Ram', email, password } });
  assert.equal(created.status, 201);
  assert.equal(created.body.user.chatEnabled, false);
  assert.equal(created.body.user.fileManagerEnabled, false);
  assert.equal('passwordHash' in created.body.user, false);
  assert.equal((await login({ email })).status, 200);

  const duplicate = await api('POST', '/api/super-admin/users', { token: adminToken, body: { displayName: 'Ram', email, password } });
  assert.equal(duplicate.status, 409);
  const escalation = await api('POST', '/api/super-admin/users', {
    token: adminToken, body: { displayName: 'Eve', email: `eve-${randomUUID()}@example.test`, password, role: 'SUPER_ADMIN' },
  });
  assert.equal(escalation.status, 400);
});

test('Super Admin searches, edits and sees overview counts', async () => {
  const user = await createUser('Findable', { chatEnabled: true });
  const found = await api('GET', `/api/super-admin/users?search=${encodeURIComponent(user.email.toUpperCase())}`, { token: adminToken });
  assert.deepEqual(found.body.users.map((item: { id: string }) => item.id), [user.id]);

  const edited = await api('PATCH', `/api/super-admin/users/${user.id}`, { token: adminToken, body: { displayName: 'Renamed' } });
  assert.equal(edited.body.user.displayName, 'Renamed');
  assert.equal(edited.body.user.chatEnabled, true);

  const { overview } = (await api('GET', '/api/super-admin/overview', { token: adminToken })).body;
  assert.ok(overview.totalUsers >= 1 && overview.chatEnabledUsers >= 1);
  assert.equal(overview.activeUsers + overview.inactiveUsers, overview.totalUsers);
});

test('password reset replaces the password and ends refresh sessions', async () => {
  const user = await createUser('Reset');
  const session = await login(user);
  const reset = await api('POST', `/api/super-admin/users/${user.id}/reset-password`, { token: adminToken, body: { password: 'brand-new-password' } });
  assert.equal(reset.status, 204);
  assert.equal((await api('POST', '/api/auth/refresh', { cookie: session.cookie })).status, 401);
  assert.equal((await login(user)).status, 401);
  assert.equal((await login(user, 'brand-new-password')).status, 200);
});

test('deactivation blocks the current access token, refresh and login; activation restores login', async () => {
  const user = await createUser('Leaver');
  const session = await login(user);
  await api('PATCH', `/api/super-admin/users/${user.id}`, { token: adminToken, body: { isActive: false } });
  assert.equal((await api('GET', '/api/auth/me', { token: session.token })).status, 401);
  assert.equal((await api('POST', '/api/auth/refresh', { cookie: session.cookie })).status, 401);
  assert.equal((await login(user)).status, 401);
  await api('PATCH', `/api/super-admin/users/${user.id}`, { token: adminToken, body: { isActive: true } });
  assert.equal((await login(user)).status, 200);
});

test('normal users cannot reach any Super Admin route, and the Super Admin cannot be edited there', async () => {
  const user = await createUser('Normal', { chatEnabled: true, fileManagerEnabled: true });
  const { token } = await login(user);
  for (const [method, path, body] of [
    ['GET', '/api/super-admin/overview', undefined],
    ['GET', '/api/super-admin/users', undefined],
    ['POST', '/api/super-admin/users', { displayName: 'X Y', email: 'x@example.test', password }],
    ['PATCH', `/api/super-admin/users/${user.id}`, { fileManagerEnabled: true }],
    ['POST', `/api/super-admin/users/${user.id}/reset-password`, { password }],
  ] as const) {
    assert.equal((await api(method, path, { token, body })).status, 403, `${method} ${path}`);
    assert.equal((await api(method, path, { body })).status, 401, `${method} ${path} anonymous`);
  }
  const admin = await prisma.user.findFirstOrThrow({ where: { role: 'SUPER_ADMIN' } });
  assert.equal((await api('PATCH', `/api/super-admin/users/${admin.id}`, { token: adminToken, body: { isActive: false } })).status, 404);
});

test('each module combination is enforced and changes apply to the existing token', async () => {
  const user = await createUser('Matrix');
  const { token } = await login(user);
  for (const [chatEnabled, fileManagerEnabled] of [[true, true], [true, false], [false, true], [false, false]] as const) {
    const saved = await api('PATCH', `/api/super-admin/users/${user.id}`, { token: adminToken, body: { chatEnabled, fileManagerEnabled } });
    assert.equal(saved.status, 200);
    const me = (await api('GET', '/api/auth/me', { token })).body.user;
    assert.deepEqual([me.chatEnabled, me.fileManagerEnabled], [chatEnabled, fileManagerEnabled]);
    assert.equal((await api('GET', '/api/chat/conversations', { token })).status, chatEnabled ? 200 : 403);
    assert.equal((await api('GET', '/api/files/items', { token })).status, fileManagerEnabled ? 200 : 403);
  }
});

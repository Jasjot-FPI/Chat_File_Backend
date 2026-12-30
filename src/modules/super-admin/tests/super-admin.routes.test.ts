import { beforeEach, describe, expect, test } from '@jest/globals';
import { Role } from '@prisma/client';
import request from 'supertest';
import { app } from '../../../app.js';
import { prisma } from '../../../config/database.js';
import * as usersService from '../super-admin.service.js';
import { publishAccountChange } from '../../chat/chat.socket.js';
import { HttpError } from '../../../utils/http-error.js';
import { resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { ids, principal, prismaError, signIn } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
jest.mock('../super-admin.service.js');
jest.mock('../../chat/chat.socket.js', () => ({ publishAccountChange: jest.fn() }));
const service = jest.mocked(usersService);
beforeEach(() => {
  jest.resetAllMocks();
  resetDatabase();
});

const call = (method: 'get' | 'post' | 'patch', path: string) =>
  request(app)[method](`/api/super-admin${path}`).set('Authorization', signIn({ role: Role.SUPER_ADMIN }));
const newUser = { displayName: 'New User', email: ' NEW@example.test ', password: '12345' };
const userPath = `/users/${ids.peer}`;

test('only a Super Admin has access', async () => {
  expect((await request(app).get('/api/super-admin/users')).status).toBe(401);
  const response = await request(app).get('/api/super-admin/users').set('Authorization', signIn());
  expect(response.status).toBe(403);
  expect(service.listManagedUsers).not.toHaveBeenCalled();
});

test('GET /overview and GET /users return service results', async () => {
  service.getUserOverview.mockResolvedValue({ totalUsers: 1 } as never);
  service.listManagedUsers.mockResolvedValue([]);
  expect((await call('get', '/overview')).body).toEqual({ success: true, data: { overview: { totalUsers: 1 } } });
  expect((await call('get', '/users?search=ann')).body).toEqual({ success: true, data: { users: [] } });
  expect(service.listManagedUsers).toHaveBeenCalledWith(prisma, 'ann');
});

describe('POST /users', () => {
  test('creates a user with modules off by default', async () => {
    service.createManagedUser.mockResolvedValue(principal() as never);
    const response = await call('post', '/users').send(newUser);
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ success: true, data: { user: principal() } });
    expect(service.createManagedUser).toHaveBeenCalledWith(prisma, {
      ...newUser, email: 'new@example.test', chatEnabled: false, fileManagerEnabled: false,
    });
  });

  test.each([{ password: '1234' }, { phone: '12345' }, { email: 'nope' }, { displayName: ' x ' }, { role: 'SUPER_ADMIN' }])('refuses %j', async (change) => {
    expect((await call('post', '/users').send({ ...newUser, ...change })).status).toBe(400);
    expect(service.createManagedUser).not.toHaveBeenCalled();
  });

  test.each([
    ['a duplicate email', prismaError('P2002'), 'CONFLICT'],
    ['a missing system organization', new HttpError(409, 'SYSTEM_ORGANIZATION_MISSING', 'No.'), 'SYSTEM_ORGANIZATION_MISSING'],
  ])('conflict: %s is a 409', async (_label, error, code) => {
    service.createManagedUser.mockRejectedValue(error);
    const response = await call('post', '/users').send(newUser);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe(code);
  });
});

describe('PATCH /users/:userId', () => {
  test('updates the user and informs open sessions', async () => {
    service.updateManagedUser.mockResolvedValue(principal() as never);
    const response = await call('patch', userPath).send({ isActive: false });
    expect(response.status).toBe(200);
    expect(service.updateManagedUser).toHaveBeenCalledWith(prisma, ids.peer, { isActive: false });
    expect(publishAccountChange).toHaveBeenCalledWith(ids.peer);
  });

  test('accepts spaces around the email', async () => {
    service.updateManagedUser.mockResolvedValue(principal() as never);
    expect((await call('patch', userPath).send({ email: ' Changed@example.test ' })).status).toBe(200);
    expect(service.updateManagedUser).toHaveBeenCalledWith(prisma, ids.peer, { email: 'changed@example.test' });
  });

  test.each([['98765 43210', '+919876543210'], ['+1 (415) 555-0100', '+14155550100'], ['', null]])('stores the mobile number %p as %p', async (phone, stored) => {
    service.updateManagedUser.mockResolvedValue(principal() as never);
    expect((await call('patch', userPath).send({ phone })).status).toBe(200);
    expect(service.updateManagedUser).toHaveBeenCalledWith(prisma, ids.peer, { phone: stored });
  });

  test('refuses an empty change, a role change and an invalid id', async () => {
    expect((await call('patch', userPath).send({})).status).toBe(400);
    expect((await call('patch', userPath).send({ role: 'SUPER_ADMIN' })).status).toBe(400);
    expect((await call('patch', '/users/nope').send({ isActive: true })).status).toBe(400);
  });

  test('conflict: an email in use is a 409 and nothing is published', async () => {
    service.updateManagedUser.mockRejectedValue(prismaError('P2002'));
    const response = await call('patch', userPath).send({ email: 'used@example.test' });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('CONFLICT');
    expect(publishAccountChange).not.toHaveBeenCalled();
  });
});

test('POST /users/:userId/reset-password', async () => {
  const path = `${userPath}/reset-password`;
  expect((await call('post', path).send({ password: '12345' })).status).toBe(204);
  expect(service.resetManagedUserPassword).toHaveBeenCalledWith(prisma, ids.peer, '12345');
  expect((await call('post', path).send({ password: '1234' })).status).toBe(400);
});

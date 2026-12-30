import { beforeEach, describe, expect, test } from '@jest/globals';
import request from 'supertest';
import { app } from '../../../app.js';
import { authService } from '../auth.service.js';
import { HttpError } from '../../../utils/http-error.js';
import { resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';
import { principal, prismaError, signIn } from '../../../../tests/unit/helpers/fixtures.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
jest.mock('../auth.service.js', () => ({ authService: { login: jest.fn(), refresh: jest.fn(), logout: jest.fn() } }));
const service = jest.mocked(authService);
const session = { accessToken: 'access', refreshToken: 'next-refresh', user: principal() };
const cookies = (response: request.Response) => String(response.headers['set-cookie']);

beforeEach(() => {
  jest.resetAllMocks();
  resetDatabase();
});

describe('POST /api/auth/login', () => {
  const login = (body: object) => request(app).post('/api/auth/login').send(body);

  test('returns the access token and keeps the refresh token in an HttpOnly cookie', async () => {
    service.login.mockResolvedValue(session);
    const response = await login({ email: ' MEMBER@example.test ', password: 'password' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: { accessToken: 'access', user: principal() } });
    expect(service.login).toHaveBeenCalledWith('member@example.test', 'password');
    expect(cookies(response)).toMatch(/refresh_token=next-refresh;.*Path=\/api\/auth;.*HttpOnly; SameSite=Lax/);
  });

  test.each([
    {}, { email: 'nope', password: 'x' }, { email: 'a@example.test', password: '' }, { email: 'a@example.test', password: 'x', role: 'SUPER_ADMIN' },
  ])('refuses the body %j', async (body) => {
    const response = await login(body);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(service.login).not.toHaveBeenCalled();
  });

  test('passes on refused credentials', async () => {
    service.login.mockRejectedValue(new HttpError(401, 'INVALID_CREDENTIALS', 'No.'));
    const response = await login({ email: 'a@example.test', password: 'x' });
    expect(response.status).toBe(401);
    expect(response.headers['set-cookie']).toBeUndefined();
  });
});

describe('POST /api/auth/refresh', () => {
  const refresh = () => request(app).post('/api/auth/refresh').set('Cookie', 'refresh_token=current');

  test('replaces the cookie', async () => {
    service.refresh.mockResolvedValue(session);
    const response = await refresh();
    expect(response.status).toBe(200);
    expect(service.refresh).toHaveBeenCalledWith('current');
    expect(cookies(response)).toContain('refresh_token=next-refresh');
  });

  test('is a 401 without a cookie', async () => {
    const response = await request(app).post('/api/auth/refresh');
    expect(response.status).toBe(401);
    expect(service.refresh).not.toHaveBeenCalled();
  });

  test('conflict: a token already rotated by another request clears the cookie', async () => {
    service.refresh.mockRejectedValue(new HttpError(401, 'INVALID_REFRESH_TOKEN', 'No.'));
    const response = await refresh();
    expect(response.status).toBe(401);
    expect(cookies(response)).toMatch(/refresh_token=;.*Expires=Thu, 01 Jan 1970/);
  });

  test('conflict: a token hash collision is a 409 and keeps the cookie', async () => {
    service.refresh.mockRejectedValue(prismaError('P2002'));
    const response = await refresh();
    expect(response.status).toBe(409);
    expect(response.headers['set-cookie']).toBeUndefined();
  });
});

test('POST /api/auth/logout revokes the token and clears the cookie', async () => {
  const response = await request(app).post('/api/auth/logout').set('Cookie', 'refresh_token=current');
  expect(response.status).toBe(204);
  expect(service.logout).toHaveBeenCalledWith('current');
  expect(cookies(response)).toContain('refresh_token=;');
});

test('GET /api/auth/me returns the signed-in account', async () => {
  expect((await request(app).get('/api/auth/me')).status).toBe(401);
  const response = await request(app).get('/api/auth/me').set('Authorization', signIn());
  expect(response.body).toEqual({ success: true, data: { user: principal() } });
});

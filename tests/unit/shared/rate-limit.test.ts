import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import express from 'express';
import { errorHandler } from '../../../src/middleware/error-handler.js';
import { loginAccountLimiter, passwordChangeLimiter } from '../../../src/middleware/rate-limit.js';
import { principal } from '../helpers/fixtures.js';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.post('/login', loginAccountLimiter, (request, response) => {
    response.status(request.body.ok ? 200 : 401).end();
  });
  app.post('/password', (request, _response, next) => {
    const id = request.header('x-user');
    if (id) request.auth = principal({ id });
    next();
  }, passwordChangeLimiter, (_request, response) => { response.status(204).end(); });
  app.use(errorHandler);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => { server.once('listening', resolve); });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => { server.close(resolve); });
});

const login = (email: unknown, ok = false) => fetch(`${baseUrl}/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, ok }),
});
const changePassword = (user?: string) => fetch(`${baseUrl}/password`, { method: 'POST', headers: user ? { 'x-user': user } : {} });

describe('login limiter', () => {
  test('blocks an account after 10 failures, whatever the spelling, but not other accounts', async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await login(attempt % 2 ? 'victim@example.test' : ' VICTIM@example.test ')).status).toBe(401);
    }
    const blocked = await login('victim@example.test');
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect((await login('other@example.test')).status).toBe(401);
  });

  test('does not count successful sign-ins', async () => {
    for (let attempt = 0; attempt < 12; attempt += 1) expect((await login('good@example.test', true)).status).toBe(200);
  });

  test('accepts a request without a usable email', async () => {
    expect((await login(42)).status).toBe(401);
  });
});

test('password changes are limited to 100 per signed-in user', async () => {
  const statuses = await Promise.all(Array.from({ length: 100 }, async () => (await changePassword('first')).status));
  expect(new Set(statuses)).toEqual(new Set([204]));
  expect((await changePassword('first')).status).toBe(429);
  expect((await changePassword('second')).status).toBe(204);
  expect((await changePassword()).status).toBe(204);
});

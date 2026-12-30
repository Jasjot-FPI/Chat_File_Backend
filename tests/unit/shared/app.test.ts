import { expect, test } from '@jest/globals';
import request from 'supertest';
import { app } from '../../../src/app.js';

jest.mock('../../../src/config/database.js', () => jest.requireActual('../helpers/database-mock.js'));

test('unknown endpoints are a JSON 404', async () => {
  const response = await request(app).get('/api/nope');
  expect(response.status).toBe(404);
  expect(response.body).toEqual({ success: false, error: { code: 'NOT_FOUND', message: 'Endpoint was not found.' } });
});

test('security and CORS headers are set', async () => {
  const { headers } = await request(app).get('/api/nope').set('Origin', 'http://localhost:3000');
  expect(headers['x-powered-by']).toBeUndefined();
  expect(headers).toMatchObject({
    'x-content-type-options': 'nosniff',
    'access-control-allow-origin': 'http://localhost:3000',
    'access-control-allow-credentials': 'true',
  });
});

test('other websites are not allowed to read responses', async () => {
  const { headers } = await request(app).get('/api/nope').set('Origin', 'http://evil.example');
  expect(headers['access-control-allow-origin']).toBeUndefined();
});

test('broken and oversized JSON bodies are refused', async () => {
  const post = (body: string) => request(app).post('/api/auth/login').set('Content-Type', 'application/json').send(body);
  const broken = await post('{');
  expect([broken.status, broken.body.error.code]).toEqual([400, 'INVALID_JSON']);
  const large = await post(JSON.stringify({ email: 'x'.repeat(1024 * 1024) }));
  expect([large.status, large.body.error.code]).toEqual([413, 'PAYLOAD_TOO_LARGE']);
});

import { beforeEach, expect, test } from '@jest/globals';
import request from 'supertest';
import { app } from '../../../src/app.js';
import { prisma, resetDatabase } from '../helpers/database-mock.js';

jest.mock('../../../src/config/database.js', () => jest.requireActual('../helpers/database-mock.js'));
beforeEach(resetDatabase);

test('reports a working database', async () => {
  prisma.$queryRaw.mockResolvedValue([]);
  const response = await request(app).get('/api/health');
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ status: 'ok', server: 'running', database: 'connected' });
});

test('is a 503 without details when the database is down', async () => {
  prisma.$queryRaw.mockRejectedValue(new Error('secret host'));
  const response = await request(app).get('/api/health');
  expect(response.status).toBe(503);
  expect(response.body).toEqual({ status: 'error', server: 'running', database: 'disconnected' });
});

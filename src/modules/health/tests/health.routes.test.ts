import { beforeEach, expect, test } from '@jest/globals';
import request from 'supertest';
import { app } from '../../../app.js';
import { prisma, resetDatabase } from '../../../../tests/unit/helpers/database-mock.js';

jest.mock('../../../config/database.js', () => jest.requireActual('../../../../tests/unit/helpers/database-mock.js'));
beforeEach(resetDatabase);

test('reports a working database', async () => {
  prisma.$queryRaw.mockResolvedValue([]);
  const response = await request(app).get('/api/health');
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ success: true, data: { status: 'ok', server: 'running', database: 'connected' } });
});

test('is a 503 without details when the database is down', async () => {
  prisma.$queryRaw.mockRejectedValue(new Error('secret host'));
  const response = await request(app).get('/api/health');
  expect(response.status).toBe(503);
  expect(response.body).toEqual({
    success: false,
    error: { code: 'DATABASE_UNAVAILABLE', message: 'The database is not available.' },
  });
});

import { expect, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { responseFormatter } from '../../../src/middleware/response.js';

const app = express();
app.use(responseFormatter);
app.get('/default', (_request, response) => { response.success({ id: 1 }); });
app.get('/created', (_request, response) => { response.success(null, 201); });

test('wraps the data and uses 200 by default', async () => {
  const response = await request(app).get('/default');
  expect([response.status, response.body]).toEqual([200, { success: true, data: { id: 1 } }]);
});

test('uses the given status', async () => {
  const response = await request(app).get('/created');
  expect([response.status, response.body]).toEqual([201, { success: true, data: null }]);
});

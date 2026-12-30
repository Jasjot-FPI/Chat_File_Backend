import { expect, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import { errorHandler } from '../../../src/middleware/error-handler.js';
import { getValidated, validate } from '../../../src/middleware/validate.js';

const schemas = {
  params: z.object({ id: z.coerce.number() }),
  query: z.object({ page: z.coerce.number().default(1) }),
  body: z.object({ name: z.string().trim().min(2) }).strict(),
};
const reached = jest.fn();
const app = express();
app.use(express.json());
app.post('/items/:id', validate(schemas), (request, response) => {
  reached();
  response.json(getValidated<typeof schemas>(request));
});
app.use(errorHandler);

test('passes parsed values on to the next handler', async () => {
  const response = await request(app).post('/items/7').send({ name: ' Ann ' });
  expect(response.body).toEqual({ params: { id: 7 }, query: { page: 1 }, body: { name: 'Ann' } });
});

test.each([
  ['params', '/items/x', { name: 'Ann' }, 'id'],
  ['query', '/items/7?page=x', { name: 'Ann' }, 'page'],
  ['body', '/items/7', { name: 'A' }, 'name'],
])('stops invalid %s before the handler and names the field', async (_part, path, body, field) => {
  const response = await request(app).post(path).send(body);
  expect(response.status).toBe(400);
  expect(response.body).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR', fields: [{ field }] } });
  expect(reached).not.toHaveBeenCalled();
});

test('reading values on a route without validation is a programming error', () => {
  expect(() => getValidated({} as express.Request)).toThrow('no validate() middleware');
});

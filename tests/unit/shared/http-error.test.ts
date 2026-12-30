import { expect, test } from '@jest/globals';
import { HttpError } from '../../../src/utils/http-error.js';

test('HttpError carries a status, a code and a message', () => {
  const error = new HttpError(409, 'CONFLICT', 'Already exists.');
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({ name: 'HttpError', status: 409, code: 'CONFLICT', message: 'Already exists.' });
});

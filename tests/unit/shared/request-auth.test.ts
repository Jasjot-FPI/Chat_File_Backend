import { expect, test } from '@jest/globals';
import type { Request } from 'express';
import { getAuthenticatedUser } from '../../../src/utils/request-auth.js';
import { principal } from '../helpers/fixtures.js';

test('returns the authenticated user', () => {
  const auth = principal();
  expect(getAuthenticatedUser({ auth } as Request)).toBe(auth);
});

test('throws 401 when the request was not authenticated', () => {
  expect(() => getAuthenticatedUser({} as Request)).toThrow(expect.objectContaining({ status: 401, code: 'UNAUTHENTICATED' }));
});

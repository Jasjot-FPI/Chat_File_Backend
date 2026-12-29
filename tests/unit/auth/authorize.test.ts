import { describe, expect, test } from '@jest/globals';
import { Role } from '@prisma/client';
import type { Request, RequestHandler, Response } from 'express';
import { authorize, authorizeModule } from '../../../src/middleware/authorize.js';
import type { AuthenticatedPrincipal } from '../../../src/types/auth.js';
import { principal } from '../helpers/fixtures.js';

function run(handler: RequestHandler, auth?: AuthenticatedPrincipal) {
  const next = jest.fn();
  handler({ auth } as Request, {} as Response, next);
  expect(next).toHaveBeenCalledTimes(1);
  return next.mock.calls[0]![0];
}

describe('authorize', () => {
  const handler = authorize(Role.SUPER_ADMIN);
  test('requires authentication', () => {
    expect(run(handler)).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
  });
  test('refuses other roles', () => {
    expect(run(handler, principal())).toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });
  test('accepts an allowed role', () => {
    expect(run(handler, principal({ role: Role.SUPER_ADMIN }))).toBeUndefined();
  });
});

describe('authorizeModule', () => {
  test('requires authentication', () => {
    expect(run(authorizeModule('CHAT'))).toMatchObject({ status: 401 });
  });

  test.each([
    ['CHAT', { chatEnabled: true, fileManagerEnabled: false }, true],
    ['CHAT', { chatEnabled: false, fileManagerEnabled: true }, false],
    ['CHAT', { role: Role.SUPER_ADMIN, chatEnabled: false }, false],
    ['FILE_MANAGER', { chatEnabled: false, fileManagerEnabled: true }, true],
    ['FILE_MANAGER', { chatEnabled: true, fileManagerEnabled: false }, false],
    ['FILE_MANAGER', { role: Role.SUPER_ADMIN, fileManagerEnabled: false }, true],
  ] as const)('%s with %j is allowed: %p', (module, account, allowed) => {
    const result = run(authorizeModule(module), principal(account));
    if (allowed) expect(result).toBeUndefined();
    else expect(result).toMatchObject({ status: 403, code: 'MODULE_DISABLED' });
  });
});

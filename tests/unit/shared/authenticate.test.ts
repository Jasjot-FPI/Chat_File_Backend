import { beforeEach, describe, expect, test } from '@jest/globals';
import type { Request, Response } from 'express';
import { createAuthenticate, type AuthenticatedUserReader } from '../../../src/middleware/authenticate.js';
import { readPrincipal } from '../../../src/modules/auth/auth.model.js';
import { createAccessToken } from '../../../src/utils/tokens.js';
import { prisma, resetDatabase } from '../helpers/database-mock.js';
import { ids, principal } from '../helpers/fixtures.js';

jest.mock('../../../src/config/database.js', () => jest.requireActual('../helpers/database-mock.js'));
beforeEach(resetDatabase);

async function run(authorization: string | undefined, readUser: AuthenticatedUserReader) {
  const request = { header: () => authorization } as unknown as Request;
  const next = jest.fn();
  await createAuthenticate(readUser)(request, {} as Response, next);
  return { request, next };
}
const bearer = `Bearer ${createAccessToken({ id: ids.user })}`;
const unauthenticated = expect.objectContaining({ status: 401, code: 'UNAUTHENTICATED' });

describe('authenticate', () => {
  test('attaches only public account fields', async () => {
    const readUser = jest.fn<AuthenticatedUserReader>().mockResolvedValue({ ...principal(), passwordHash: 'secret' } as never);
    const { request, next } = await run(bearer, readUser);
    expect(readUser).toHaveBeenCalledWith(ids.user);
    expect(request.auth).toEqual(principal());
    expect(next).toHaveBeenCalledWith();
  });

  test.each([undefined, 'Basic abc', 'Bearer not-a-jwt'])('refuses the header %p without reading the account', async (header) => {
    const readUser = jest.fn<AuthenticatedUserReader>();
    const { request, next } = await run(header, readUser);
    expect(next).toHaveBeenCalledWith(unauthenticated);
    expect(readUser).not.toHaveBeenCalled();
    expect(request.auth).toBeUndefined();
  });

  test.each([['deleted', null], ['deactivated', principal({ isActive: false })]])('refuses a %s account', async (_label, user) => {
    const { request, next } = await run(bearer, async () => user);
    expect(next).toHaveBeenCalledWith(unauthenticated);
    expect(request.auth).toBeUndefined();
  });
});

test('readPrincipal never selects the password hash', async () => {
  prisma.user.findUnique.mockResolvedValue(principal());
  await expect(readPrincipal(ids.user)).resolves.toEqual(principal());
  const query = prisma.user.findUnique.mock.calls[0]![0];
  expect(query.where).toEqual({ id: ids.user });
  expect(query.select).not.toHaveProperty('passwordHash');
});

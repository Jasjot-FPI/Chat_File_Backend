import { Prisma, Role } from '@prisma/client';
import type { AuthenticatedPrincipal } from '../../../src/types/auth.js';
import { createAccessToken } from '../../../src/utils/tokens.js';
import { prisma } from './database-mock.js';

export const ids = {
  user: '11111111-1111-4111-8111-111111111111',
  peer: '22222222-2222-4222-8222-222222222222',
  organization: '33333333-3333-4333-8333-333333333333',
  conversation: '44444444-4444-4444-8444-444444444444',
  message: '55555555-5555-4555-8555-555555555555',
  client: '66666666-6666-4666-8666-666666666666',
  folder: '77777777-7777-4777-8777-777777777777',
  otherFolder: '88888888-8888-4888-8888-888888888888',
  file: '99999999-9999-4999-8999-999999999999',
};

export function principal(overrides: Partial<AuthenticatedPrincipal> = {}): AuthenticatedPrincipal {
  return {
    id: ids.user,
    email: 'member@example.test',
    displayName: 'Member',
    role: Role.USER,
    isActive: true,
    chatEnabled: true,
    fileManagerEnabled: true,
    ...overrides,
  };
}

/** Makes the database return this account and gives back a matching Authorization header value. */
export function signIn(overrides: Partial<AuthenticatedPrincipal> = {}): string {
  const user = principal(overrides);
  prisma.user.findUnique.mockResolvedValue(user);
  return `Bearer ${createAccessToken(user)}`;
}

/** P2002 is a unique constraint violation, P2003 a missing foreign key. */
export const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError(`Simulated ${code}`, { code, clientVersion: 'test' });

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from '@jest/globals';
import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import { Role, type PrismaClient } from '@prisma/client';
import { createAuthenticate } from '../../../middleware/authenticate.js';
import { authorize, authorizeModule } from '../../../middleware/authorize.js';
import type { AuthenticatedPrincipal } from '../../../types/auth.js';
import { HttpError } from '../../../utils/http-error.js';
import { createAccessToken } from '../../../utils/tokens.js';
import {
  createManagedUser,
  getUserOverview,
  listManagedUsers,
  resetManagedUserPassword,
  updateManagedUser,
} from '../super-admin.service.js';

const userId = '11111111-1111-4111-8111-111111111111';
const systemOrganizationId = '22222222-2222-4222-8222-222222222222';

test('the application role model contains only SUPER_ADMIN and USER', () => {
  assert.deepEqual(Object.values(Role).sort(), ['SUPER_ADMIN', 'USER']);
});

test('Super Admin overview counts normal users and module grants', async () => {
  const calls: unknown[] = [];
  const results = [4, 3, 1, 2, 1];
  const fake = {
    user: {
      count: async (args: unknown) => {
        calls.push(args);
        return results[calls.length - 1];
      },
    },
  } as unknown as PrismaClient;

  assert.deepEqual(await getUserOverview(fake), {
    totalUsers: 4,
    activeUsers: 3,
    inactiveUsers: 1,
    chatEnabledUsers: 2,
    fileManagerEnabledUsers: 1,
  });
  assert.equal(calls.length, 5);
});

test('new users receive USER role, System organization and requested module flags', async () => {
  let createData: Record<string, unknown> | undefined;
  const fake = {
    organization: { findUnique: async () => ({ id: systemOrganizationId }) },
    user: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        createData = data;
        const safeData = { ...data };
        delete safeData.passwordHash;
        return { id: userId, ...safeData };
      },
    },
  } as unknown as PrismaClient;

  const created = await createManagedUser(fake, {
    displayName: 'New Member',
    email: 'new@example.test',
    password: 'a-test-password-with-12-chars',
    chatEnabled: true,
  });

  assert.equal(createData?.role, Role.USER);
  assert.equal(createData?.organizationId, systemOrganizationId);
  assert.equal(createData?.chatEnabled, true);
  assert.equal(createData?.fileManagerEnabled, false);
  assert.equal(createData?.isActive, undefined);
  assert.equal('passwordHash' in created, false);
  assert.notEqual(createData?.passwordHash, 'a-test-password-with-12-chars');
});

test('user updates change only supplied profile or module fields', async () => {
  let updateWhere: unknown;
  let updateData: unknown;
  const safeUser = {
    id: userId,
    displayName: 'Preserved Member',
    email: 'member@example.test',
    role: Role.USER,
    isActive: true,
    chatEnabled: true,
    fileManagerEnabled: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const fake = {
    async $transaction<T>(work: (transaction: unknown) => Promise<T>) {
      return work({
        user: {
          updateMany: async ({ where, data }: { where: unknown; data: unknown }) => {
            updateWhere = where;
            updateData = data;
            return { count: 1 };
          },
          findUniqueOrThrow: async () => safeUser,
        },
      });
    },
  } as unknown as PrismaClient;

  const result = await updateManagedUser(fake, userId, { chatEnabled: true, fileManagerEnabled: false });
  assert.deepEqual(updateWhere, { id: userId, role: Role.USER });
  assert.deepEqual(updateData, { chatEnabled: true, fileManagerEnabled: false });
  assert.equal(result.id, userId);
  assert.equal(result.email, safeUser.email);
  assert.equal(result.role, Role.USER);
});

test('user search is global and limited to normal USER accounts', async () => {
  let query: { where: { role?: Role; OR?: unknown } } | undefined;
  const fake = {
    user: {
      findMany: async (input: typeof query) => {
        query = input;
        return [];
      },
    },
  } as unknown as PrismaClient;

  await listManagedUsers(fake, '  sam  ');
  assert.equal(query?.where.role, Role.USER);
  assert.equal(Array.isArray(query?.where.OR), true);
});

test('deactivation revokes refresh tokens without deleting the user', async () => {
  let updateData: unknown;
  let refreshWhere: unknown;
  const fake = {
    async $transaction<T>(work: (transaction: unknown) => Promise<T>) {
      return work({
        user: {
          updateMany: async ({ data }: { data: unknown }) => {
            updateData = data;
            return { count: 1 };
          },
          findUniqueOrThrow: async () => ({ id: userId, isActive: false }),
        },
        refreshToken: {
          updateMany: async ({ where }: { where: unknown }) => {
            refreshWhere = where;
            return { count: 2 };
          },
        },
      });
    },
  } as unknown as PrismaClient;

  await updateManagedUser(fake, userId, { isActive: false });
  assert.deepEqual(updateData, { isActive: false });
  assert.deepEqual(refreshWhere, { userId, revokedAt: null });
});

test('password reset hashes the new password and revokes sessions', async () => {
  let storedHash = '';
  let refreshRevoked = false;
  const fake = {
    async $transaction<T>(work: (transaction: unknown) => Promise<T>) {
      return work({
        user: {
          updateMany: async ({ data }: { data: { passwordHash: string } }) => {
            storedHash = data.passwordHash;
            return { count: 1 };
          },
        },
        refreshToken: {
          updateMany: async () => { refreshRevoked = true; return { count: 1 }; },
        },
      });
    },
  } as unknown as PrismaClient;

  await resetManagedUserPassword(fake, userId, 'another-safe-password');
  assert.notEqual(storedHash, 'another-safe-password');
  assert.equal(await bcrypt.compare('another-safe-password', storedHash), true);
  assert.equal(refreshRevoked, true);
});

test('a normal user cannot use Super Admin endpoints', async () => {
  const request = { auth: { id: userId, role: Role.USER } } as Request;
  const error = await runMiddleware(authorize(Role.SUPER_ADMIN), request);
  assert.ok(error instanceof HttpError);
  assert.equal(error.status, 403);
});

test('Super Admin always has the dashboard and File Manager, but not Chat', async () => {
  const request = {
    auth: {
      id: userId,
      email: 'root@example.test',
      displayName: 'Root',
      role: Role.SUPER_ADMIN,
      isActive: true,
      chatEnabled: false,
      fileManagerEnabled: false,
    },
  } as Request;
  assert.equal(await runMiddleware(authorize(Role.SUPER_ADMIN), request), undefined);
  assert.equal(await runMiddleware(authorizeModule('FILE_MANAGER'), request), undefined);
  const denial = await runMiddleware(authorizeModule('CHAT'), request);
  assert.ok(denial instanceof HttpError);
  assert.equal(denial.code, 'MODULE_DISABLED');
});

test('module changes in the database affect subsequent requests with the same access token', async () => {
  let currentUser: AuthenticatedPrincipal = {
    id: userId,
    email: 'member@example.test',
    displayName: 'Member',
    role: Role.USER,
    isActive: true,
    chatEnabled: false,
    fileManagerEnabled: false,
  };
  let databaseReads = 0;
  const authenticate = createAuthenticate(async () => {
    databaseReads += 1;
    return { ...currentUser };
  });
  const accessToken = createAccessToken({ id: userId });
  const request = () => ({
    header: () => `Bearer ${accessToken}`,
    auth: undefined,
  }) as unknown as Request;

  const firstRequest = request();
  assert.equal(await runMiddleware(authenticate, firstRequest), undefined);
  const firstDenial = await runMiddleware(authorizeModule('CHAT'), firstRequest);
  assert.ok(firstDenial instanceof HttpError);
  assert.equal(firstDenial.code, 'MODULE_DISABLED');

  currentUser = { ...currentUser, chatEnabled: true, fileManagerEnabled: false };
  const secondRequest = request();
  assert.equal(await runMiddleware(authenticate, secondRequest), undefined);
  assert.equal(await runMiddleware(authorizeModule('CHAT'), secondRequest), undefined);
  const fileDenial = await runMiddleware(authorizeModule('FILE_MANAGER'), secondRequest);
  assert.ok(fileDenial instanceof HttpError);

  currentUser = { ...currentUser, chatEnabled: false, fileManagerEnabled: true };
  const thirdRequest = request();
  assert.equal(await runMiddleware(authenticate, thirdRequest), undefined);
  const chatDenial = await runMiddleware(authorizeModule('CHAT'), thirdRequest);
  assert.ok(chatDenial instanceof HttpError);
  assert.equal(await runMiddleware(authorizeModule('FILE_MANAGER'), thirdRequest), undefined);
  assert.equal(databaseReads, 3);
});

test('role and permission migration preserves user rows and does not drop tables', async () => {
  const migrationUrl = new URL('../../../../prisma/migrations/20261228150000_user_roles_and_module_permissions/migration.sql', import.meta.url);
  const sql = await readFile(migrationUrl, 'utf8');
  assert.match(sql, /ALTER TYPE "Role" RENAME TO "LegacyRole"/);
  assert.match(sql, /WHEN 'SUPER_ADMIN' THEN 'SUPER_ADMIN'::"Role"/);
  assert.match(sql, /ELSE 'USER'::"Role"/);
  assert.match(sql, /"chatEnabled" BOOLEAN NOT NULL DEFAULT false/);
  assert.match(sql, /"fileManagerEnabled" BOOLEAN NOT NULL DEFAULT false/);
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  assert.doesNotMatch(sql, /passwordHash|organizationId/i);
});

async function runMiddleware(middleware: (request: Request, response: Response, next: (error?: unknown) => void) => unknown, request: Request): Promise<unknown> {
  return new Promise((resolve) => {
    middleware(request, {} as Response, (error) => resolve(error));
  });
}

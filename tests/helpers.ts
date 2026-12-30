import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import bcrypt from 'bcryptjs';
import { config } from 'dotenv';
import type { User } from '@prisma/client';

config({ quiet: true });

/*
 * Integration tests write data, so they only ever run against TEST_DATABASE_URL and only when the
 * database name contains "test". DATABASE_URL is replaced before any application module loads.
 */
const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl || !new URL(testUrl).pathname.toLowerCase().includes('test')) {
  throw new Error('Set TEST_DATABASE_URL to a disposable database whose name contains "test".');
}
process.env.DATABASE_URL = testUrl;
process.env.NODE_ENV = 'test';
process.env.MAX_UPLOAD_MB = '1';
export const storageDirectory = await mkdtemp(join(tmpdir(), 'chat-files-test-'));
process.env.FILE_STORAGE_PATH = storageDirectory;

const { prisma } = await import('../src/config/database.js');
const { app } = await import('../src/app.js');
const { startRealtime } = await import('../src/modules/chat/chat.socket.js');
export { prisma };

export const password = 'correct-horse-battery';
const passwordHash = await bcrypt.hash(password, 4);
let baseUrl = '';
let organizationId = '';

export async function startTestServer() {
  // Test files share one database, so test:integration runs them one at a time (--test-concurrency=1).
  execSync('npx prisma migrate deploy', { env: process.env, stdio: 'pipe' });
  organizationId = (await prisma.organization.upsert({
    where: { slug: 'system' }, update: {}, create: { name: 'System', slug: 'system' },
  })).id;
  const server = createServer(app);
  const io = startRealtime(server);
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    baseUrl,
    async stop() {
      await io.close();
      await prisma.$disconnect();
      await rm(storageDirectory, { recursive: true, force: true });
    },
  };
}

export async function createUser(label: string, fields: Partial<User> = {}): Promise<User> {
  return prisma.user.create({
    data: {
      email: `${label.toLowerCase()}-${randomUUID()}@example.test`,
      displayName: label,
      passwordHash,
      organizationId,
      ...fields,
    },
  });
}

export interface ApiResult { status: number; body: any; headers: Headers; cookie: string | undefined } // eslint-disable-line @typescript-eslint/no-explicit-any

/** Checks the common response format. Returns the data of a success, or the whole body of an error. */
async function readJson(response: Response) {
  const body = await response.json();
  assert.equal(body.success, response.ok);
  return response.ok ? body.data : body;
}

export async function api(
  method: string,
  path: string,
  options: { token?: string; body?: unknown; form?: FormData; cookie?: string } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.cookie = options.cookie;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: options.form ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
  });
  const isJson = response.headers.get('content-type')?.includes('application/json');
  return {
    status: response.status,
    body: isJson ? await readJson(response) : await response.text(),
    headers: response.headers,
    cookie: response.headers.getSetCookie().find((value) => value.startsWith('refresh_token='))?.split(';')[0],
  };
}

export async function login(user: { email: string }, secret = password): Promise<ApiResult & { token: string }> {
  const result = await api('POST', '/api/auth/login', { body: { email: user.email, password: secret } });
  return { ...result, token: result.body.accessToken };
}

import { afterEach, describe, expect, test } from '@jest/globals';

jest.mock('dotenv', () => ({ config: jest.fn() }));

const original = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

async function loadEnv(changes: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  let env: typeof import('../../../src/config/env.js')['env'] | undefined;
  await jest.isolateModulesAsync(async () => {
    ({ env } = await import('../../../src/config/env.js'));
  });
  return env!;
}

describe('env', () => {
  test('applies defaults for optional settings', async () => {
    const env = await loadEnv({
      NODE_ENV: undefined, BACKEND_PORT: undefined, FRONTEND_URL: undefined, FILE_STORAGE_PATH: undefined, MAX_UPLOAD_MB: undefined,
    });
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      BACKEND_PORT: 4000,
      FRONTEND_URL: ['http://localhost:3000'],
      FILE_STORAGE_PATH: './uploads',
      MAX_UPLOAD_MB: 25,
    });
  });

  test('converts numeric settings', async () => {
    expect(await loadEnv({ BACKEND_PORT: '8080', MAX_UPLOAD_MB: '500' })).toMatchObject({ BACKEND_PORT: 8080, MAX_UPLOAD_MB: 500 });
  });

  test('accepts several frontend addresses separated by commas', async () => {
    const env = await loadEnv({ FRONTEND_URL: 'http://localhost:3000, http://192.168.1.15:3000' });
    expect(env.FRONTEND_URL).toEqual(['http://localhost:3000', 'http://192.168.1.15:3000']);
  });

  test('demo OTPs are off by default and refused in production', async () => {
    expect((await loadEnv({ DEMO_OTP: undefined })).DEMO_OTP).toBe(false);
    await expect(loadEnv({ DEMO_OTP: 'true', NODE_ENV: 'production' })).rejects.toThrow('DEMO_OTP');
  });

  test.each([
    ['FRONTEND_URL', 'http://localhost:3000,nope'],
    ['DATABASE_URL', undefined],
    ['DATABASE_URL', 'not a url'],
    ['JWT_ACCESS_SECRET', 'x'.repeat(31)],
    ['JWT_REFRESH_SECRET', undefined],
    ['NODE_ENV', 'staging'],
    ['BACKEND_PORT', '0'],
    ['MAX_UPLOAD_MB', '501'],
  ])('refuses to start when %s is %p', async (key, value) => {
    await expect(loadEnv({ [key]: value })).rejects.toThrow(key);
  });
});

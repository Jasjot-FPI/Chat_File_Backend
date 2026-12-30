import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { afterEach, describe, expect, test } from '@jest/globals';

const original = process.env.FILE_STORAGE_PATH!;
afterEach(() => { process.env.FILE_STORAGE_PATH = original; });

async function loadStorage(path: string) {
  process.env.FILE_STORAGE_PATH = path;
  let storage: typeof import('../../../src/config/storage.js') | undefined;
  await jest.isolateModulesAsync(async () => { storage = await import('../../../src/config/storage.js'); });
  return storage!;
}

describe('storage', () => {
  test('keeps an absolute path unchanged', async () => {
    const path = join(tmpdir(), 'anywhere');
    expect((await loadStorage(path)).storagePath).toBe(path);
  });

  test('resolves a relative path from the working directory', async () => {
    const { storagePath } = await loadStorage('./some-folder');
    expect(isAbsolute(storagePath)).toBe(true);
    expect(storagePath).toBe(resolve(process.cwd(), 'some-folder'));
  });

  test('creates nested folders and accepts one that already exists', async () => {
    const path = join(original, 'nested', 'storage');
    const { ensurePrivateStorage } = await loadStorage(path);
    await ensurePrivateStorage();
    await ensurePrivateStorage();
    expect((await stat(path)).isDirectory()).toBe(true);
  });
});

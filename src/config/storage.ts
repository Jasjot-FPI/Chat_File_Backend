import { mkdir } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { env } from './env.js';

export const storagePath = isAbsolute(env.FILE_STORAGE_PATH)
  ? env.FILE_STORAGE_PATH
  : resolve(process.cwd(), env.FILE_STORAGE_PATH);

export async function ensurePrivateStorage(): Promise<void> {
  await mkdir(storagePath, { recursive: true });
}

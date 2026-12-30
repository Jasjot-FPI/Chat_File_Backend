import { rm } from 'node:fs/promises';
import process from 'node:process';

export default async function globalTeardown() {
  await rm(process.env.JEST_STORAGE_PATH, { recursive: true, force: true });
}

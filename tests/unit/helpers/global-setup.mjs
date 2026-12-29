import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

/** Workers inherit this variable, so uploads made by tests never reach the real uploads folder. */
export default async function globalSetup() {
  process.env.JEST_STORAGE_PATH = await mkdtemp(join(tmpdir(), 'chat-files-jest-'));
}

import { randomUUID } from 'node:crypto';
import { copyFile, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Response } from 'express';
import { storagePath } from '../../config/storage.js';
import { HttpError } from '../../utils/http-error.js';
import { detectMimeType, normalizeItemName, signatureLength } from './file-types.js';

/** Stored files on disk. Used by the File Manager and by files sent in Chat. */

/** What receiveFile leaves behind: the original name, the random stored name and the size. */
export interface Upload { originalname: string; filename: string; size: number }

/** The name to show and the type found in the content. The type sent by the browser is not trusted. */
export async function describeUpload(upload: Upload): Promise<{ name: string; mimeType: string }> {
  const name = normalizeItemName(upload.originalname);
  return { name, mimeType: detectMimeType(name, await readHead(upload.filename)) };
}

async function readHead(storageKey: string): Promise<Buffer> {
  const handle = await open(join(storagePath, storageKey), 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(signatureLength), 0, signatureLength, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** No database row points to the file, so a leftover is unreachable; log it for cleanup. */
export async function removeStoredFile(storageKey: string): Promise<void> {
  try {
    await unlink(join(storagePath, storageKey));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Stored file could not be removed', { storageKey });
  }
}

/** Returns the storage key of the copy. */
export async function copyStoredFile(storageKey: string): Promise<string> {
  const copy = randomUUID();
  await copyFile(join(storagePath, storageKey), join(storagePath, copy));
  return copy;
}

export async function sendStoredFile(
  response: Response,
  file: { name: string; mimeType: string; storageKey: string },
  disposition: 'inline' | 'attachment',
): Promise<void> {
  const encodedName = encodeURIComponent(file.name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
  response.set({
    'Content-Type': file.mimeType,
    'Content-Disposition': `${disposition}; filename*=UTF-8''${encodedName}`,
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  await new Promise<void>((resolve, reject) => {
    response.sendFile(file.storageKey, { root: storagePath, cacheControl: false }, (error?: NodeJS.ErrnoException) => {
      // Once streaming has started, an error means the client went away.
      if (!error || response.headersSent) resolve();
      else {
        // Otherwise the JSON error would be labelled with the type of the missing file.
        response.removeHeader('Content-Type');
        response.removeHeader('Content-Disposition');
        reject(new HttpError(404, 'FILE_CONTENT_MISSING', 'The stored file is no longer available.'));
      }
    });
  });
}

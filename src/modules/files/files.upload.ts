import { randomUUID } from 'node:crypto';
import multer from 'multer';
import { env } from '../../config/env.js';
import { storagePath } from '../../config/storage.js';

/** Reads one file from the form field "file" and writes it to the private storage folder. */
export const receiveFile = multer({
  // Files are stored under a random name with no extension; the original name lives only in the database.
  storage: multer.diskStorage({ destination: storagePath, filename: (_request, _file, done) => done(null, randomUUID()) }),
  defParamCharset: 'utf8',
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 0 },
}).single('file');

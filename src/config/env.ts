import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env') });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  BACKEND_PORT: z.coerce.number().int().positive().default(4000),
  // One or more addresses the frontend is opened from, separated by commas.
  FRONTEND_URL: z.string().default('http://localhost:3000')
    .transform((value) => value.split(',').map((url) => url.trim()))
    .pipe(z.array(z.url())),
  DATABASE_URL: z.url(),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  FILE_STORAGE_PATH: z.string().default('./uploads'),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(500).default(25),
  // Demo only: shows the password reset OTP on the page, so anyone who knows a user's number can reset that password.
  DEMO_OTP: z.stringbool().default(false),
}).refine((value) => !(value.DEMO_OTP && value.NODE_ENV === 'production'), {
  path: ['DEMO_OTP'],
  message: 'DEMO_OTP cannot be used in production.',
});

export const env = envSchema.parse(process.env);

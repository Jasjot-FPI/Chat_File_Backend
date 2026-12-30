import { z } from 'zod';

/** For passwords that are being set. Signing in accepts any length, so older passwords keep working. */
export const newPasswordSchema = z.string().min(5).max(200);

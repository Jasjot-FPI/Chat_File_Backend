import { z } from 'zod';
import { emailSchema } from '../../validators/email.js';

export const loginRequest = {
  body: z.object({
    email: emailSchema,
    password: z.string().min(1).max(200),
  }).strict(),
};

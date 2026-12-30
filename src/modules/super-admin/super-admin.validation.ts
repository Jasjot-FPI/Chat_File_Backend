import { z } from 'zod';
import { emailSchema } from '../../validators/email.js';
import { newPasswordSchema } from '../../validators/password.js';
import { optionalPhoneSchema } from '../../validators/phone.js';

const displayName = z.string().trim().min(2).max(100);
const params = z.object({ userId: z.uuid() });

export const listUsersRequest = {
  query: z.object({ search: z.string().trim().max(100).optional() }).strict(),
};

export const createUserRequest = {
  body: z.object({
    displayName,
    email: emailSchema,
    phone: optionalPhoneSchema,
    password: newPasswordSchema,
    chatEnabled: z.boolean().optional().default(false),
    fileManagerEnabled: z.boolean().optional().default(false),
  }).strict(),
};

export const updateUserRequest = {
  params,
  body: z.object({
    displayName: displayName.optional(),
    email: emailSchema.optional(),
    phone: optionalPhoneSchema,
    chatEnabled: z.boolean().optional(),
    fileManagerEnabled: z.boolean().optional(),
    isActive: z.boolean().optional(),
  }).strict().refine((value) => Object.keys(value).length > 0, {
    message: 'At least one user field must be supplied.',
  }),
};

export const resetPasswordRequest = { params, body: z.object({ password: newPasswordSchema }).strict() };

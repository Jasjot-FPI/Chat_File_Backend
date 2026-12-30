import { z } from 'zod';
import { emailSchema } from '../../validators/email.js';
import { newPasswordSchema } from '../../validators/password.js';
import { phoneSchema } from '../../validators/phone.js';

export const loginRequest = {
  body: z.object({
    email: emailSchema,
    password: z.string().min(1).max(200),
  }).strict(),
};

export const forgotPasswordRequest = { body: z.object({ phone: phoneSchema }).strict() };

export const verifyOtpRequest = {
  body: z.object({ phone: phoneSchema, otp: z.string().trim().regex(/^\d{6}$/, 'The OTP has 6 digits.') }).strict(),
};

export const resetPasswordRequest = {
  body: z.object({ token: z.string().min(1).max(2000), password: newPasswordSchema }).strict(),
};

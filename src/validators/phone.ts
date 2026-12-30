import { z } from 'zod';

/** Stored as +<country code><number>. Ten digits without a country code are taken as an Indian mobile number. */
export const phoneSchema = z.string()
  .transform((value) => value.replace(/[\s()-]/g, ''))
  .transform((value) => (/^[6-9]\d{9}$/.test(value) ? `+91${value}` : value))
  .pipe(z.string().regex(/^\+[1-9]\d{7,14}$/, 'Enter a 10-digit mobile number, or include the country code, such as +91.'));

/** For forms where the number may be left empty, which removes it. */
export const optionalPhoneSchema = z.preprocess(
  (value) => (typeof value === 'string' && !value.trim() ? null : value),
  phoneSchema.nullable(),
).optional();

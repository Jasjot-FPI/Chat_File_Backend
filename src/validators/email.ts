import { z } from 'zod';

/** Trims and lower-cases before the format check, so surrounding spaces are not an error. */
export const emailSchema = z.string().trim().toLowerCase().pipe(z.email());

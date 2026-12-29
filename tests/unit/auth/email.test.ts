import { expect, test } from '@jest/globals';
import { emailSchema } from '../../../src/validators/email.js';

test('trims and lower-cases before checking the format', () => {
  expect(emailSchema.parse('  Member@Example.test ')).toBe('member@example.test');
});

test.each(['', '   ', 'nope', 'a b@example.test', 42, undefined])('refuses %p', (value) => {
  expect(emailSchema.safeParse(value).success).toBe(false);
});

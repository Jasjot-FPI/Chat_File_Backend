import { randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { env } from '../../config/env.js';
import { HttpError } from '../../utils/http-error.js';
import {
  createPasswordResetToken, hashResetCode, readPasswordResetUserId, verifyPasswordResetToken,
} from '../../utils/tokens.js';
import { countResetAttempt, deleteResetCode, findResettableUser, replacePassword, saveResetCode } from './auth.model.js';

const codeLifetimeMs = 5 * 60 * 1000;

/**
 * Creates a one-time code. No SMS provider is connected yet, so the code is returned for the page to show,
 * and only in demo mode. When a provider is added, send the code here instead, and give the same answer
 * for unknown numbers so that this cannot be used to find out who has an account.
 */
export async function requestResetCode(phone: string): Promise<string> {
  if (!env.DEMO_OTP) {
    throw new HttpError(503, 'SMS_UNAVAILABLE', 'Password reset by SMS is not available. Please contact your administrator.');
  }
  const user = await findResettableUser({ phone });
  if (!user) throw new HttpError(404, 'USER_NOT_FOUND', 'No active user account has this mobile number.');

  const code = String(randomInt(1_000_000)).padStart(6, '0');
  await saveResetCode(user.id, hashResetCode(user.id, code), new Date(Date.now() + codeLifetimeMs));
  return code;
}

/** Exchanges a correct code, once, for a token that allows choosing a new password. */
export async function verifyResetCode(phone: string, code: string): Promise<string> {
  const invalid = () => new HttpError(400, 'INVALID_OTP', 'This OTP is incorrect or has expired.');
  const user = await findResettableUser({ phone });
  if (!user) throw invalid();
  // Counted before the code is compared, so simultaneous guesses cannot exceed the limit.
  if (!await countResetAttempt(user.id, new Date())) throw invalid();
  if (!await deleteResetCode(user.id, hashResetCode(user.id, code))) throw invalid();
  return createPasswordResetToken(user);
}

/** Sets the new password and signs the user out everywhere. */
export async function resetPassword(token: string, password: string): Promise<void> {
  const invalid = () => new HttpError(400, 'INVALID_RESET_TOKEN', 'This took too long or was already used. Please request a new OTP.');
  const id = readPasswordResetUserId(token);
  const user = id ? await findResettableUser({ id }) : null;
  if (!user || !verifyPasswordResetToken(token, user)) throw invalid();

  const passwordHash = await bcrypt.hash(password, 12);
  if (!await replacePassword(user, passwordHash)) throw invalid();
}

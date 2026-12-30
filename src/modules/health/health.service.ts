import { HttpError } from '../../utils/http-error.js';
import { pingDatabase } from './health.model.js';

export async function getHealth() {
  try {
    await pingDatabase();
  } catch {
    // The cause can contain connection details, so it is not passed on.
    throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'The database is not available.');
  }
  return { status: 'ok', server: 'running', database: 'connected' };
}

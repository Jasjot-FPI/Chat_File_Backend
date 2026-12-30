import type { AuthenticatedPrincipal } from './auth.js';

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedPrincipal;
      /** Set by validate(); read it with getValidated(). */
      validated?: { params?: unknown; query?: unknown; body?: unknown };
    }
    interface Response {
      /** Sends { success: true, data }. The status is 200 unless given. */
      success(data: unknown, status?: number): void;
    }
  }
}

export {};

import type { AuthenticatedPrincipal } from './auth.js';

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedPrincipal;
    }
  }
}

export {};

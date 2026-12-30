import { Role } from '@prisma/client';
import type { AuthenticatedPrincipal } from '../types/auth.js';

export type ProtectedModule = 'CHAT' | 'FILE_MANAGER';

type ModuleAccount = Pick<AuthenticatedPrincipal, 'role'> & Partial<Pick<AuthenticatedPrincipal, 'chatEnabled' | 'fileManagerEnabled'>>;

/** The Super Admin always has every module; other users need it enabled. */
export function hasModule(user: ModuleAccount, module: ProtectedModule): boolean {
  if (user.role === Role.SUPER_ADMIN) return true;
  return Boolean(module === 'CHAT' ? user.chatEnabled : user.fileManagerEnabled);
}

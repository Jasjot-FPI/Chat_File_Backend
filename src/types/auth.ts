import type { Role } from '@prisma/client';

export interface AuthenticatedPrincipal {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  isActive: boolean;
  chatEnabled: boolean;
  fileManagerEnabled: boolean;
}

export type PublicUser = AuthenticatedPrincipal;

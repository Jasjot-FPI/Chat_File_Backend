import { HttpError } from '../../utils/http-error.js';
import { findWorkspace } from './workspace.model.js';

let workspaceId: string | undefined;

/**
 * Chat and files live in one shared workspace, stored as the legacy "System" organization.
 * Users keep their original organizationId, so never derive the workspace from the user row.
 */
export async function getWorkspaceId(): Promise<string> {
  if (workspaceId) return workspaceId;
  const organization = await findWorkspace();
  if (!organization) {
    throw new HttpError(409, 'SYSTEM_ORGANIZATION_MISSING', 'The System organization is not initialized.');
  }
  workspaceId = organization.id;
  return workspaceId;
}

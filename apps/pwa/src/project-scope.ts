/** User-facing Project/Group creation backed by the managed Workspace API. */

import { createManagedWorkspace, type WorkspaceView } from './api'

/**
 * Create a project/group scope. The backend still stores this as a managed
 * Workspace; the PWA keeps the internal term out of user-facing copy.
 */
export async function createProject(name: string): Promise<WorkspaceView> {
  return await createManagedWorkspace({ name: name.trim() })
}

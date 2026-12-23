/** Workspace derivation helpers shared by storage, services and migration dry-run. */

import type { Topic, Workspace } from './domain.js'

export const LEGACY_WORKSPACE_ID_PREFIX = 'workspace-legacy-'
export const LEGACY_WORKSPACE_OWNER_ID = 'local-owner'

/** Deterministic Workspace id derived from one legacy Topic row. */
export function legacyWorkspaceIdForTopic(topicId: string): string {
  return `${LEGACY_WORKSPACE_ID_PREFIX}${topicId}`
}

/**
 * Derive a virtual Workspace from a legacy Topic. No host directory or shared
 * folder is guessed; operators can attach a root explicitly after migration.
 */
export function deriveWorkspaceFromTopic(topic: Pick<Topic, 'id' | 'title' | 'defaultAgentId' | 'createdAt' | 'updatedAt'>): Workspace {
  return {
    id: legacyWorkspaceIdForTopic(topic.id),
    name: topic.title,
    ownerPrincipalId: LEGACY_WORKSPACE_OWNER_ID,
    ...(topic.defaultAgentId === undefined ? {} : { defaultAgentId: topic.defaultAgentId }),
    status: 'active',
    createdAt: topic.createdAt,
    updatedAt: topic.updatedAt,
  }
}

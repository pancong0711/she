/** Resolve the hard Workspace for one connector conversation. */

import type { ConversationRoute, Workspace } from '@she/core'
import { TopicManagementError } from '@she/control'
import type { ConnectorInstanceView } from '@she/protocol'

export type ConnectorWorkspaceResolutionSource =
  | 'route'
  | 'route-topic'
  | 'connector-default'
  | 'team-topic'
  | 'connector-auto-default'

export interface ConnectorWorkspaceResolutionDeps {
  readonly getWorkspace: (workspaceId: string) => Promise<Pick<Workspace, 'id' | 'status'> | undefined> | Pick<Workspace, 'id' | 'status'> | undefined
  readonly ensureConnectorDefault: (input: {
    readonly connectorId: string
    readonly connectorLabel?: string
    readonly defaultAgentId?: string
    readonly scopeKey?: string
  }) => Promise<Pick<Workspace, 'id'>> | Pick<Workspace, 'id'>
  readonly resolveWorkspaceIdForTopicId: (topicId: string) => Promise<string | undefined> | string | undefined
  readonly getGroupTopicId?: (groupId: string) => Promise<string | undefined> | string | undefined
}

export interface ConnectorWorkspaceResolutionInput {
  readonly connector: Pick<ConnectorInstanceView, 'id' | 'label' | 'defaultWorkspaceId' | 'groupId'>
  readonly agentId?: string
  readonly route?: Pick<ConversationRoute, 'workspaceId' | 'topicId'>
  /** Isolate auto-created default Workspaces (user connectors pass principal scope). */
  readonly fallbackScopeKey?: string
}

export interface ConnectorWorkspaceResolution {
  readonly workspaceId: string
  readonly source: ConnectorWorkspaceResolutionSource
}

/**
 * Resolve the Workspace used by one external connector conversation.
 *
 * Order is deliberately deterministic:
 * 1. Existing ConversationRoute workspace (hard scope survives Agent changes).
 * 2. Existing ConversationRoute Topic label (legacy workspace derivation).
 * 3. Explicit Connector default Workspace.
 * 4. Legacy TeamGroup Topic label.
 * 5. Deterministic per-Connector virtual default Workspace.
 *
 * A connector's first inbound message therefore never deadlocks waiting for a
 * ConversationRoute that is only written after a successful message submit.
 */
export async function resolveConnectorWorkspace(
  input: ConnectorWorkspaceResolutionInput,
  deps: ConnectorWorkspaceResolutionDeps,
): Promise<ConnectorWorkspaceResolution> {
  const routeWorkspaceId = input.route?.workspaceId?.trim()
  if (routeWorkspaceId !== undefined && routeWorkspaceId !== '') {
    return { workspaceId: routeWorkspaceId, source: 'route' }
  }

  const routeTopicId = input.route?.topicId?.trim()
  if (routeTopicId !== undefined && routeTopicId !== '') {
    const derived = (await deps.resolveWorkspaceIdForTopicId(routeTopicId))?.trim()
    if (derived !== undefined && derived !== '') {
      return { workspaceId: derived, source: 'route-topic' }
    }
  }

  const explicitConnectorWorkspaceId = input.connector.defaultWorkspaceId?.trim()
  if (explicitConnectorWorkspaceId !== undefined && explicitConnectorWorkspaceId !== '') {
    const workspace = await deps.getWorkspace(explicitConnectorWorkspaceId)
    if (workspace === undefined) {
      throw new TopicManagementError(
        'not_found',
        `connector ${input.connector.id} default Workspace not found: ${explicitConnectorWorkspaceId}`,
      )
    }
    if (workspace.status !== 'active') {
      throw new TopicManagementError(
        'conflict',
        `connector ${input.connector.id} default Workspace is not active: ${explicitConnectorWorkspaceId}`,
      )
    }
    return { workspaceId: workspace.id, source: 'connector-default' }
  }

  const groupId = input.connector.groupId?.trim()
  if (groupId !== undefined && groupId !== '' && deps.getGroupTopicId !== undefined) {
    const teamTopicId = (await deps.getGroupTopicId(groupId))?.trim()
    if (teamTopicId !== undefined && teamTopicId !== '') {
      const derived = (await deps.resolveWorkspaceIdForTopicId(teamTopicId))?.trim()
      if (derived !== undefined && derived !== '') {
        return { workspaceId: derived, source: 'team-topic' }
      }
    }
  }

  const fallback = await deps.ensureConnectorDefault({
    connectorId: input.connector.id,
    connectorLabel: input.connector.label,
    ...(input.fallbackScopeKey === undefined || input.fallbackScopeKey.trim() === ''
      ? {}
      : { scopeKey: input.fallbackScopeKey.trim() }),
    ...(input.agentId === undefined || input.agentId.trim() === ''
      ? {}
      : { defaultAgentId: input.agentId.trim() }),
  })
  return { workspaceId: fallback.id, source: 'connector-auto-default' }
}

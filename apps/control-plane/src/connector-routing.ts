/** Connector-scoped Agent binding resolution for gateway.v1 inbound events. */

import { TopicManagementError } from '@she/control'
import { isAgentCoordinatorCapable, isAgentEntryCapable, type AgentInstanceView, type ConnectorInstanceView, type ConnectorRegistryView } from '@she/protocol'

export interface ConnectorAgentRoute {
  readonly agentId: string
  readonly connectorId: string
  readonly groupId?: string
  readonly routeId: string
  /** Connector-level default preset for new sessions. */
  readonly agentPreset?: string
}

export type ConnectorAgentLookup = (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined

/**
 * Resolve the dedicated Secretary Agent bound to one connector.
 *
 * A connector-scoped message must never fall back to a global default or a
 * host agent. Missing/invalid bindings are configuration errors.
 */
export async function resolveConnectorAgentRoute(
  registry: ConnectorRegistryView,
  connectorId: string,
  getAgent: ConnectorAgentLookup,
): Promise<ConnectorAgentRoute> {
  const id = connectorId.trim()
  if (id === '') throw new TopicManagementError('invalid_request', 'connectorId must not be empty')
  const connector = registry.connectors.find(item => item.id === id)
  if (connector === undefined) throw new TopicManagementError('not_found', `connector not found: ${id}`)
  if (!connector.enabled) throw new TopicManagementError('conflict', `connector is disabled: ${id}`)
  const agentId = connector.defaultAgentId?.trim() || connector.agentId?.trim() || ''
  if (agentId === '') {
    throw new TopicManagementError(
      'conflict',
      `connector ${id} has no default Agent. 请在 SHE Gateway 中为这个机器人配置 Group 和默认 Agent 后再发送消息。`,
    )
  }
  const agent = await getAgent(agentId)
  if (agent === undefined) throw new TopicManagementError('not_found', `connector ${id} is bound to an unknown Agent: ${agentId}。请重新绑定一个已注册的 sandbox Agent。`)
  if (!agent.enabled) throw new TopicManagementError('conflict', `connector ${id} is bound to an unavailable Agent: ${agentId}。请检查 sandbox/Agent 健康状态后再试。`)
  if (!isAgentEntryCapable(agent)) {
    throw new TopicManagementError('conflict', `connector ${id} target Agent cannot be a conversation entry: ${agentId}`)
  }
  return {
    agentId,
    connectorId: id,
    ...(connector.groupId === undefined ? {} : { groupId: connector.groupId }),
    ...(connector.agentPreset === undefined ? {} : { agentPreset: connector.agentPreset }),
    routeId: `connector:${id}`,
  }
}

/** Enforce the optional single-user owner binding for Gateway management commands. */
export function assertConnectorOwnerAllowed(connector: ConnectorInstanceView, actorId: string): void {
  const ownerActorId = connector.ownerActorId?.trim() || connector.ownerPlatformUserId?.trim()
  if (ownerActorId === undefined || ownerActorId === '') return
  if (ownerActorId !== actorId.trim()) {
    throw new TopicManagementError('forbidden', `actor ${actorId} is not allowed to manage connector ${connector.id}`)
  }
}

/**
 * Agent binding is fixed when the connector is created.
 *
 * Adding an explicit rebind/migration workflow is intentionally deferred. A
 * legacy connector without agentId may be bound once; after that any attempt
 * to change or clear the binding through the normal registry update path fails.
 */
export function assertConnectorAgentBindingsImmutable(
  current: ConnectorRegistryView,
  next: ConnectorRegistryView,
): void {
  const currentById = new Map(current.connectors.map(connector => [connector.id, connector]))
  for (const connector of next.connectors) {
    const previous = currentById.get(connector.id)
    if (previous === undefined) continue
    const previousAgentId = previous.defaultAgentId?.trim() || previous.agentId?.trim() || ''
    const nextAgentId = connector.defaultAgentId?.trim() || connector.agentId?.trim() || ''
    if (previousAgentId !== '' && nextAgentId !== previousAgentId) {
      throw new TopicManagementError(
        'conflict',
        `connector ${connector.id} Agent binding is fixed at creation (${previousAgentId}). 暂不支持通过普通编辑切换 Agent；如需更换请后续使用独立迁移流程。`,
      )
    }
  }
}


/**
 * Choose the connector default Agent as an owner-conversation fallback when a
 * previously `/connect`-selected Agent was deleted or became unavailable.
 * Returns `undefined` when no safe fallback exists so callers can surface an
 * actionable `/connect` hint instead of silently routing elsewhere.
 */
export function resolveOwnerEntryAgentFallback(input: {
  readonly selectedAgentId: string
  readonly defaultAgentId?: string
  readonly teamCoordinatorMode: boolean
  readonly fallbackAgent?: Pick<AgentInstanceView, 'enabled' | 'agentRole' | 'capabilityProfile'>
  readonly fallbackExclusive: boolean
}): string | undefined {
  const fallbackAgentId = input.defaultAgentId?.trim() ?? ''
  if (fallbackAgentId === '' || fallbackAgentId === input.selectedAgentId) return undefined
  const fallback = input.fallbackAgent
  if (fallback === undefined || !fallback.enabled || input.fallbackExclusive) return undefined
  const allowed = input.teamCoordinatorMode
    ? isAgentCoordinatorCapable(fallback)
    : isAgentEntryCapable(fallback)
  return allowed ? fallbackAgentId : undefined
}

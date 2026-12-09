/** Connector-scoped Agent binding resolution for gateway.v1 inbound events. */

import { TopicManagementError } from '@she/control'
import type { AgentInstanceView, ConnectorInstanceView, ConnectorRegistryView } from '@she/protocol'

export interface ConnectorAgentRoute {
  readonly agentId: string
  readonly connectorId: string
  readonly groupId?: string
  readonly routeId: string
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
  if (agent === undefined) {
    throw new TopicManagementError('not_found', `connector ${id} is bound to an unknown Agent: ${agentId}。请重新绑定一个已注册的 sandbox Agent。`)
  }
  if (!agent.enabled) {
    throw new TopicManagementError('conflict', `connector ${id} is bound to an unavailable Agent: ${agentId}。请检查 sandbox/Agent 健康状态后再试。`)
  }
  return {
    agentId,
    connectorId: id,
    ...(connector.groupId === undefined ? {} : { groupId: connector.groupId }),
    routeId: `connector:${id}`,
  }
}


/** Enforce the optional single-user owner binding for Gateway management commands. */
export function assertConnectorOwnerAllowed(connector: ConnectorInstanceView, actorId: string): void {
  const ownerActorId = connector.ownerActorId?.trim()
  if (ownerActorId === undefined || ownerActorId === '') return
  if (ownerActorId !== actorId.trim()) {
    throw new TopicManagementError('forbidden', `actor ${actorId} is not allowed to manage connector ${connector.id}`)
  }
}

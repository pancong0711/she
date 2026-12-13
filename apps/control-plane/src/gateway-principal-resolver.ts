/** Resolve owner/user gateway principals from connector + platform actor identity. */

import type { AgentInstanceView, ConnectorInstanceView } from '@she/protocol'
import { TopicManagementError } from '@she/control'
import type { UserAgentGrantService } from './user-agent-grant-service.js'

export type GatewayPrincipalKind = 'owner' | 'user'

export interface GatewayAccessContext {
  readonly kind: GatewayPrincipalKind
  readonly principalId: string
  readonly connectorId: string
  /** Present for external user principals. */
  readonly boundAgentId?: string
  readonly grantId?: string
}

export interface GatewayPrincipalResolverDeps {
  readonly getConnector: (connectorId: string) => ConnectorInstanceView | undefined
  readonly grants: Pick<UserAgentGrantService, 'resolveUserAccess'>
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
}

export class GatewayPrincipalResolver {
  constructor(private readonly deps: GatewayPrincipalResolverDeps) {}

  async resolve(input: { readonly connectorId: string; readonly actorId: string }): Promise<GatewayAccessContext> {
    const connectorId = input.connectorId.trim()
    const actorId = input.actorId.trim()
    if (connectorId === '') throw new TopicManagementError('invalid_request', 'connectorId is required')
    if (actorId === '') throw new TopicManagementError('invalid_request', 'actor.id is required')
    const connector = this.deps.getConnector(connectorId)
    if (connector === undefined) throw new TopicManagementError('not_found', `connector not found: ${connectorId}`)
    if (!connector.enabled) throw new TopicManagementError('conflict', `connector is disabled: ${connectorId}`)

    // Bot credentials do not establish a human role. The explicitly configured
    // owner platform id is the only path to owner gateway privileges.
    if (connector.ownerPlatformUserId !== undefined && connector.ownerPlatformUserId === actorId) {
      return { kind: 'owner', principalId: actorId, connectorId }
    }

    if (connector.allowUserAccess !== true) {
      throw new TopicManagementError('forbidden', `actor ${actorId} is not the owner of connector ${connectorId} and user access is disabled`)
    }
    const grant = await this.deps.grants.resolveUserAccess(actorId, connectorId)
    if (grant === undefined) {
      throw new TopicManagementError('forbidden', `no active UserAgentGrant for actor ${actorId} on connector ${connectorId}`)
    }
    const agent = await this.deps.getAgent(grant.agentId)
    if (agent === undefined || !agent.enabled) {
      throw new TopicManagementError('conflict', `user-bound Agent is unavailable: ${grant.agentId}`)
    }
    if (agent.capabilityProfile !== undefined) {
      if (!agent.capabilityProfile.canBeEntry) {
        throw new TopicManagementError('conflict', `user-bound Agent is not entry-capable: ${grant.agentId}`)
      }
      if (agent.capabilityProfile.canCoordinate || agent.capabilityProfile.teamTools !== 'none') {
        throw new TopicManagementError('conflict', `user-bound Agent has team coordination capability: ${grant.agentId}`)
      }
    }
    return {
      kind: 'user',
      principalId: actorId,
      connectorId,
      boundAgentId: grant.agentId,
      grantId: grant.grantId,
    }
  }
}

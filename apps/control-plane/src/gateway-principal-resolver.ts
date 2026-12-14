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

    // Simplified connector profiles are explicit and fail closed. Bot
    // credentials prove channel control, not the inbound sender's role.
    if (connector.accessRole === 'owner') {
      if (connector.ownerPlatformUserId === undefined || connector.ownerPlatformUserId.trim() === '') {
        throw new TopicManagementError('conflict', `owner connector ${connectorId} has no ownerPlatformUserId`)
      }
      if (connector.ownerPlatformUserId === actorId) {
        return { kind: 'owner', principalId: actorId, connectorId }
      }
      throw new TopicManagementError(
        'forbidden',
        `当前平台用户 ${actorId} 不是 Connector ${connectorId} 的 owner；此 Connector 仅允许 owner 使用。`,
      )
    }

    if (connector.accessRole === 'user') {
      if (connector.accessMode === 'allowlist') {
        const allowed = connector.allowedPlatformUserIds ?? []
        if (!allowed.includes(actorId)) {
          throw new TopicManagementError(
            'forbidden',
            `当前平台用户 ${actorId} 不在 Connector ${connectorId} 的用户访问名单中。`,
          )
        }
      } else if (connector.accessMode !== 'open') {
        throw new TopicManagementError('conflict', `user connector ${connectorId} has no valid accessMode`)
      }
      const agentId = connector.defaultAgentId?.trim() || connector.agentId?.trim() || ''
      if (agentId === '') {
        throw new TopicManagementError('conflict', `user connector ${connectorId} has no default Agent`)
      }
      await this.assertUserAgent(agentId)
      return {
        kind: 'user',
        principalId: actorId,
        connectorId,
        boundAgentId: agentId,
      }
    }

    // Legacy shared-bot compatibility: owner id plus UserAgentGrant for other
    // actors. New UI writes accessRole/accessMode instead.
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
    await this.assertUserAgent(grant.agentId)
    return {
      kind: 'user',
      principalId: actorId,
      connectorId,
      boundAgentId: grant.agentId,
      grantId: grant.grantId,
    }
  }

  private async assertUserAgent(agentId: string): Promise<void> {
    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined || !agent.enabled) {
      throw new TopicManagementError('conflict', `user-bound Agent is unavailable: ${agentId}`)
    }
    if (agent.capabilityProfile !== undefined) {
      if (!agent.capabilityProfile.canBeEntry) {
        throw new TopicManagementError('conflict', `user-bound Agent is not entry-capable: ${agentId}`)
      }
      if (agent.capabilityProfile.canCoordinate
        || agent.capabilityProfile.teamTools === 'full'
        || agent.capabilityProfile.teamToolsPolicy === 'coordinator') {
        throw new TopicManagementError('conflict', `user-bound Agent has coordinator capability: ${agentId}`)
      }
      return
    }
    if (agent.agentRole !== undefined && agent.agentRole !== 'worker') {
      throw new TopicManagementError('conflict', `user-bound Agent must be a Worker Agent: ${agentId}`)
    }
  }
}

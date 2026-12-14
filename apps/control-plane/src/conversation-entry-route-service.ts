/** SHE-owned conversation entry routing across connectors and agents. */

import { hasEffectiveCoordinatorCapability, type AgentInstanceView, type ConversationEntryRouteModeView, type ConversationEntryRouteView } from '@she/protocol'
import type { Clock, ConversationEntryRoute, ConversationEntryRouteRepository, IdGenerator } from '@she/core'
import { TopicManagementError } from '@she/control'

export interface ConversationEntryRouteServiceDeps {
  readonly routes: ConversationEntryRouteRepository
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  /** Whether this connector principal is the configured owner. */
  readonly isOwnerPrincipal?: (connectorId: string, principalId: string) => Promise<boolean> | boolean
  /** Whether an Agent is exclusively occupied by an external user. */
  readonly isAgentExclusive?: (agentId: string, connectorId: string) => Promise<boolean> | boolean
  /** Optional owner-managed access grant check for non-owner conversation routes. */
  readonly authorizeUserAgent?: (input: {
    readonly principalId: string
    readonly agentId: string
    readonly connectorId: string
    readonly mode: ConversationEntryRouteModeView
  }) => Promise<{ readonly allowed: boolean; readonly reason: string }> | { readonly allowed: boolean; readonly reason: string }
  /** Optional Topic existence/status validation when a route already has a Topic. */
  readonly getTopic?: (topicId: string) => Promise<{ readonly id: string; readonly status: string } | undefined> | { readonly id: string; readonly status: string } | undefined
  /** TeamCoordinator mode is only valid when the target is the connector Team's active coordinator. */
  readonly assertTeamCoordinator?: (connectorId: string, agentId: string) => Promise<void> | void
}

function requiredText(value: string | undefined, field: string, max = 300): string {
  const text = value?.trim() ?? ''
  if (text === '') throw new TopicManagementError('invalid_request', `${field} must not be empty`)
  if (text.length > max) throw new TopicManagementError('invalid_request', `${field} is too long`)
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new TopicManagementError('invalid_request', `${field} must not contain control characters`)
  return text
}

function routeView(route: ConversationEntryRoute): ConversationEntryRouteView {
  return {
    id: route.id,
    schema: 1,
    connectorId: route.connectorId,
    platformUserId: route.platformUserId,
    conversationId: route.conversationId,
    entryAgentId: route.entryAgentId,
    mode: route.mode,
    ...(route.topicId === undefined ? {} : { topicId: route.topicId }),
    createdAt: route.createdAt,
    updatedAt: route.updatedAt,
  }
}

export class ConversationEntryRouteService {
  constructor(private readonly deps: ConversationEntryRouteServiceDeps) {}

  async list(connectorId?: string): Promise<readonly ConversationEntryRouteView[]> {
    const rows = connectorId === undefined || connectorId.trim() === ''
      ? await this.deps.routes.listAll()
      : await this.deps.routes.listByConnector(connectorId.trim())
    return rows.map(routeView)
  }

  async get(id: string): Promise<ConversationEntryRouteView | undefined> {
    const route = await this.deps.routes.get(requiredText(id, 'routeId'))
    return route === undefined ? undefined : routeView(route)
  }

  async find(connectorId: string, platformUserId: string, conversationId: string): Promise<ConversationEntryRouteView | undefined> {
    const route = await this.deps.routes.find(
      requiredText(connectorId, 'connectorId'),
      requiredText(platformUserId, 'platformUserId'),
      requiredText(conversationId, 'conversationId'),
    )
    return route === undefined ? undefined : routeView(route)
  }

  async upsert(input: {
    readonly connectorId: string
    readonly platformUserId: string
    readonly conversationId: string
    readonly entryAgentId: string
    readonly mode?: ConversationEntryRouteModeView
    readonly topicId?: string
  }): Promise<ConversationEntryRouteView> {
    const connectorId = requiredText(input.connectorId, 'connectorId')
    const platformUserId = requiredText(input.platformUserId, 'platformUserId')
    const conversationId = requiredText(input.conversationId, 'conversationId')
    const entryAgentId = requiredText(input.entryAgentId, 'entryAgentId')
    const mode = input.mode ?? 'direct'
    await this.validateTarget(entryAgentId, mode)
    if (mode === 'team-coordinator') await this.deps.assertTeamCoordinator?.(connectorId, entryAgentId)
    await this.authorize(connectorId, platformUserId, entryAgentId, mode)
    await this.assertNotExclusiveOwnerTarget(connectorId, platformUserId, entryAgentId)
    if (input.topicId !== undefined) await this.validateTopic(input.topicId)
    const current = await this.deps.routes.find(connectorId, platformUserId, conversationId)
    const now = this.deps.clock.now()
    const route: ConversationEntryRoute = current === undefined
      ? {
          id: this.deps.ids.next('conversation-route'),
          schema: 1,
          connectorId,
          platformUserId,
          conversationId,
          entryAgentId,
          mode,
          ...(input.topicId === undefined ? {} : { topicId: input.topicId }),
          createdAt: now,
          updatedAt: now,
        }
      : {
          ...current,
          entryAgentId,
          mode,
          ...(input.topicId === undefined ? {} : { topicId: input.topicId }),
          updatedAt: now,
        }
    await this.deps.routes.save(route)
    return routeView(route)
  }

  async update(id: string, input: {
    readonly entryAgentId?: string
    readonly mode?: ConversationEntryRouteModeView
    readonly topicId?: string | null
  }): Promise<ConversationEntryRouteView> {
    const current = await this.deps.routes.get(requiredText(id, 'routeId'))
    if (current === undefined) throw new TopicManagementError('not_found', `conversation route not found: ${id}`)
    if (input.entryAgentId === undefined && input.mode === undefined && input.topicId === undefined) {
      throw new TopicManagementError('invalid_request', 'at least one route field is required')
    }
    const entryAgentId = input.entryAgentId === undefined ? current.entryAgentId : requiredText(input.entryAgentId, 'entryAgentId')
    const mode = input.mode ?? current.mode
    await this.validateTarget(entryAgentId, mode)
    if (mode === 'team-coordinator') await this.deps.assertTeamCoordinator?.(current.connectorId, entryAgentId)
    await this.authorize(current.connectorId, current.platformUserId, entryAgentId, mode)
    await this.assertNotExclusiveOwnerTarget(current.connectorId, current.platformUserId, entryAgentId)
    if (input.topicId !== undefined && input.topicId !== null) await this.validateTopic(input.topicId)
    const next: ConversationEntryRoute = {
      ...current,
      entryAgentId,
      mode,
      updatedAt: this.deps.clock.now(),
    }
    if (input.topicId === null) delete (next as { topicId?: string }).topicId
    else if (input.topicId !== undefined) (next as { topicId?: string }).topicId = input.topicId
    await this.deps.routes.save(next)
    return routeView(next)
  }

  async delete(id: string): Promise<boolean> {
    return await this.deps.routes.delete(requiredText(id, 'routeId'))
  }

  private async assertNotExclusiveOwnerTarget(connectorId: string, principalId: string, agentId: string): Promise<void> {
    if (this.deps.isOwnerPrincipal === undefined || this.deps.isAgentExclusive === undefined) return
    if (!await this.deps.isOwnerPrincipal(connectorId, principalId)) return
    if (await this.deps.isAgentExclusive(agentId, connectorId)) {
      throw new TopicManagementError('conflict', `owner cannot directly use Agent exclusively bound to an external user: ${agentId}`)
    }
  }

  private async authorize(connectorId: string, principalId: string, agentId: string, mode: ConversationEntryRouteModeView): Promise<void> {
    if (this.deps.authorizeUserAgent === undefined) return
    const authority = await this.deps.authorizeUserAgent({ principalId, agentId, connectorId, mode })
    if (!authority.allowed) {
      throw new TopicManagementError('forbidden', `conversation route denied: ${authority.reason}`)
    }
  }

  private async validateTarget(agentId: string, mode: ConversationEntryRouteModeView): Promise<void> {
    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${agentId}`)
    if (!agent.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${agentId}`)
    if (agent.capabilityProfile !== undefined) {
      if (!agent.capabilityProfile.canBeEntry) {
        throw new TopicManagementError('conflict', `agent is not entry-capable: ${agentId}`)
      }
      if (mode === 'team-coordinator' && !hasEffectiveCoordinatorCapability(agent.capabilityProfile)) {
        throw new TopicManagementError('conflict', `agent is not coordinator-capable: ${agentId}`)
      }
      return
    }
    // Legacy fallback: only unprofiled secretary Agents may coordinate.
    if (mode === 'team-coordinator' && agent.agentRole !== undefined && agent.agentRole !== 'secretary') {
      throw new TopicManagementError('conflict', `agent cannot be a team coordinator: ${agentId}`)
    }
  }

  private async validateTopic(topicId: string): Promise<void> {
    if (this.deps.getTopic === undefined) return
    const topic = await this.deps.getTopic(requiredText(topicId, 'topicId'))
    if (topic === undefined) throw new TopicManagementError('not_found', `topic not found: ${topicId}`)
    if (topic.status === 'archived') throw new TopicManagementError('conflict', `topic is archived: ${topicId}`)
  }
}

/** Active Agent routing for external conversations, owned by SHE. */

import type {
  AgentSessionRepository,
  Clock,
  ConversationRoute,
  ConversationRouteRepository,
  EventStore,
  IdGenerator,
  TopicRepository,
} from '@she/core'
import { TopicManagementError } from '@she/control'
import type { AgentInstanceView, ConversationRouteView, PutConversationRouteRequest } from '@she/protocol'

export interface ConversationRouteServiceDeps {
  readonly routes: ConversationRouteRepository
  readonly topics: TopicRepository
  readonly sessions: AgentSessionRepository
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  readonly clock: Clock
  readonly ids?: IdGenerator
  readonly events?: EventStore
  /** Optional compatibility resolver for routes that still supply only a Topic label. */
  readonly workspaceIdForTopicId?: (topicId: string) => Promise<string | undefined> | string | undefined
}

export interface RememberConversationRouteInput {
  readonly connectorId?: string
  readonly conversationKey: string
  /** Optional Topic label; omitted when the route is workspace/session scoped only. */
  readonly topicId?: string
  readonly workspaceId?: string
  readonly agentId: string
  readonly agentSessionId?: string
  readonly selectedBy: ConversationRoute['selectedBy']
  readonly emitAudit?: boolean
}

export function conversationRouteView(route: ConversationRoute): ConversationRouteView {
  return {
    ...(route.connectorId === undefined || route.connectorId === '' ? {} : { connectorId: route.connectorId }),
    conversationKey: route.conversationKey,
    ...(route.topicId === undefined ? {} : { topicId: route.topicId }),
    ...(route.workspaceId === undefined ? {} : { workspaceId: route.workspaceId }),
    activeAgentId: route.activeAgentId,
    ...(route.activeAgentSessionId === undefined ? {} : { activeAgentSessionId: route.activeAgentSessionId }),
    selectedBy: { ...route.selectedBy },
    updatedAt: route.updatedAt,
  }
}

/**
 * Resolve and mutate the current Agent for one external conversation.
 *
 * The route is the authoritative answer to "who receives the next message".
 * Connector defaults may seed a route, but they do not override an existing
 * route or bypass Agent health/capability checks.
 */
export class ConversationRouteService {
  constructor(private readonly deps: ConversationRouteServiceDeps) {}

  async listAll(): Promise<readonly ConversationRoute[]> {
    return await this.deps.routes.listAll()
  }

  async get(connectorId: string | undefined, conversationKey: string): Promise<ConversationRoute | undefined> {
    const key = conversationKey.trim()
    if (key === '') throw new TopicManagementError('invalid_request', 'conversationKey must not be empty')
    return await this.deps.routes.get(connectorId, key)
  }

  async resolve(connectorId: string | undefined, conversationKey: string): Promise<ConversationRoute | undefined> {
    const route = await this.get(connectorId, conversationKey)
    if (route === undefined) return undefined
    // Topic is a soft label after demotion; it must not block an otherwise
    // valid Agent route. Workspace/Session/Team are the hard boundaries.
    const agent = await this.deps.getAgent(route.activeAgentId)
    if (agent === undefined) {
      throw new TopicManagementError('not_found', `conversation route references an unknown Agent: ${route.activeAgentId}`)
    }
    if (!agent.enabled) {
      throw new TopicManagementError('conflict', `conversation route Agent is unavailable: ${route.activeAgentId}`)
    }
    if (!agent.capabilities.includes('agent.prompt')) {
      throw new TopicManagementError('conflict', `conversation route Agent lacks agent.prompt: ${route.activeAgentId}`)
    }
    return route
  }

  async switch(
    connectorId: string | undefined,
    conversationKey: string,
    input: PutConversationRouteRequest,
  ): Promise<ConversationRouteView> {
    const key = conversationKey.trim()
    if (key === '') throw new TopicManagementError('invalid_request', 'conversationKey must not be empty')
    const agentId = input.agentId.trim()
    if (agentId === '') throw new TopicManagementError('invalid_request', 'agentId must not be empty')

    const previous = await this.deps.routes.get(connectorId, key)
    // Preserve an explicit label, then the existing route label. A route may
    // have no Topic label at all; ConversationBinding no longer seeds labels.
    // `null` is the explicit clear signal; undefined/empty keeps compatibility
    // with older clients that omitted the field or sent an empty string.
    const topicId = input.topicId === null
      ? undefined
      : (input.topicId?.trim() || previous?.topicId)
    if (topicId !== undefined) {
      const topic = await this.deps.topics.get(topicId)
      if (topic === undefined) throw new TopicManagementError('not_found', `topic not found: ${topicId}`)
    }

    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${agentId}`)
    if (!agent.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${agentId}`)
    if (!agent.capabilities.includes('agent.prompt')) {
      throw new TopicManagementError('conflict', `agent ${agentId} does not declare agent.prompt`)
    }

    const workspaceId = input.workspaceId?.trim()
      || previous?.workspaceId
      || (topicId === undefined ? undefined : await this.deps.workspaceIdForTopicId?.(topicId))
    const requestedSessionId = input.agentSessionId === null ? undefined : input.agentSessionId?.trim() || undefined
    // Topic is only a label. Once a route has a hard Workspace scope, changing
    // or clearing that label must not drop the active AgentSession. Without a
    // Workspace, keep the legacy Topic-equality fallback.
    const sameSessionScope = previous !== undefined
      && previous.activeAgentId === agentId
      && previous.workspaceId === workspaceId
      && (workspaceId !== undefined || previous.topicId === topicId)
    const sessionId = requestedSessionId
      ?? (sameSessionScope ? previous.activeAgentSessionId : undefined)
    if (sessionId !== undefined) {
      const session = await this.deps.sessions.get(sessionId)
      if (session === undefined) throw new TopicManagementError('not_found', `agent session not found: ${sessionId}`)
      // Workspace is the hard scope. Topic label equality is only a legacy
      // fallback when neither side carries a Workspace.
      if (workspaceId !== undefined && session.workspaceId !== undefined) {
        if (session.workspaceId !== workspaceId) {
          throw new TopicManagementError('conflict', `agent session belongs to another Workspace: ${sessionId}`)
        }
      } else if (topicId !== undefined && session.topicId !== undefined && session.topicId !== topicId) {
        throw new TopicManagementError('conflict', `agent session belongs to another Topic: ${sessionId}`)
      }
      if (session.agentId !== agentId) throw new TopicManagementError('conflict', `agent session belongs to ${session.agentId}, not ${agentId}`)
    }

    return await this.remember({
      ...(connectorId === undefined || connectorId.trim() === '' ? {} : { connectorId: connectorId.trim() }),
      conversationKey: key,
      ...(topicId === undefined ? {} : { topicId }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      agentId,
      ...(sessionId === undefined ? {} : { agentSessionId: sessionId }),
      selectedBy: input.selectedBy ?? { kind: 'user' },
      emitAudit: true,
    })
  }

  async remember(input: RememberConversationRouteInput): Promise<ConversationRouteView> {
    const conversationKey = input.conversationKey.trim()
    if (conversationKey === '') throw new TopicManagementError('invalid_request', 'conversationKey must not be empty')
    const topicId = input.topicId?.trim() || undefined
    const agentId = input.agentId.trim()
    if (agentId === '') {
      throw new TopicManagementError('invalid_request', 'agentId must not be empty')
    }
    const previous = await this.deps.routes.get(input.connectorId, conversationKey)
    const normalizedSessionId = input.agentSessionId === undefined || input.agentSessionId.trim() === ''
      ? undefined
      : input.agentSessionId.trim()
    const workspaceId = input.workspaceId?.trim()
      || previous?.workspaceId
      || (topicId === undefined ? undefined : await this.deps.workspaceIdForTopicId?.(topicId))
    if (
      previous !== undefined
      && previous.topicId === topicId
      && previous.workspaceId === workspaceId
      && previous.activeAgentId === agentId
      && previous.activeAgentSessionId === normalizedSessionId
      && previous.selectedBy.kind === input.selectedBy.kind
      && previous.selectedBy.id === input.selectedBy.id
    ) {
      return conversationRouteView(previous)
    }
    const route: ConversationRoute = {
      ...(input.connectorId === undefined || input.connectorId.trim() === '' ? {} : { connectorId: input.connectorId.trim() }),
      conversationKey,
      ...(topicId === undefined ? {} : { topicId }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      activeAgentId: agentId,
      ...(normalizedSessionId === undefined ? {} : { activeAgentSessionId: normalizedSessionId }),
      selectedBy: input.selectedBy,
      updatedAt: this.deps.clock.now(),
    }
    await this.deps.routes.save(route)
    if (input.emitAudit !== false && this.deps.events !== undefined && this.deps.ids !== undefined) {
      await this.deps.events.append([{
        eventId: this.deps.ids.next('event'),
        aggregateType: 'conversation_route',
        aggregateId: `${route.connectorId ?? ''}:${route.conversationKey}`,
        type: 'conversation_route.changed',
        occurredAt: route.updatedAt,
        payload: {
          ...(route.connectorId === undefined ? {} : { connectorId: route.connectorId }),
          conversationKey: route.conversationKey,
          ...(route.topicId === undefined ? {} : { topicId: route.topicId }),
          ...(route.workspaceId === undefined ? {} : { workspaceId: route.workspaceId }),
          ...(previous?.activeAgentId === undefined ? {} : { previousAgentId: previous.activeAgentId }),
          activeAgentId: route.activeAgentId,
          ...(route.activeAgentSessionId === undefined ? {} : { activeAgentSessionId: route.activeAgentSessionId }),
          selectedByKind: route.selectedBy.kind,
          ...(route.selectedBy.id === undefined ? {} : { selectedById: route.selectedBy.id }),
        },
      }])
    }
    return conversationRouteView(route)
  }
}

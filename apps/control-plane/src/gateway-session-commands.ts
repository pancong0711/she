/** Gateway `/session` command handling with principal-scoped User Connector support. */

import type {
  AgentSession,
  AgentSessionPreferenceRepository,
  AgentSessionRepository,
  Clock,
  EventStore,
  IdGenerator,
  TopicAgentSessionPreferenceRepository,
  TopicRepository,
} from '@she/core'
import { TopicManagementError, type TopicManagementService } from '@she/control'
import type {
  AgentInstanceView,
  ConnectorInstanceView,
  GatewayCommandInvocation,
  PutConversationRouteRequest,
} from '@she/protocol'
import { isDshAcpAgent, resolveNewSessionAgentPreset } from './agent-preset.js'
import type {
  GatewayAgentSessionCommands,
  GatewayAgentSessionList,
  GatewayAgentSessionView,
  GatewayMessageRoute,
} from './command-service.js'
import type { ConversationRouteService } from './conversation-route-service.js'
import type { GatewayAccessContext } from './gateway-principal-resolver.js'

export type GatewaySessionCommandAction = 'list' | 'create' | 'use' | 'resume'

export interface GatewaySessionCommandTarget {
  readonly connectorId?: string
  readonly topicId?: string
  readonly workspaceId?: string
  readonly agentId?: string
  readonly sessionId?: string
  readonly conversationKey: string
  readonly access?: GatewayAccessContext
}

export interface GatewaySessionCommandDeps {
  readonly clock: Clock
  readonly ids?: IdGenerator
  readonly events?: EventStore
  readonly topics: TopicRepository
  readonly sessions: AgentSessionRepository
  /** Preferred Session keyed by Agent+Workspace; Topic preference remains fallback. */
  readonly sessionPreferences?: AgentSessionPreferenceRepository
  readonly preferences: TopicAgentSessionPreferenceRepository
  readonly routes: Pick<ConversationRouteService, 'get' | 'switch'>
  readonly topicManagement: Pick<TopicManagementService, 'createSession' | 'resumeSession'>
  readonly connectors: () => readonly ConnectorInstanceView[]
  readonly resolveBoundRoute: (command: GatewayCommandInvocation) => Promise<GatewayMessageRoute | undefined>
  readonly authorizeOwner: (connectorId: string | undefined, actorId: string) => Promise<void>
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  readonly diagnostics?: { increment(name: string, by?: number): void }
  /** Resolve/derive Workspace for legacy Topic-only targets. */
  readonly workspaceIdForTopicId?: (topicId: string) => Promise<string | undefined> | string | undefined
  /** Transitional hidden Topic when `/session new` has no user Topic label. */
  readonly ensureUnfiledTopicId?: () => Promise<string | undefined> | string | undefined
}

interface RequiredSessionTarget extends GatewaySessionCommandTarget {
  /** Present only when the command target carries a Topic label. */
  readonly topic?: import('@she/core').Topic
  readonly agent: AgentInstanceView
}

function sessionView(
  session: AgentSession,
  preferredSessionId: string | undefined,
): GatewayAgentSessionView {
  return {
    sessionId: session.id,
    ...(session.topicId === undefined ? {} : { topicId: session.topicId }),
    ...(session.workspaceId === undefined ? {} : { workspaceId: session.workspaceId }),
    agentId: session.agentId,
    state: session.state,
    ...(session.metadata?.agentPreset?.trim() ? { agentPreset: session.metadata.agentPreset.trim() } : {}),
    updatedAt: session.updatedAt,
    preferred: session.id === preferredSessionId,
  }
}

export class GatewaySessionCommandService implements GatewayAgentSessionCommands {
  constructor(private readonly deps: GatewaySessionCommandDeps) {}

  /** Resolve the current scoped Topic/Agent/Session target for read-only command consumers. */
  async targetForCommand(command: GatewayCommandInvocation): Promise<GatewaySessionCommandTarget> {
    return await this.resolveTarget(command)
  }

  async list(command: GatewayCommandInvocation): Promise<GatewayAgentSessionList> {
    const target = await this.resolveTarget(command)
    if ((target.topicId === undefined && target.workspaceId === undefined) || target.agentId === undefined) {
      return {
        ...(target.topicId === undefined ? {} : { topicId: target.topicId }),
        ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
        ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
        sessions: [],
      }
    }
    await this.authorize(command, target)
    const raw = target.workspaceId !== undefined && this.deps.sessions.listByWorkspace !== undefined
      ? await this.deps.sessions.listByWorkspace(target.workspaceId)
      : target.topicId === undefined
        ? []
        : await this.deps.sessions.listByTopic(target.topicId)
    const sessions = raw
      .filter(session => session.agentId === target.agentId)
      .filter(session => target.workspaceId === undefined
        || session.workspaceId === undefined
        || session.workspaceId === target.workspaceId)
      .sort((left, right) => right.updatedAt - left.updatedAt)
    await this.audit(command, target, 'list')
    return {
      ...(target.topicId === undefined ? {} : { topicId: target.topicId }),
      ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
      agentId: target.agentId,
      ...(target.sessionId === undefined ? {} : { preferredSessionId: target.sessionId }),
      sessions: sessions.map(session => sessionView(session, target.sessionId)),
    }
  }

  async create(command: GatewayCommandInvocation): Promise<GatewayAgentSessionView> {
    const target = await this.requireTarget(command)
    await this.authorize(command, target)
    const connector = target.connectorId === undefined
      ? undefined
      : this.deps.connectors().find(item => item.id === target.connectorId)
    const agentPreset = isDshAcpAgent(target.agent)
      ? resolveNewSessionAgentPreset({
          ...(connector?.agentPreset === undefined ? {} : { connector: connector.agentPreset }),
          ...(target.agent.agentPreset === undefined ? {} : { agent: target.agent.agentPreset }),
        })
      : undefined
    const session = await this.deps.topicManagement.createSession(target.topic?.id, {
      agentId: target.agent.id,
      ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
      adapterId: target.agent.adapterId,
      ...(target.agent.sandboxName === undefined ? {} : { sandboxName: target.agent.sandboxName }),
      workspaceKey: target.agent.workspaceKey ?? target.topic?.workspaceKey ?? target.workspaceId ?? 'default',
      state: 'idle',
      ...(agentPreset === undefined ? {} : { agentPreset }),
    })
    await this.selectSession(command, target, session.id)
    await this.audit(command, target, 'create', session.id)
    return sessionView(session, session.id)
  }

  async use(command: GatewayCommandInvocation, sessionId: string): Promise<GatewayAgentSessionView> {
    const target = await this.requireTarget(command)
    await this.authorize(command, target)
    const session = await this.deps.sessions.get(sessionId)
    if (session === undefined) throw new TopicManagementError('not_found', `agent session not found: ${sessionId}`)
    if (!this.sessionMatchesTarget(session, target)) throw new TopicManagementError('conflict', 'agent session belongs to another Topic/Workspace')
    if (session.agentId !== target.agent.id) throw new TopicManagementError('conflict', 'agent session belongs to another Agent')
    if (session.state === 'closed') {
      throw new TopicManagementError('conflict', 'agent session is closed; use /session resume <session-id>')
    }
    await this.selectSession(command, target, session.id)
    await this.audit(command, target, 'use', session.id)
    return sessionView(session, session.id)
  }

  async resume(command: GatewayCommandInvocation, sessionId: string): Promise<GatewayAgentSessionView> {
    const target = await this.requireTarget(command)
    await this.authorize(command, target)
    const existing = await this.deps.sessions.get(sessionId)
    if (existing === undefined) throw new TopicManagementError('not_found', `agent session not found: ${sessionId}`)
    if (!this.sessionMatchesTarget(existing, target)) throw new TopicManagementError('conflict', 'agent session belongs to another Topic/Workspace')
    if (existing.agentId !== target.agent.id) throw new TopicManagementError('conflict', 'agent session belongs to another Agent')
    const session = await this.deps.topicManagement.resumeSession(existing.id)
    await this.selectSession(command, target, session.id)
    await this.audit(command, target, 'resume', session.id)
    return sessionView(session, session.id)
  }

  private async resolveTarget(command: GatewayCommandInvocation): Promise<GatewaySessionCommandTarget> {
    const connectorId = command.connectorId?.trim() || undefined
    const bound = await this.deps.resolveBoundRoute(command)
    const access = bound?.access
    const conversationKey = bound?.conversationKey?.trim() || command.conversation.id
    const userScoped = access?.kind === 'user'
    // ConversationRoute is authoritative. User Connector routes use the
    // principal-scoped conversationKey, so two humans sharing a platform chat
    // still resolve isolated routes without falling back to a shared Topic.
    const routeKey = userScoped ? conversationKey : command.conversation.id
    const route = await this.deps.routes.get(connectorId, routeKey)
    const agentId = route?.activeAgentId ?? bound?.agentId?.trim()
    // An existing route is authoritative even when its Topic label is absent.
    // Only legacy stores without a route fall back to a conversation binding.
    const topic = route === undefined
      ? await this.deps.topics.findActiveByConversation(conversationKey)
      : undefined
    const topicId = route !== undefined ? route.topicId : topic?.id
    if (topicId !== undefined) this.deps.diagnostics?.increment('legacy_topic_reads')
    const workspaceId = route?.workspaceId
      ?? bound?.workspaceId
      ?? (topicId === undefined ? undefined : await this.deps.workspaceIdForTopicId?.(topicId))
    let sessionId = route?.activeAgentSessionId ?? bound?.agentSessionId
    if (userScoped && sessionId === undefined && agentId !== undefined && agentId !== '') {
      // Compatibility fallback for stores that have not written a route yet.
      const byWorkspace = workspaceId === undefined
        ? undefined
        : await this.deps.sessionPreferences?.get(agentId, workspaceId)
      const legacy = topicId === undefined ? undefined : await this.deps.preferences.get(topicId, agentId)
      sessionId = byWorkspace?.sessionId ?? legacy?.sessionId
    }
    return {
      ...(connectorId === undefined ? {} : { connectorId }),
      ...(topicId === undefined ? {} : { topicId }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(agentId === undefined || agentId === '' ? {} : { agentId }),
      ...(sessionId === undefined ? {} : { sessionId }),
      conversationKey,
      ...(access === undefined ? {} : { access }),
    }
  }

  private async requireTarget(command: GatewayCommandInvocation): Promise<RequiredSessionTarget> {
    const target = await this.resolveTarget(command)
    if (target.agentId === undefined) {
      throw new TopicManagementError('conflict', 'This connector is not bound to an Agent.')
    }
    const topicId = target.topicId
    const topic = topicId === undefined ? undefined : await this.deps.topics.get(topicId)
    if (topicId !== undefined && topic === undefined) {
      throw new TopicManagementError('not_found', `topic not found: ${topicId}`)
    }
    const agent = await this.deps.getAgent(target.agentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${target.agentId}`)
    if (!agent.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${agent.displayName}`)
    const workspaceId = target.workspaceId
      ?? (topic === undefined ? undefined : await this.deps.workspaceIdForTopicId?.(topic.id))
    if (topic === undefined && workspaceId === undefined) {
      throw new TopicManagementError('not_found', 'No Workspace or Topic label for this conversation. Select a Workspace or send a normal message first.')
    }
    return {
      ...target,
      ...(topicId === undefined ? {} : { topicId }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(topic === undefined ? {} : { topic }),
      agent,
    }
  }

  private sessionMatchesTarget(session: AgentSession, target: RequiredSessionTarget): boolean {
    if (target.workspaceId !== undefined && session.workspaceId !== undefined) {
      return session.workspaceId === target.workspaceId
    }
    if (target.topicId !== undefined && session.topicId !== undefined) {
      return session.topicId === target.topicId
    }
    // Migration compatibility: one side may predate Workspace/Topic backfill.
    return true
  }

  private async authorize(command: GatewayCommandInvocation, target: GatewaySessionCommandTarget): Promise<void> {
    if (target.access?.kind === 'user') {
      if (target.agentId === undefined || target.agentId !== target.access.boundAgentId) {
        throw new TopicManagementError('conflict', 'This connector is not bound to the current user Agent.')
      }
      return
    }
    await this.deps.authorizeOwner(target.connectorId, command.actor.id)
  }

  private async selectSession(
    command: GatewayCommandInvocation,
    target: RequiredSessionTarget,
    sessionId: string,
  ): Promise<void> {
    if (target.access?.kind === 'user') {
      if (target.workspaceId !== undefined) {
        await this.deps.sessionPreferences?.save({
          agentId: target.agent.id,
          workspaceId: target.workspaceId,
          sessionId,
          updatedAt: this.deps.clock.now(),
        })
      }
      if (target.topic !== undefined) {
        // Legacy compatibility writes; ConversationRoute remains authoritative.
        await this.deps.preferences.save({
          topicId: target.topic.id,
          agentId: target.agent.id,
          sessionId,
          updatedAt: this.deps.clock.now(),
        })
      }
      if (target.connectorId !== undefined) {
        await this.deps.routes.switch(target.connectorId, target.conversationKey, {
          ...(target.topic === undefined ? {} : { topicId: target.topic.id }),
          ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
          agentId: target.agent.id,
          agentSessionId: sessionId,
          selectedBy: { kind: 'user', id: command.actor.id },
        })
      }
      return
    }
    const input: PutConversationRouteRequest = {
      ...(target.topic === undefined ? {} : { topicId: target.topic.id }),
      ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
      agentId: target.agent.id,
      agentSessionId: sessionId,
      selectedBy: { kind: 'user', id: command.actor.id },
    }
    await this.deps.routes.switch(target.connectorId, command.conversation.id, input)
  }

  private async audit(
    command: GatewayCommandInvocation,
    target: GatewaySessionCommandTarget,
    action: GatewaySessionCommandAction,
    sessionId?: string,
  ): Promise<void> {
    if (this.deps.events === undefined || this.deps.ids === undefined) return
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'topic',
      aggregateId: target.topicId ?? command.conversation.id,
      type: 'agent_session.command',
      occurredAt: this.deps.clock.now(),
      payload: {
        action,
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(target.topicId === undefined ? {} : { topicId: target.topicId }),
        ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
        ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
        ...(target.connectorId === undefined ? {} : { connectorId: target.connectorId }),
        principalId: command.actor.id,
        accessKind: target.access?.kind ?? 'owner',
        conversationKey: target.conversationKey,
      },
    }])
  }
}

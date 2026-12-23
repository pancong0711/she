/** Gateway `/session` command handling with principal-scoped User Connector support. */

import type {
  AgentSession,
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
  readonly preferences: TopicAgentSessionPreferenceRepository
  readonly routes: Pick<ConversationRouteService, 'get' | 'switch'>
  readonly topicManagement: Pick<TopicManagementService, 'createSession' | 'resumeSession'>
  readonly connectors: () => readonly ConnectorInstanceView[]
  readonly resolveBoundRoute: (command: GatewayCommandInvocation) => Promise<GatewayMessageRoute | undefined>
  readonly authorizeOwner: (connectorId: string | undefined, actorId: string) => Promise<void>
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  readonly diagnostics?: { increment(name: string, by?: number): void }
}

interface RequiredSessionTarget extends GatewaySessionCommandTarget {
  readonly topic: import('@she/core').Topic
  readonly agent: AgentInstanceView
}

function sessionView(
  session: AgentSession,
  preferredSessionId: string | undefined,
): GatewayAgentSessionView {
  return {
    sessionId: session.id,
    topicId: session.topicId,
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
    if (target.topicId === undefined || target.agentId === undefined) {
      return {
        ...(target.topicId === undefined ? {} : { topicId: target.topicId }),
        ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
        sessions: [],
      }
    }
    await this.authorize(command, target)
    const sessions = (await this.deps.sessions.listByTopic(target.topicId))
      .filter(session => session.agentId === target.agentId)
      .sort((left, right) => right.updatedAt - left.updatedAt)
    await this.audit(command, target, 'list')
    return {
      topicId: target.topicId,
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
    const session = await this.deps.topicManagement.createSession(target.topic.id, {
      agentId: target.agent.id,
      adapterId: target.agent.adapterId,
      ...(target.agent.sandboxName === undefined ? {} : { sandboxName: target.agent.sandboxName }),
      workspaceKey: target.agent.workspaceKey ?? target.topic.workspaceKey,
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
    if (session.topicId !== target.topic.id) throw new TopicManagementError('conflict', 'agent session belongs to another Topic')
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
    if (existing.topicId !== target.topic.id) throw new TopicManagementError('conflict', 'agent session belongs to another Topic')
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
    // User Connector conversations are isolated by principal-scoped Topic keys
    // and never use the legacy raw ConversationRoute.
    const route = userScoped ? undefined : await this.deps.routes.get(connectorId, command.conversation.id)
    const agentId = route?.activeAgentId ?? bound?.agentId?.trim()
    const topic = await this.deps.topics.findActiveByConversation(conversationKey)
    const topicId = route?.topicId ?? topic?.id
    if (topicId !== undefined) this.deps.diagnostics?.increment('legacy_topic_reads')
    let sessionId = route?.activeAgentSessionId
    if (userScoped && topicId !== undefined && agentId !== undefined && agentId !== '') {
      sessionId = (await this.deps.preferences.get(topicId, agentId))?.sessionId
    }
    return {
      ...(connectorId === undefined ? {} : { connectorId }),
      ...(topicId === undefined ? {} : { topicId }),
      ...(agentId === undefined || agentId === '' ? {} : { agentId }),
      ...(sessionId === undefined ? {} : { sessionId }),
      conversationKey,
      ...(access === undefined ? {} : { access }),
    }
  }

  private async requireTarget(command: GatewayCommandInvocation): Promise<RequiredSessionTarget> {
    const target = await this.resolveTarget(command)
    if (target.topicId === undefined) {
      throw new TopicManagementError('not_found', 'No active Topic for this conversation. Send a normal message first.')
    }
    if (target.agentId === undefined) {
      throw new TopicManagementError('conflict', 'This connector is not bound to an Agent.')
    }
    const topic = await this.deps.topics.get(target.topicId)
    if (topic === undefined) throw new TopicManagementError('not_found', `topic not found: ${target.topicId}`)
    const agent = await this.deps.getAgent(target.agentId)
    if (agent === undefined) throw new TopicManagementError('not_found', `agent not found: ${target.agentId}`)
    if (!agent.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${agent.displayName}`)
    return { ...target, topic, agent }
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
      await this.deps.preferences.save({
        topicId: target.topic.id,
        agentId: target.agent.id,
        sessionId,
        updatedAt: this.deps.clock.now(),
      })
      return
    }
    const input: PutConversationRouteRequest = {
      topicId: target.topic.id,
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
        ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
        ...(target.connectorId === undefined ? {} : { connectorId: target.connectorId }),
        principalId: command.actor.id,
        accessKind: target.access?.kind ?? 'owner',
        conversationKey: target.conversationKey,
      },
    }])
  }
}

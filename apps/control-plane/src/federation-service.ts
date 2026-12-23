/** Explicit Secretary↔Secretary Team federation with auditable links. */

import type {
  AgentGroup,
  AgentGroupMember,
  AgentGroupRepository,
  AgentSessionRepository,
  Clock,
  CommunicationMessage,
  CommunicationRepository,
  EventStore,
  IdGenerator,
  TeamFederationLink,
  TeamFederationLinkRepository,
} from '@she/core'
import { TopicManagementError } from '@she/control'
import {
  isAgentCoordinatorCapable,
  type AgentInstanceView,
  CommunicationMessageView,
  CreateTeamFederationLinkRequest,
  SendFederatedCoordinationRequest,
  SendFederatedCoordinationResult,
  TeamFederationKindView,
  TeamFederationLinkView,
  TeamFederationPeerView,
  type UpdateTeamFederationLinkRequest,
} from '@she/protocol'
import { communicationView } from './communication-view.js'
import { DEFAULT_DEFERRED_MESSAGE_TTL_MS } from './deferred-delivery.js'
import type { TeamLeadGrantService } from './team-lead-grant-service.js'

const ALLOWED_KINDS: readonly TeamFederationKindView[] = [
  'coordination.request',
  'coordination.response',
  'coordination.notice',
]

export interface FederationServiceDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly groups: AgentGroupRepository
  readonly links: TeamFederationLinkRepository
  readonly sessions: AgentSessionRepository
  readonly communications: CommunicationRepository
  readonly events: EventStore
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  /** @deprecated Coordinator identity now comes from AgentGroup.coordinatorAgentId. */
  readonly teamLeadGrants?: TeamLeadGrantService
  readonly deferredTtlMs?: number
  /** Resolve a Team-scoped session without requiring a Topic association. */
  readonly resolveTeamSession?: (teamGroupId: string, agentId: string) => Promise<string | undefined> | string | undefined
}

function text(value: string | undefined, field: string, max = 500): string {
  const result = value?.trim() ?? ''
  if (result === '') throw new TopicManagementError('invalid_request', `${field} is required`)
  if (result.length > max) throw new TopicManagementError('invalid_request', `${field} is too long`)
  return result
}

function allowedKinds(value: readonly TeamFederationKindView[] | undefined): readonly TeamFederationKindView[] {
  const kinds = [...new Set(value ?? ALLOWED_KINDS)]
  if (kinds.length === 0 || kinds.some(kind => !ALLOWED_KINDS.includes(kind))) {
    throw new TopicManagementError('invalid_request', 'invalid federation message kinds')
  }
  return kinds
}

function linkView(link: TeamFederationLink): TeamFederationLinkView {
  return {
    id: link.id,
    schema: 1,
    sourceGroupId: link.sourceGroupId,
    targetGroupId: link.targetGroupId,
    allowedKinds: link.allowedKinds,
    enabled: link.enabled,
    createdBy: link.createdBy,
    createdAt: link.createdAt,
    updatedAt: link.updatedAt,
  }
}

export class FederationService {
  constructor(private readonly deps: FederationServiceDeps) {}

  async listLinks(query: { readonly sourceGroupId?: string; readonly targetGroupId?: string } = {}): Promise<readonly TeamFederationLinkView[]> {
    const links = await this.deps.links.listAll()
    return links
      .filter(link => query.sourceGroupId === undefined || link.sourceGroupId === query.sourceGroupId)
      .filter(link => query.targetGroupId === undefined || link.targetGroupId === query.targetGroupId)
      .map(linkView)
  }

  async createLink(input: CreateTeamFederationLinkRequest, createdBy: string): Promise<TeamFederationLinkView> {
    const source = await this.requireTeam(input.sourceGroupId, 'sourceGroupId')
    const target = await this.requireTeam(input.targetGroupId, 'targetGroupId')
    if (source.id === target.id) throw new TopicManagementError('invalid_request', 'federation source and target teams must differ')
    if (await this.secretaryOf(source.id) === undefined) throw new TopicManagementError('conflict', `source team has no enabled secretary: ${source.id}`)
    if (await this.secretaryOf(target.id) === undefined) throw new TopicManagementError('conflict', `target team has no enabled secretary: ${target.id}`)
    if (await this.deps.links.find(source.id, target.id) !== undefined) {
      throw new TopicManagementError('conflict', 'team federation link already exists')
    }
    const now = this.deps.clock.now()
    const link: TeamFederationLink = {
      id: this.deps.ids.next('team-federation'),
      schema: 1,
      sourceGroupId: source.id,
      targetGroupId: target.id,
      allowedKinds: allowedKinds(input.allowedKinds),
      enabled: true,
      createdBy: text(createdBy, 'createdBy', 300),
      createdAt: now,
      updatedAt: now,
    }
    await this.deps.links.save(link)
    await this.appendLinkEvent(link, 'team_federation.changed', link.createdBy)
    return linkView(link)
  }

  async updateLink(id: string, input: UpdateTeamFederationLinkRequest, actorId: string): Promise<TeamFederationLinkView> {
    const current = await this.deps.links.get(id)
    if (current === undefined) throw new TopicManagementError('not_found', `team federation link not found: ${id}`)
    if (input.allowedKinds === undefined && input.enabled === undefined) {
      throw new TopicManagementError('invalid_request', 'at least one federation link field is required')
    }
    const next: TeamFederationLink = {
      ...current,
      ...(input.allowedKinds === undefined ? {} : { allowedKinds: allowedKinds(input.allowedKinds) }),
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      updatedAt: this.deps.clock.now(),
    }
    await this.deps.links.save(next)
    await this.appendLinkEvent(next, next.enabled ? 'team_federation.changed' : 'team_federation.revoked', actorId)
    return linkView(next)
  }

  async revokeLink(id: string, actorId: string): Promise<TeamFederationLinkView> {
    return await this.updateLink(id, { enabled: false }, actorId)
  }

  async listPeers(actorAgentId: string): Promise<readonly TeamFederationPeerView[]> {
    const actor = await this.deps.getAgent(actorAgentId)
    if (actor === undefined || !actor.enabled) return []
    const groups = (await this.deps.groups.listGroupsForAgent(actorAgentId)).filter(group => group.kind === 'team' && group.enabled)
    const peers: TeamFederationPeerView[] = []
    for (const group of groups) {
      const membership = await this.membership(group.id, actorAgentId)
      if (membership.role !== 'secretary') continue
      for (const link of await this.deps.links.listByGroup(group.id)) {
        if (!link.enabled) continue
        const outbound = link.sourceGroupId === group.id
        const peerGroupId = outbound ? link.targetGroupId : link.sourceGroupId
        const peerGroup = await this.deps.groups.get(peerGroupId)
        if (peerGroup === undefined || peerGroup.kind !== 'team' || !peerGroup.enabled) continue
        const peerSecretary = await this.secretaryOf(peerGroupId)
        peers.push({
          linkId: link.id,
          sourceGroupId: group.id,
          teamId: peerGroupId,
          name: peerGroup.name,
          direction: outbound ? 'outbound' : 'inbound',
          allowedKinds: link.allowedKinds,
          ...(peerSecretary === undefined ? {} : { secretaryAgentId: peerSecretary.id }),
        })
      }
    }
    return peers
  }

  async send(input: SendFederatedCoordinationRequest): Promise<SendFederatedCoordinationResult> {
    const requestId = text(input.requestId, 'requestId', 300)
    const senderAgentId = text(input.senderAgentId, 'senderAgentId', 300)
    const priority = input.priority ?? 'normal'
    if (priority !== 'normal' && priority !== 'high' && priority !== 'urgent') {
      throw new TopicManagementError('invalid_request', 'invalid federation priority')
    }
    const source = await this.requireTeam(input.sourceGroupId, 'sourceGroupId')
    const target = await this.requireTeam(input.targetGroupId, 'targetGroupId')
    if (source.id === target.id) throw new TopicManagementError('invalid_request', 'federation source and target teams must differ')
    const senderMembership = await this.membership(source.id, senderAgentId)
    if (senderMembership.role !== 'secretary') throw new TopicManagementError('conflict', 'only a secretary can use federation messaging')
    const sender = await this.requireAgent(senderAgentId)
    const targetSecretary = await this.secretaryOf(target.id)
    if (targetSecretary === undefined) throw new TopicManagementError('conflict', `team has no enabled secretary: ${target.id}`)
    const link = await this.deps.links.find(source.id, target.id)
    if (link === undefined || !link.enabled) throw new TopicManagementError('conflict', 'team federation link is not enabled')
    if (!link.allowedKinds.includes(input.kind)) throw new TopicManagementError('conflict', 'federation link does not allow this message kind')
    if (input.senderSessionId !== undefined && input.senderSessionId.trim() !== '') {
      const session = await this.deps.sessions.get(input.senderSessionId.trim())
      if (session === undefined || session.agentId !== senderAgentId) {
        throw new TopicManagementError('conflict', 'senderSessionId does not belong to senderAgentId')
      }
    }
    const targetTopicId = target.topicId
    const requestedTopicId = input.topicId?.trim() || undefined
    if (targetTopicId !== undefined && requestedTopicId !== undefined && requestedTopicId !== targetTopicId) {
      throw new TopicManagementError('conflict', 'federation topicId must match the target TeamGroup topic')
    }
    let targetSession: import('@she/core').AgentSession | undefined
    if (this.deps.resolveTeamSession !== undefined) {
      const resolvedId = await this.deps.resolveTeamSession(target.id, targetSecretary.id)
      targetSession = resolvedId === undefined ? undefined : await this.deps.sessions.get(resolvedId)
    } else if (targetTopicId !== undefined) {
      targetSession = (await this.deps.sessions.listByTopic(targetTopicId))
        .filter(session => session.agentId === targetSecretary.id && session.state !== 'closed')
        .sort((left, right) => right.updatedAt - left.updatedAt)[0]
    } else {
      targetSession = (await this.deps.sessions.listByAgent(targetSecretary.id))
        .filter(session => session.state !== 'closed')
        .sort((left, right) => right.updatedAt - left.updatedAt)[0]
    }
    const correlationTopicId = targetTopicId ?? requestedTopicId

    const replyToMessageId = input.replyToMessageId?.trim() || undefined
    let parent: CommunicationMessage | undefined
    let threadId = `federation:${source.id}:${target.id}:${requestId}`
    if (replyToMessageId !== undefined) {
      parent = await this.deps.communications.get(replyToMessageId)
      if (parent === undefined) throw new TopicManagementError('not_found', `federation parent message not found: ${replyToMessageId}`)
      if (parent.recipient.agentId !== senderAgentId) throw new TopicManagementError('conflict', 'only the original recipient can reply')
      if (parent.recipient.groupId !== source.id) throw new TopicManagementError('conflict', 'federation reply parent belongs to another target team')
      if (parent.sender.agentId !== targetSecretary.id || parent.sender.groupId !== target.id) {
        throw new TopicManagementError('conflict', 'federation reply must target the original secretary')
      }
      threadId = parent.correlation.threadId ?? threadId
    }
    const idempotencyKey = `federation:${requestId}:${targetSecretary.id}`
    const existing = await this.deps.communications.findByIdempotencyKey(idempotencyKey)
    if (existing !== undefined) return { message: communicationView(existing) }
    const now = this.deps.clock.now()
    const message: CommunicationMessage = {
      id: this.deps.ids.next('communication'),
      schema: 1,
      kind: input.kind,
      deliveryClass: 'inbox',
      sender: {
        agentId: sender.id,
        role: 'secretary',
        groupId: source.id,
        ...(input.senderSessionId === undefined || input.senderSessionId.trim() === '' ? {} : { sessionId: input.senderSessionId.trim() }),
      },
      recipient: {
        agentId: targetSecretary.id,
        ...(targetSession === undefined ? {} : { sessionId: targetSession.id }),
        role: 'secretary',
        groupId: target.id,
      },
      correlation: {
        ...(correlationTopicId === undefined ? {} : { topicId: correlationTopicId }),
        threadId,
        ...(parent === undefined ? {} : { parentMessageId: parent.id }),
      },
      idempotencyKey,
      priority,
      payload: { type: 'text', text: (() => {
        const body = text(input.text, 'text', 64 * 1024)
        if (Buffer.byteLength(body, 'utf8') > 64 * 1024) throw new TopicManagementError('invalid_request', 'federation text is too large')
        return body
      })() },
      wake: input.kind !== 'coordination.notice',
      replyExpected: input.kind === 'coordination.request',
      batchable: priority !== 'urgent',
      createdAt: now,
      ...(targetSession === undefined ? { expiresAt: now + (this.deps.deferredTtlMs ?? DEFAULT_DEFERRED_MESSAGE_TTL_MS) } : {}),
      state: targetSession === undefined ? 'deferred' : 'queued',
      attempt: 0,
    }
    await this.deps.communications.save(message)
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'communication',
      aggregateId: message.id,
      type: targetSession === undefined ? 'communication.deferred' : 'communication.enqueued',
      occurredAt: now,
      payload: {
        communicationId: message.id,
        kind: message.kind,
        deliveryClass: message.deliveryClass,
        senderAgentId: sender.id,
        recipientAgentId: targetSecretary.id,
        sourceGroupId: source.id,
        recipientGroupId: target.id,
        threadId,
        ...(parent === undefined ? {} : { parentMessageId: parent.id }),
        ...(message.wake === undefined ? {} : { wake: message.wake }),
        ...(message.replyExpected === undefined ? {} : { replyExpected: message.replyExpected }),
        ...(message.batchable === undefined ? {} : { batchable: message.batchable }),
      },
    }])
    return { message: communicationView(message) }
  }

  private async requireTeam(groupId: string, field: string): Promise<AgentGroup> {
    const id = text(groupId, field, 300)
    const group = await this.deps.groups.get(id)
    if (group === undefined) throw new TopicManagementError('not_found', `team group not found: ${id}`)
    if (group.kind !== 'team') throw new TopicManagementError('conflict', `group is not a team group: ${id}`)
    if (!group.enabled) throw new TopicManagementError('conflict', `team group is disabled: ${id}`)
    return group
  }

  private async requireAgent(agentId: string): Promise<AgentInstanceView> {
    const agent = await this.deps.getAgent(agentId)
    if (agent === undefined || !agent.enabled) throw new TopicManagementError('conflict', `agent is unavailable: ${agentId}`)
    return agent
  }

  private async membership(teamId: string, agentId: string): Promise<{ readonly group: AgentGroup; readonly members: readonly AgentGroupMember[]; readonly role: 'secretary' | 'worker' }> {
    const group = await this.requireTeam(teamId, 'teamId')
    const members = (await this.deps.groups.listMembers(teamId)).filter(member => member.enabled)
    if (!members.some(member => member.agentId === agentId)) throw new TopicManagementError('conflict', `agent is not a member of team group ${teamId}`)
    const agent = await this.requireAgent(agentId)
    const coordinatorAgentId = await this.coordinatorOf(teamId, group)
    return {
      group,
      members,
      role: coordinatorAgentId === agentId && isAgentCoordinatorCapable(agent) ? 'secretary' : 'worker',
    }
  }

  private async coordinatorOf(teamId: string, group: AgentGroup): Promise<string | undefined> {
    return this.deps.teamLeadGrants === undefined
      ? group.coordinatorAgentId
      : await this.deps.teamLeadGrants.coordinatorAgentId(teamId)
  }

  private async secretaryOf(teamId: string): Promise<AgentInstanceView | undefined> {
    const group = await this.requireTeam(teamId, 'teamId')
    const coordinatorAgentId = await this.coordinatorOf(teamId, group)
    if (coordinatorAgentId === undefined) return undefined
    const members = (await this.deps.groups.listMembers(teamId)).filter(member => member.enabled)
    if (!members.some(member => member.agentId === coordinatorAgentId)) return undefined
    const agent = await this.deps.getAgent(coordinatorAgentId)
    return agent?.enabled === true && isAgentCoordinatorCapable(agent) ? agent : undefined
  }

  private async appendLinkEvent(link: TeamFederationLink, type: 'team_federation.changed' | 'team_federation.revoked', actorId: string): Promise<void> {
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'team_federation',
      aggregateId: link.id,
      type,
      occurredAt: this.deps.clock.now(),
      payload: {
        linkId: link.id,
        sourceGroupId: link.sourceGroupId,
        targetGroupId: link.targetGroupId,
        enabled: link.enabled,
        allowedKinds: link.allowedKinds,
        actorId,
      },
    }])
  }
}

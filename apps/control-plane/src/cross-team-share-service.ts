/** Directed cross-Team Coordinator read-only sharing with backend policy and audit. */

import type { AgentGroup, AgentGroupRepository, Clock, EventStore, IdGenerator } from '@she/core'
import { TopicManagementError } from '@she/control'
import type {
  AgentInstanceView,
  CrossTeamCoordinatorShareRequest,
  CrossTeamCoordinatorShareView,
  SharedWorkspaceView,
} from '@she/protocol'
import { personalSharedResourceId } from './agent-shared-folder-service.js'

export interface CrossTeamShareServiceDeps {
  readonly groups: Pick<AgentGroupRepository, 'listAll'>
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  readonly ensurePersonalFolder: (agentId: string) => Promise<{ readonly workspace: SharedWorkspaceView }>
  readonly bind: (
    resourceId: string,
    agentId: string,
    input: { readonly mode: 'ro'; readonly rebind: boolean },
  ) => Promise<SharedWorkspaceView>
  readonly unbind: (
    resourceId: string,
    agentId: string,
    options: { readonly rebind: boolean },
  ) => Promise<SharedWorkspaceView>
  readonly events: Pick<EventStore, 'append'>
  readonly ids: IdGenerator
  readonly clock: Clock
}

function requiredAgentId(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TopicManagementError('invalid_request', `${field} must be a non-empty string`)
  }
  return value.trim()
}

function optionalTeamId(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TopicManagementError('invalid_request', `${field} must be a non-empty string when provided`)
  }
  return value.trim()
}

/**
 * Enforce the D4 cross-Team sharing boundary:
 * - both endpoints must be the current Coordinators of two different enabled Teams;
 * - the share is one directed read-only mount into the target Coordinator sandbox;
 * - members cannot create self-links or Worker-level cross-Team edges.
 */
export class CrossTeamShareService {
  constructor(private readonly deps: CrossTeamShareServiceDeps) {}

  async share(
    input: CrossTeamCoordinatorShareRequest,
    actor = 'owner',
  ): Promise<CrossTeamCoordinatorShareView> {
    const sourceAgentId = requiredAgentId(input?.sourceAgentId, 'sourceAgentId')
    const targetAgentId = requiredAgentId(input?.targetAgentId, 'targetAgentId')
    if (sourceAgentId === targetAgentId) {
      throw new TopicManagementError('invalid_request', 'cross-Team share cannot target the same Agent')
    }
    const sourceTeamIdInput = optionalTeamId(input?.sourceTeamId, 'sourceTeamId')
    const targetTeamIdInput = optionalTeamId(input?.targetTeamId, 'targetTeamId')
    if (sourceTeamIdInput !== undefined && targetTeamIdInput !== undefined && sourceTeamIdInput === targetTeamIdInput) {
      throw new TopicManagementError('conflict', 'cross-Team share requires two different Teams')
    }
    const teams = (await this.deps.groups.listAll())
      .filter(group => group.kind === 'team' && group.enabled && group.archivedAt === undefined)
    const sourceTeams = teams.filter(group => group.coordinatorAgentId === sourceAgentId)
    if (sourceTeams.length === 0) {
      throw new TopicManagementError('conflict', `source Agent ${sourceAgentId} is not a current Team Coordinator`)
    }
    const targetTeams = teams.filter(group => group.coordinatorAgentId === targetAgentId)
    if (targetTeams.length === 0) {
      throw new TopicManagementError('conflict', `target Agent ${targetAgentId} is not a current Team Coordinator`)
    }
    const pair = this.resolveTeamPair({
      sourceTeams,
      targetTeams,
      ...(sourceTeamIdInput === undefined ? {} : { sourceTeamId: sourceTeamIdInput }),
      ...(targetTeamIdInput === undefined ? {} : { targetTeamId: targetTeamIdInput }),
    })
    const targetAgent = await this.deps.getAgent(targetAgentId)
    if (targetAgent === undefined || !targetAgent.enabled) {
      throw new TopicManagementError('conflict', `target Coordinator Agent is unavailable: ${targetAgentId}`)
    }
    if (targetAgent.sandboxName === undefined || targetAgent.sandboxName.trim() === '') {
      throw new TopicManagementError('conflict', `target Coordinator has no sandbox: ${targetAgentId}`)
    }
    const ensured = await this.deps.ensurePersonalFolder(sourceAgentId)
    const resourceId = ensured.workspace.id
    await this.deps.bind(resourceId, targetAgentId, { mode: 'ro', rebind: true })
    const updated = await this.deps.ensurePersonalFolder(sourceAgentId)
    const binding = updated.workspace.bindings.find(item => item.agentId === targetAgentId)
    const view: CrossTeamCoordinatorShareView = {
      action: 'shared',
      sourceAgentId,
      targetAgentId,
      sourceTeamId: pair.source.id,
      targetTeamId: pair.target.id,
      resourceId,
      mountPath: updated.workspace.mountPath,
      mode: 'ro',
      ...(binding === undefined ? {} : {
        binding: {
          agentId: binding.agentId,
          sandboxName: binding.sandboxName,
          mode: 'ro',
          sandboxStatus: binding.sandboxStatus,
        },
      }),
    }
    await this.audit('shared_topology.cross_team_shared', {
      sourceAgentId,
      targetAgentId,
      sourceTeamId: pair.source.id,
      targetTeamId: pair.target.id,
      resourceId,
      mode: 'ro',
      actor,
    })
    return view
  }

  async revoke(
    input: CrossTeamCoordinatorShareRequest,
    actor = 'owner',
  ): Promise<CrossTeamCoordinatorShareView> {
    const sourceAgentId = requiredAgentId(input?.sourceAgentId, 'sourceAgentId')
    const targetAgentId = requiredAgentId(input?.targetAgentId, 'targetAgentId')
    const sourceTeamIdInput = optionalTeamId(input?.sourceTeamId, 'sourceTeamId')
    const targetTeamIdInput = optionalTeamId(input?.targetTeamId, 'targetTeamId')
    const resourceId = personalSharedResourceId(sourceAgentId)
    const updated = await this.deps.unbind(resourceId, targetAgentId, { rebind: true })
    const binding = updated.bindings.find(item => item.agentId === targetAgentId)
    const view: CrossTeamCoordinatorShareView = {
      action: 'revoked',
      sourceAgentId,
      targetAgentId,
      ...(sourceTeamIdInput === undefined ? {} : { sourceTeamId: sourceTeamIdInput }),
      ...(targetTeamIdInput === undefined ? {} : { targetTeamId: targetTeamIdInput }),
      resourceId,
      mountPath: updated.mountPath,
      mode: 'ro',
      ...(binding === undefined ? {} : {
        binding: {
          agentId: binding.agentId,
          sandboxName: binding.sandboxName,
          mode: 'ro',
          sandboxStatus: binding.sandboxStatus,
        },
      }),
    }
    await this.audit('shared_topology.cross_team_revoked', {
      sourceAgentId,
      targetAgentId,
      ...(sourceTeamIdInput === undefined ? {} : { sourceTeamId: sourceTeamIdInput }),
      ...(targetTeamIdInput === undefined ? {} : { targetTeamId: targetTeamIdInput }),
      resourceId,
      mode: 'ro',
      actor,
    })
    return view
  }

  private resolveTeamPair(input: {
    readonly sourceTeams: readonly AgentGroup[]
    readonly targetTeams: readonly AgentGroup[]
    readonly sourceTeamId?: string
    readonly targetTeamId?: string
  }): { readonly source: AgentGroup; readonly target: AgentGroup } {
    const sourceCandidates = input.sourceTeamId === undefined
      ? input.sourceTeams
      : input.sourceTeams.filter(group => group.id === input.sourceTeamId)
    if (sourceCandidates.length === 0) {
      throw new TopicManagementError('conflict', `source Agent is not the current Coordinator of Team ${input.sourceTeamId ?? '-'}`)
    }
    const targetCandidates = input.targetTeamId === undefined
      ? input.targetTeams
      : input.targetTeams.filter(group => group.id === input.targetTeamId)
    if (targetCandidates.length === 0) {
      throw new TopicManagementError('conflict', `target Agent is not the current Coordinator of Team ${input.targetTeamId ?? '-'}`)
    }
    const pairs: Array<{ readonly source: AgentGroup; readonly target: AgentGroup }> = []
    for (const source of sourceCandidates) {
      for (const target of targetCandidates) {
        if (source.id !== target.id) pairs.push({ source, target })
      }
    }
    if (pairs.length === 0) {
      throw new TopicManagementError('conflict', 'cross-Team share requires two different Teams')
    }
    if (pairs.length > 1) {
      throw new TopicManagementError(
        'conflict',
        'ambiguous cross-Team share; specify sourceTeamId and targetTeamId',
      )
    }
    return pairs[0]!
  }

  private async audit(
    type: 'shared_topology.cross_team_shared' | 'shared_topology.cross_team_revoked',
    payload: {
      readonly sourceAgentId: string
      readonly targetAgentId: string
      readonly sourceTeamId?: string
      readonly targetTeamId?: string
      readonly resourceId: string
      readonly mode: 'ro'
      readonly actor: string
    },
  ): Promise<void> {
    await this.deps.events.append([{
      eventId: this.deps.ids.next('event'),
      aggregateType: 'sandbox',
      aggregateId: payload.resourceId,
      type,
      occurredAt: this.deps.clock.now(),
      payload,
    }]).catch(() => undefined)
  }
}

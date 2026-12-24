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
  readonly groups: Pick<AgentGroupRepository, 'listAll' | 'listMembers'>
  readonly listSharedWorkspaces: () => Promise<readonly SharedWorkspaceView[]>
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

  /**
   * Remove personal-folder read-only mounts that can no longer be justified as
   * a cross-Team Coordinator share.
   *
   * The rule is deliberately conservative:
   * - same-Team personal-folder bindings are left untouched (Team star mounts
   *   and explicit same-Team share2x remain valid);
   * - cross-Team bindings between two current Coordinators of different Teams
   *   stay valid;
   * - every other cross-Team personal-folder binding is revoked and audited.
   *
   * Called after Coordinator switches, member removal and Team archive.
   */
  async reconcileStaleCrossTeamShares(
    actor = 'system:coordinator-reconcile',
  ): Promise<{ readonly revoked: number; readonly failed: readonly string[] }> {
    const activeTeams = (await this.deps.groups.listAll())
      .filter(group => group.kind === 'team' && group.enabled && group.archivedAt === undefined)
    const coordinatorIds = new Set(activeTeams
      .map(group => group.coordinatorAgentId?.trim())
      .filter((agentId): agentId is string => agentId !== undefined && agentId !== ''))
    const memberSets: Set<string>[] = []
    for (const team of activeTeams) {
      const members = await this.deps.groups.listMembers(team.id)
      const set = new Set<string>()
      for (const member of members) {
        if (member.enabled && member.agentId.trim() !== '') set.add(member.agentId.trim())
      }
      if (team.coordinatorAgentId !== undefined && team.coordinatorAgentId.trim() !== '') {
        set.add(team.coordinatorAgentId.trim())
      }
      memberSets.push(set)
    }
    const shareActiveTeam = (left: string, right: string): boolean =>
      memberSets.some(set => set.has(left) && set.has(right))

    const workspaces = await this.deps.listSharedWorkspaces()
    let revoked = 0
    const failed: string[] = []
    for (const workspace of workspaces) {
      const ownerAgentId = workspace.ownerAgentId?.trim()
      if (ownerAgentId === undefined || ownerAgentId === '') continue
      if (personalSharedResourceId(ownerAgentId) !== workspace.id) continue
      for (const binding of workspace.bindings) {
        const targetAgentId = binding.agentId.trim()
        if (targetAgentId === '' || targetAgentId === ownerAgentId) continue
        if (binding.mode !== 'ro') continue
        if (shareActiveTeam(ownerAgentId, targetAgentId)) continue
        if (coordinatorIds.has(ownerAgentId) && coordinatorIds.has(targetAgentId)) continue
        try {
          await this.revoke({ sourceAgentId: ownerAgentId, targetAgentId }, actor)
          revoked += 1
        } catch (error) {
          failed.push(`${ownerAgentId}->${targetAgentId}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    return { revoked, failed }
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

/** Orchestrate creating one team-managed sandbox Agent and attaching it to a TeamGroup. */

import type { AgentGroupRepository, Clock } from '@she/core'
import type { SandboxBrokerClient } from '@she/client'
import { TopicManagementError } from '@she/control'
import {
  isAgentCoordinatorCapable,
  type AgentInstanceView,
  type AgentGroupMemberView,
  type CreateTeamAgentRequest,
  type SandboxSharedMount,
  type SandboxSpec,
  type SandboxView,
  type TeamAgentCreateResultView,
  type UpdateAgentRegistrationRequest,
} from '@she/protocol'
import type { AgentGroupService } from './agent-group-service.js'
import type { TeamLeadGrantService } from './team-lead-grant-service.js'

const SANDBOX_NAME_PATTERN = /^sbx-[a-z0-9][a-z0-9-]{0,59}$/

export interface TeamAgentProvisioningDeps {
  readonly broker: Pick<SandboxBrokerClient, 'create' | 'destroy'>
  /**
   * Optional per-Agent shared-folder hook. Must return the complete mount list
   * for the new sandbox (own personal folder rw plus existing Team folders ro).
   */
  readonly prepareSharedMounts?: (input: {
    readonly teamGroupId: string
    readonly agentId: string
    readonly existingMounts: readonly SandboxSharedMount[]
  }) => Promise<readonly SandboxSharedMount[]>
  /** Fresh runtime probe; must bypass the AgentRuntimeManager health cache. */
  readonly probeAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  readonly updateAgent?: (agentId: string, input: UpdateAgentRegistrationRequest) => Promise<AgentInstanceView | undefined>
  readonly groups: AgentGroupRepository
  readonly groupService: Pick<AgentGroupService, 'addMember' | 'removeMember'>
  readonly teamLeadGrants: Pick<TeamLeadGrantService, 'setTeamCoordinator'>
  readonly clock: Clock
  readonly sleep?: (ms: number) => Promise<void>
  readonly healthTimeoutMs?: number
  readonly healthPollIntervalMs?: number
}

function sandboxSpecWithTeamLabels(spec: SandboxSpec, teamGroupId: string): SandboxSpec {
  return {
    ...spec,
    labels: {
      ...(spec.labels ?? {}),
      'she.team.groupId': teamGroupId,
      'she.team.managed': 'true',
    },
  }
}

export class TeamAgentProvisioningService {
  private readonly sleep: (ms: number) => Promise<void>
  private readonly healthTimeoutMs: number
  private readonly healthPollIntervalMs: number

  constructor(private readonly deps: TeamAgentProvisioningDeps) {
    this.sleep = deps.sleep ?? (async ms => await new Promise(resolvePromise => setTimeout(resolvePromise, ms)))
    this.healthTimeoutMs = deps.healthTimeoutMs ?? 120_000
    this.healthPollIntervalMs = deps.healthPollIntervalMs ?? 2_000
  }

  async createTeamAgent(
    teamGroupId: string,
    input: CreateTeamAgentRequest,
    createdBy: string,
  ): Promise<TeamAgentCreateResultView> {
    const group = await this.deps.groups.get(teamGroupId)
    if (group === undefined) throw new TopicManagementError('not_found', `team group not found: ${teamGroupId}`)
    if (group.kind !== 'team') throw new TopicManagementError('conflict', `group is not a team group: ${teamGroupId}`)
    if (!group.enabled || group.archivedAt !== undefined) {
      throw new TopicManagementError('conflict', `team group is unavailable: ${teamGroupId}`)
    }

    const spec = this.validateSandboxSpec(input)
    const runtime = spec.agentRuntime!
    const makeCoordinator = input.makeCoordinator === true
    if (makeCoordinator && runtime.teamToolsPolicy !== 'coordinator') {
      throw new TopicManagementError(
        'conflict',
        'makeCoordinator requires sandbox.agentRuntime.teamToolsPolicy=coordinator',
      )
    }
    const agentId = `sandbox:${spec.name}:${runtime.kind}`
    let sharedMounts = spec.sharedMounts
    if (this.deps.prepareSharedMounts !== undefined) {
      const prepared = await this.deps.prepareSharedMounts({
        teamGroupId,
        agentId,
        existingMounts: spec.sharedMounts ?? [],
      })
      sharedMounts = prepared.length === 0 ? undefined : [...prepared]
    }

    let sandbox: SandboxView
    try {
      sandbox = await this.deps.broker.create(sandboxSpecWithTeamLabels({
        ...spec,
        ...(sharedMounts === undefined ? {} : { sharedMounts }),
      }, teamGroupId))
    } catch (error) {
      throw new TopicManagementError(
        'conflict',
        `failed to create team agent sandbox ${spec.name}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }

    let member: AgentGroupMemberView | undefined
    try {
      let agent = await this.waitForHealthyAgent(agentId, makeCoordinator)
      if (input.displayName !== undefined && input.displayName.trim() !== '' && this.deps.updateAgent !== undefined) {
        agent = await this.deps.updateAgent(agentId, { displayName: input.displayName.trim() }).catch(() => agent) ?? agent
      }
      member = await this.deps.groupService.addMember(teamGroupId, { agentId, makeCoordinator: false }, createdBy)
      let coordinatorAgentId: string | undefined
      if (makeCoordinator) {
        const coordinator = await this.deps.teamLeadGrants.setTeamCoordinator(teamGroupId, agentId, createdBy)
        coordinatorAgentId = coordinator.coordinatorAgentId
      }
      return {
        groupId: teamGroupId,
        sandbox,
        agent,
        member,
        ...(coordinatorAgentId === undefined ? {} : { coordinatorAgentId }),
      }
    } catch (error) {
      if (member !== undefined) {
        await this.deps.groupService.removeMember(teamGroupId, agentId, createdBy).catch(() => undefined)
      }
      await this.deps.broker.destroy(spec.name, { preserveData: true }).catch(() => undefined)
      throw error
    }
  }

  private validateSandboxSpec(input: CreateTeamAgentRequest): SandboxSpec {
    const spec = input.sandbox
    if (spec === undefined || spec === null || typeof spec !== 'object') {
      throw new TopicManagementError('invalid_request', 'sandbox spec is required')
    }
    const name = typeof spec.name === 'string' ? spec.name.trim() : ''
    if (!SANDBOX_NAME_PATTERN.test(name)) {
      throw new TopicManagementError('invalid_request', 'sandbox.name must match sbx-[a-z0-9-]')
    }
    if (typeof spec.image !== 'string' || spec.image.trim() === '') {
      throw new TopicManagementError('invalid_request', 'sandbox.image is required')
    }
    if (spec.networkMode !== 'egress' && spec.networkMode !== 'egress-proxy' && spec.networkMode !== 'model-proxy') {
      throw new TopicManagementError('invalid_request', 'team agents require egress, egress-proxy or model-proxy networking')
    }
    const runtime = spec.agentRuntime
    if (runtime === undefined || typeof runtime.kind !== 'string' || runtime.kind.trim() === '') {
      throw new TopicManagementError('invalid_request', 'sandbox.agentRuntime.kind is required')
    }
    if (runtime.teamToolsPolicy !== 'worker' && runtime.teamToolsPolicy !== 'coordinator') {
      throw new TopicManagementError(
        'invalid_request',
        'team agents require explicit agentRuntime.teamToolsPolicy=worker or coordinator',
      )
    }
    return {
      ...spec,
      name,
      agentId: typeof spec.agentId === 'string' && spec.agentId.trim() !== '' ? spec.agentId.trim() : runtime.kind.trim(),
      agentRuntime: {
        ...runtime,
        kind: runtime.kind.trim(),
      },
    }
  }

  private async waitForHealthyAgent(agentId: string, requireCoordinator: boolean): Promise<AgentInstanceView> {
    const deadline = this.deps.clock.now() + this.healthTimeoutMs
    let lastReason = 'agent runtime has not been discovered yet'
    while (true) {
      const agent = await this.deps.probeAgent(agentId)
      if (agent !== undefined && agent.enabled && agent.health === 'healthy' && agent.capabilityProfile?.canExecute === true) {
        if (!requireCoordinator || isAgentCoordinatorCapable(agent)) return agent
        lastReason = 'agent is healthy but not coordinator-capable (requires canCoordinate=true and teamTools=full)'
      } else if (agent === undefined) {
        lastReason = 'agent runtime has not been discovered yet'
      } else {
        lastReason = agent.detail ?? `agent health is ${agent.health}`
      }
      if (this.deps.clock.now() >= deadline) {
        throw new TopicManagementError(
          'conflict',
          `team agent ${agentId} did not become healthy within ${String(this.healthTimeoutMs)}ms: ${lastReason}`,
        )
      }
      await this.sleep(this.healthPollIntervalMs)
    }
  }
}

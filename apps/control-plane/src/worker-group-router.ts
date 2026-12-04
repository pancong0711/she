/** Deterministic WorkerGroup selection for task submission. */

import type { AgentGroupRepository, TaskRepository, WorkerGrantRepository } from '@she/core'
import { TopicManagementError } from '@she/control'
import type { AgentInstanceView, TaskRoutingView, TaskWorkerTargetView } from '@she/protocol'

export interface WorkerGroupRouterDeps {
  readonly groups: AgentGroupRepository
  readonly tasks: TaskRepository
  readonly workerGrants: WorkerGrantRepository
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  readonly now: () => number
}

export interface WorkerGroupRouteInput {
  readonly groupId: string
  readonly requiredCapabilities?: readonly string[]
  readonly grantId?: string
  readonly publicWorkerOptIn?: boolean
}

export class WorkerGroupRouter {
  constructor(private readonly deps: WorkerGroupRouterDeps) {}

  async route(input: WorkerGroupRouteInput): Promise<{ readonly routing: TaskRoutingView; readonly agent: AgentInstanceView }> {
    const groupId = input.groupId.trim()
    if (groupId === '') throw new TopicManagementError('invalid_request', 'worker group id must not be empty')
    const group = await this.deps.groups.get(groupId)
    if (group === undefined) throw new TopicManagementError('not_found', `worker group not found: ${groupId}`)
    if (group.kind !== 'worker') throw new TopicManagementError('conflict', `agent group is not a worker group: ${groupId}`)
    if (!group.enabled) throw new TopicManagementError('conflict', `worker group is disabled: ${groupId}`)
    const required = [...new Set(input.requiredCapabilities ?? [])]
    for (const capability of required) {
      if (capability.trim() === '') throw new TopicManagementError('invalid_request', 'requiredCapabilities must not contain empty values')
    }
    if (group.capabilities.length > 0 && required.some(capability => !group.capabilities.includes(capability))) {
      throw new TopicManagementError('conflict', `worker group ${groupId} does not declare required capabilities: ${required.join(', ')}`)
    }
    let workerGrantId: string | undefined
    if (group.scope.kind === 'shared') {
      if (input.publicWorkerOptIn !== true) {
        throw new TopicManagementError('conflict', `public worker pool ${groupId} requires explicit user opt-in`)
      }
      const grantId = input.grantId?.trim() ?? ''
      if (grantId === '') throw new TopicManagementError('conflict', `public worker pool ${groupId} requires an explicit worker grant`)
      const grant = await this.deps.workerGrants.get(grantId)
      if (grant === undefined || !grant.enabled || grant.groupId !== groupId) {
        throw new TopicManagementError('conflict', `worker grant ${grantId} is missing, disabled or belongs to another pool`)
      }
      const now = this.deps.now()
      if (grant.expiresAt !== undefined && grant.expiresAt <= now) {
        throw new TopicManagementError('conflict', `worker grant ${grantId} has expired`)
      }
      if (required.some(capability => !grant.allowedCapabilities.includes(capability))) {
        throw new TopicManagementError('conflict', `worker grant ${grantId} does not allow required capabilities: ${required.join(', ')}`)
      }
      workerGrantId = grant.id
    } else if (input.grantId !== undefined || input.publicWorkerOptIn === true) {
      throw new TopicManagementError('invalid_request', 'grantId/publicWorkerOptIn are only valid for shared public worker pools')
    }

    const members = (await this.deps.groups.listMembers(groupId)).filter(member => member.enabled)
    const loads = new Map((await this.deps.tasks.summarizeActiveByAgent()).map(load => [load.agentId, load]))
    const requestedTarget: TaskWorkerTargetView = { kind: 'worker_group', groupId, selection: 'one' }
    const candidates: { agent: AgentInstanceView; activeTasks: number; weight: number; lastAssignedAt: number | null }[] = []
    for (const member of members) {
      const agent = await this.deps.getAgent(member.agentId)
      if (agent === undefined || !agent.enabled) continue
      if (agent.agentRole !== 'worker') continue
      if (!agent.capabilities.includes('agent.prompt')) continue
      if (required.some(capability => !agent.capabilities.includes(capability))) continue
      const load = loads.get(agent.id)
      candidates.push({
        agent,
        activeTasks: load?.activeTasks ?? 0,
        weight: member.weight ?? 1,
        lastAssignedAt: load?.lastAssignedAt ?? null,
      })
    }
    if (candidates.length === 0) {
      throw new TopicManagementError('conflict', `worker group ${groupId} has no enabled healthy worker with required capabilities`)
    }
    candidates.sort((left, right) => {
      const leftScore = left.activeTasks / left.weight
      const rightScore = right.activeTasks / right.weight
      if (leftScore !== rightScore) return leftScore - rightScore
      if (left.lastAssignedAt !== right.lastAssignedAt) {
        if (left.lastAssignedAt === null) return -1
        if (right.lastAssignedAt === null) return 1
        return left.lastAssignedAt - right.lastAssignedAt
      }
      return left.agent.id.localeCompare(right.agent.id)
    })
    const selected = candidates[0]!
    return {
      routing: {
        requestedTarget,
        selectedAgentId: selected.agent.id,
        selectedGroupId: groupId,
        ...(workerGrantId === undefined ? {} : { workerGrantId }),
        selectionReason: `least-queue:${String(selected.activeTasks)}/${String(selected.weight)}`,
        selectedAt: this.deps.now(),
      },
      agent: selected.agent,
    }
  }
}

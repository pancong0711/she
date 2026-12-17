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

const ACTIVE_TASK_STATUSES = ['dispatching', 'submitted', 'running'] as const

export class WorkerGroupRouter {
  constructor(private readonly deps: WorkerGroupRouterDeps) {}

  /**
   * Re-check quota limits inside the caller's write transaction. This method
   * performs DB-only reads/writes and must not call getAgent()/network probes.
   */
  async assertCapacity(input: { readonly groupId: string; readonly grantId?: string }): Promise<void> {
    const groupId = input.groupId.trim()
    const group = await this.deps.groups.get(groupId)
    if (group === undefined) throw new TopicManagementError('not_found', `worker group not found: ${groupId}`)
    if (group.kind !== 'worker' || !group.enabled) throw new TopicManagementError('conflict', `worker group is unavailable: ${groupId}`)
    const groupMax = group.schedulingPolicy?.maxConcurrentTasks
    if (groupMax !== undefined) {
      const active = await this.countByTargetGroup(groupId, ACTIVE_TASK_STATUSES)
      if (active >= groupMax) {
        throw new TopicManagementError('conflict', `worker group ${groupId} has reached maxConcurrentTasks=${String(groupMax)}`)
      }
    }
    if (group.scope.kind !== 'shared' || input.grantId === undefined) return
    const grant = await this.deps.workerGrants.get(input.grantId)
    if (grant === undefined || !grant.enabled || grant.groupId !== groupId) {
      throw new TopicManagementError('conflict', `worker grant ${input.grantId} is missing or disabled`)
    }
    if (grant.expiresAt !== undefined && grant.expiresAt <= this.deps.now()) {
      throw new TopicManagementError('conflict', `worker grant ${grant.id} has expired`)
    }
    const [active, queued] = await Promise.all([
      this.countByWorkerGrant(grant.id, ACTIVE_TASK_STATUSES),
      this.countByWorkerGrant(grant.id, ['queued']),
    ])
    if (active >= grant.maxConcurrentTasks) {
      throw new TopicManagementError('conflict', `worker grant ${grant.id} has reached maxConcurrentTasks=${String(grant.maxConcurrentTasks)}`)
    }
    if (queued >= grant.maxQueuedTasks) {
      throw new TopicManagementError('conflict', `worker grant ${grant.id} has reached maxQueuedTasks=${String(grant.maxQueuedTasks)}`)
    }
  }

  async route(input: WorkerGroupRouteInput): Promise<{
    readonly routing: TaskRoutingView
    readonly agent: AgentInstanceView
    /** Internal priority hint from a high-priority public WorkerGrant. */
    readonly priorityHint?: 'interactive'
  }> {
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
    let grantPriority: 'normal' | 'high' | undefined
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
      const [grantActive, grantQueued] = await Promise.all([
        this.countByWorkerGrant(grant.id, ACTIVE_TASK_STATUSES),
        this.countByWorkerGrant(grant.id, ['queued']),
      ])
      if (grantActive >= grant.maxConcurrentTasks) {
        throw new TopicManagementError('conflict', `worker grant ${grantId} has reached maxConcurrentTasks=${String(grant.maxConcurrentTasks)}`)
      }
      if (grantQueued >= grant.maxQueuedTasks) {
        throw new TopicManagementError('conflict', `worker grant ${grantId} has reached maxQueuedTasks=${String(grant.maxQueuedTasks)}`)
      }
      workerGrantId = grant.id
      grantPriority = grant.priority
    } else if (input.grantId !== undefined || input.publicWorkerOptIn === true) {
      throw new TopicManagementError('invalid_request', 'grantId/publicWorkerOptIn are only valid for shared public worker pools')
    }

    const groupMaxConcurrent = group.schedulingPolicy?.maxConcurrentTasks
    if (groupMaxConcurrent !== undefined) {
      const groupActive = await this.countByTargetGroup(groupId, ACTIVE_TASK_STATUSES)
      if (groupActive >= groupMaxConcurrent) {
        throw new TopicManagementError('conflict', `worker group ${groupId} has reached maxConcurrentTasks=${String(groupMaxConcurrent)}`)
      }
    }

    const members = (await this.deps.groups.listMembers(groupId)).filter(member => member.enabled)
    const loads = new Map((await this.deps.tasks.summarizeActiveByAgent()).map(load => [load.agentId, load]))
    const requestedTarget: TaskWorkerTargetView = { kind: 'worker_group', groupId, selection: 'one' }
    const candidates: { agent: AgentInstanceView; activeTasks: number; weight: number; lastAssignedAt: number | null }[] = []
    for (const member of members) {
      const agent = await this.deps.getAgent(member.agentId)
      if (agent === undefined || !agent.enabled) continue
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
        selectionReason: `${grantPriority === 'high' ? 'grant-priority:high;' : ''}least-queue:${String(selected.activeTasks)}/${String(selected.weight)}`,
        selectedAt: this.deps.now(),
      },
      agent: selected.agent,
      ...(grantPriority === 'high' ? { priorityHint: 'interactive' as const } : {}),
    }
  }

  private async countByTargetGroup(groupId: string, statuses: readonly import('@she/core').Task['status'][]): Promise<number> {
    if (this.deps.tasks.countByTargetGroup !== undefined) {
      return await this.deps.tasks.countByTargetGroup(groupId, statuses)
    }
    const wanted = new Set(statuses)
    return (await this.deps.tasks.listAll()).filter(task => task.targetGroupId === groupId && wanted.has(task.status)).length
  }

  private async countByWorkerGrant(workerGrantId: string, statuses: readonly import('@she/core').Task['status'][]): Promise<number> {
    if (this.deps.tasks.countByWorkerGrant !== undefined) {
      return await this.deps.tasks.countByWorkerGrant(workerGrantId, statuses)
    }
    const wanted = new Set(statuses)
    return (await this.deps.tasks.listAll()).filter(task => task.workerGrantId === workerGrantId && wanted.has(task.status)).length
  }
}

/** Read-only TeamGroup authorization aggregation for the PWA Team workspace. */

import type { ApprovalGrantRepository } from '@she/approval'
import type { AgentGroupRepository, Clock, TaskExecutionGrantRepository } from '@she/core'
import { approvalGrantView, taskExecutionGrantView, TopicManagementError } from '@she/control'
import type { TeamAuthorizationSummaryView, WorkerGrantView } from '@she/protocol'

export interface TeamAuthorizationQueryServiceDeps {
  readonly groups: AgentGroupRepository
  readonly approvals: ApprovalGrantRepository
  readonly taskExecutionGrants: TaskExecutionGrantRepository
  readonly listWorkerGrants: () => Promise<readonly WorkerGrantView[]>
  readonly clock: Clock
}

export class TeamAuthorizationQueryService {
  constructor(private readonly deps: TeamAuthorizationQueryServiceDeps) {}

  async get(teamGroupId: string): Promise<TeamAuthorizationSummaryView> {
    const id = teamGroupId.trim()
    if (id === '') throw new TopicManagementError('invalid_request', 'teamGroupId is required')
    const group = await this.deps.groups.get(id)
    if (group === undefined) throw new TopicManagementError('not_found', `agent group not found: ${id}`)
    if (group.kind !== 'team') throw new TopicManagementError('conflict', `agent group is not a team group: ${id}`)

    const teamMembers = await this.deps.groups.listMembers(id)
    const teamAgentIds = new Set(teamMembers.map(member => member.agentId))
    const allGroups = await this.deps.groups.listAll()
    const relatedWorkerGroups: Array<{ groupId: string; name: string; capabilities: readonly string[] }> = []
    for (const candidate of allGroups) {
      if (candidate.kind !== 'worker' || candidate.scope.kind !== 'shared') continue
      const members = await this.deps.groups.listMembers(candidate.id)
      if (!members.some(member => teamAgentIds.has(member.agentId))) continue
      relatedWorkerGroups.push({
        groupId: candidate.id,
        name: candidate.name,
        capabilities: candidate.capabilities,
      })
    }
    const relatedIds = new Set(relatedWorkerGroups.map(groupRow => groupRow.groupId))
    const [approvalRecords, executionRecords, workerGrants] = await Promise.all([
      this.deps.approvals.listAll(),
      this.deps.taskExecutionGrants.listAll(),
      this.deps.listWorkerGrants(),
    ])
    return {
      schema: 1,
      teamGroupId: id,
      ...(group.topicId === undefined ? {} : { topicId: group.topicId }),
      approvalGrants: approvalRecords
        .filter(grant => grant.teamGroupId === id)
        .sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0))
        .map(approvalGrantView),
      taskExecutionGrants: group.topicId === undefined
        ? []
        : executionRecords
            .filter(grant => grant.topicId === group.topicId)
            .sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0))
            .map(taskExecutionGrantView),
      workerGrants: workerGrants
        .filter(grant => relatedIds.has(grant.groupId))
        .sort((left, right) => right.updatedAt - left.updatedAt),
      relatedWorkerGroups: relatedWorkerGroups.sort((left, right) => left.name.localeCompare(right.name)),
      generatedAt: this.deps.clock.now(),
    }
  }
}

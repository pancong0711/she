import { describe, expect, it } from 'vitest'
import { InMemoryApprovalGrantStore } from '@she/approval'
import {
  InMemoryAgentGroupRepository,
  InMemoryTaskExecutionGrantStore,
} from '@she/control'
import type { AgentGroup, AgentGroupMember, TaskExecutionGrant } from '@she/core'
import type { WorkerGrantView } from '@she/protocol'
import { TeamAuthorizationQueryService } from '../src/team-authorization-query-service.js'

function group(input: Partial<AgentGroup> & Pick<AgentGroup, 'id' | 'name' | 'kind'>): AgentGroup {
  return {
    id: input.id,
    schema: 1,
    name: input.name,
    kind: input.kind,
    scope: input.scope ?? { kind: 'owner' },
    visibility: input.visibility ?? 'private',
    capabilities: input.capabilities ?? [],
    enabled: input.enabled ?? true,
    createdBy: 'owner',
    createdAt: input.createdAt ?? 1,
    updatedAt: input.updatedAt ?? 1,
    ...(input.topicId === undefined ? {} : { topicId: input.topicId }),
  }
}

function member(groupId: string, agentId: string): AgentGroupMember {
  return { groupId, agentId, enabled: true, addedBy: 'owner', addedAt: 1 }
}

describe('TeamAuthorizationQueryService', () => {
  it('aggregates team-scoped grants and related shared worker pool grants', async () => {
    const groups = new InMemoryAgentGroupRepository()
    const approvals = new InMemoryApprovalGrantStore()
    const executionGrants = new InMemoryTaskExecutionGrantStore()
    await groups.save(group({ id: 'team-1', name: 'Team One', kind: 'team', topicId: 'topic-1' }))
    await groups.save(group({ id: 'worker-pool-1', name: 'Shared Workers', kind: 'worker', scope: { kind: 'shared' }, visibility: 'public' }))
    await groups.save(group({ id: 'worker-pool-2', name: 'Unrelated Workers', kind: 'worker', scope: { kind: 'shared' }, visibility: 'public' }))
    await groups.saveMember(member('team-1', 'agent-a'))
    await groups.saveMember(member('worker-pool-1', 'agent-a'))
    await groups.saveMember(member('worker-pool-2', 'agent-z'))
    await approvals.save({
      grantId: 'approval-1',
      teamGroupId: 'team-1',
      granteeAgentId: 'agent-a',
      scope: { toolKinds: ['bash'], maxRisk: 'low' },
      expiresAt: 10_000,
      createdBy: 'owner',
      createdAt: 1,
    })
    const execution: TaskExecutionGrant = {
      grantId: 'execution-1',
      granteeAgentId: 'agent-a',
      topicId: 'topic-1',
      allowedRisk: 'low',
      expiresAt: 10_000,
      createdBy: 'owner',
      createdAt: 1,
    }
    await executionGrants.save(execution)
    const workerGrant: WorkerGrantView = {
      id: 'worker-grant-1',
      schema: 1,
      groupId: 'worker-pool-1',
      principalId: 'principal-a',
      tenantId: 'owner',
      allowedCapabilities: ['agent.prompt'],
      maxConcurrentTasks: 2,
      maxQueuedTasks: 10,
      priority: 'normal',
      enabled: true,
      createdBy: 'owner',
      createdAt: 1,
      updatedAt: 1,
    }
    const service = new TeamAuthorizationQueryService({
      groups,
      approvals,
      taskExecutionGrants: executionGrants,
      listWorkerGrants: async () => [workerGrant],
      clock: { now: () => 5_000 },
    })
    await expect(service.get('team-1')).resolves.toMatchObject({
      schema: 1,
      teamGroupId: 'team-1',
      topicId: 'topic-1',
      approvalGrants: [{ grantId: 'approval-1' }],
      taskExecutionGrants: [{ grantId: 'execution-1' }],
      workerGrants: [{ id: 'worker-grant-1' }],
      relatedWorkerGroups: [{ groupId: 'worker-pool-1', name: 'Shared Workers' }],
      generatedAt: 5_000,
    })
  })

  it('rejects missing or non-team groups', async () => {
    const groups = new InMemoryAgentGroupRepository()
    await groups.save(group({ id: 'worker-1', name: 'Worker', kind: 'worker' }))
    const service = new TeamAuthorizationQueryService({
      groups,
      approvals: new InMemoryApprovalGrantStore(),
      taskExecutionGrants: new InMemoryTaskExecutionGrantStore(),
      listWorkerGrants: async () => [],
      clock: { now: () => 1 },
    })
    await expect(service.get('missing')).rejects.toMatchObject({ code: 'not_found' })
    await expect(service.get('worker-1')).rejects.toMatchObject({ code: 'conflict' })
  })
})

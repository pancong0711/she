import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentGroupRepository,
  InMemoryTaskRepository,
  InMemoryWorkerGrantRepository,
} from '@she/control'
import type { Task } from '@she/core'
import type { AgentInstanceView } from '@she/protocol'
import { WorkerGroupRouter } from '../src/worker-group-router.js'

function agent(id: string, role: 'secretary' | 'worker' = 'worker', capabilities: readonly string[] = ['agent.prompt']): AgentInstanceView {
  return {
    id,
    displayName: id,
    kind: 'dsh',
    adapterId: 'dsh',
    runtime: 'sandbox',
    health: 'healthy',
    enabled: true,
    agentRole: role,
    capabilities,
  }
}

function task(id: string, agentId: string, status: Task['status'], createdAt: number): Task {
  return {
    id,
    topicId: 'topic-1',
    seq: Number(id.replace(/\D/g, '')) || 1,
    status,
    priority: 'interactive',
    risk: 'workspace-write',
    requestHash: 'a'.repeat(64),
    requestExcerpt: id,
    idempotencyKey: null,
    attachments: [],
    originMessageId: null,
    lastReportMessageId: null,
    agentSessionId: null,
    sandboxName: null,
    agentId,
    reportArtifactId: null,
    error: null,
    createdAt,
    updatedAt: createdAt,
    startedAt: null,
    finishedAt: null,
  }
}

async function setup() {
  const groups = new InMemoryAgentGroupRepository()
  const workerGrants = new InMemoryWorkerGrantRepository()
  const tasks = new InMemoryTaskRepository()
  const agents = new Map<string, AgentInstanceView>([
    ['worker-a', agent('worker-a')],
    ['worker-b', agent('worker-b')],
    ['worker-c', agent('worker-c', 'worker', ['agent.prompt', 'workspace.write'])],
    ['secretary-a', agent('secretary-a', 'secretary')],
    ['disabled-worker', { ...agent('disabled-worker'), enabled: false }],
  ])
  await groups.save({
    id: 'wg-builder', schema: 1, name: 'Builders', kind: 'worker', scope: { kind: 'owner' },
    visibility: 'private', capabilities: ['agent.prompt'], enabled: true,
    createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
  })
  await groups.saveMember({ groupId: 'wg-builder', agentId: 'worker-a', enabled: true, weight: 1, addedBy: 'owner', addedAt: 1_001 })
  await groups.saveMember({ groupId: 'wg-builder', agentId: 'worker-b', enabled: true, weight: 1, addedBy: 'owner', addedAt: 1_002 })
  await groups.saveMember({ groupId: 'wg-builder', agentId: 'worker-c', enabled: true, weight: 1, addedBy: 'owner', addedAt: 1_003 })
  await groups.saveMember({ groupId: 'wg-builder', agentId: 'disabled-worker', enabled: true, weight: 1, addedBy: 'owner', addedAt: 1_005 })
  const router = new WorkerGroupRouter({
    groups,
    tasks,
    workerGrants,
    getAgent: async agentId => agents.get(agentId),
    now: () => 2_000,
  })
  return { groups, workerGrants, tasks, router }
}

describe('WorkerGroupRouter', () => {
  it('selects the least-loaded eligible worker deterministically', async () => {
    const { tasks, router } = await setup()
    await tasks.save(task('task-1', 'worker-a', 'running', 1_100))
    await tasks.save(task('task-2', 'worker-a', 'queued', 1_200))
    await tasks.save(task('task-3', 'worker-b', 'running', 1_300))
    const result = await router.route({ groupId: 'wg-builder', requiredCapabilities: ['agent.prompt'] })
    expect(result.agent.id).toBe('worker-c')
    expect(result.routing).toMatchObject({
      requestedTarget: { kind: 'worker_group', groupId: 'wg-builder', selection: 'one' },
      selectedAgentId: 'worker-c',
      selectedGroupId: 'wg-builder',
      selectionReason: 'least-queue:0/1',
      selectedAt: 2_000,
    })
  })

  it('uses lastAssignedAt and agentId as stable tie breakers', async () => {
    const { tasks, router } = await setup()
    await tasks.save(task('task-1', 'worker-a', 'succeeded', 1_100))
    await tasks.save(task('task-2', 'worker-b', 'succeeded', 1_200))
    await tasks.save(task('task-3', 'worker-c', 'succeeded', 1_300))
    const result = await router.route({ groupId: 'wg-builder' })
    expect(result.agent.id).toBe('worker-a')
  })

  it('fails closed for missing, non-worker, disabled and public groups', async () => {
    const { groups, router } = await setup()
    await expect(router.route({ groupId: 'missing' })).rejects.toMatchObject({ code: 'not_found' })
    await groups.save({
      id: 'sg-team', schema: 1, name: 'Team', kind: 'secretary', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    await expect(router.route({ groupId: 'sg-team' })).rejects.toMatchObject({ code: 'conflict' })
    await groups.save({
      id: 'wg-public', schema: 1, name: 'Public', kind: 'worker', scope: { kind: 'shared' },
      visibility: 'public', capabilities: ['agent.prompt'], enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    await expect(router.route({ groupId: 'wg-public' })).rejects.toMatchObject({ code: 'conflict' })
    await expect(router.route({ groupId: 'wg-public', publicWorkerOptIn: true })).rejects.toMatchObject({ code: 'conflict' })
    await groups.save({
      id: 'wg-disabled', schema: 1, name: 'Disabled', kind: 'worker', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: false, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    await expect(router.route({ groupId: 'wg-disabled' })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('routes an explicitly opted-in public pool only with a matching active grant', async () => {
    const { groups, workerGrants, router } = await setup()
    await groups.save({
      id: 'wg-public', schema: 1, name: 'Public', kind: 'worker', scope: { kind: 'shared' },
      visibility: 'public', capabilities: ['agent.prompt'], enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    await groups.saveMember({ groupId: 'wg-public', agentId: 'worker-c', enabled: true, weight: 1, addedBy: 'owner', addedAt: 1_001 })
    await workerGrants.save({
      id: 'grant-public', schema: 1, groupId: 'wg-public', principalId: 'user-a', tenantId: 'tenant-a',
      allowedCapabilities: ['agent.prompt'], maxConcurrentTasks: 2, maxQueuedTasks: 10, priority: 'normal',
      enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    const result = await router.route({
      groupId: 'wg-public',
      publicWorkerOptIn: true,
      grantId: 'grant-public',
      requiredCapabilities: ['agent.prompt'],
    })
    expect(result.agent.id).toBe('worker-c')
    expect(result.routing.workerGrantId).toBe('grant-public')
  })

  it('requires requested capabilities to be available on both group and worker', async () => {
    const { router } = await setup()
    await expect(router.route({ groupId: 'wg-builder', requiredCapabilities: ['workspace.write'] }))
      .rejects.toMatchObject({ code: 'conflict' })
  })

  it('enforces worker-group and WorkerGrant concurrency and queue limits', async () => {
    const { groups, tasks, workerGrants, router } = await setup()
    await groups.save({
      ...(await groups.get('wg-builder'))!,
      schedulingPolicy: { strategy: 'least-queue', maxConcurrentTasks: 1 },
    })
    await tasks.save({ ...task('task-running', 'worker-a', 'running', 1_100), targetGroupId: 'wg-builder' })
    await expect(router.route({ groupId: 'wg-builder' })).rejects.toMatchObject({ code: 'conflict' })
    await expect(router.assertCapacity({ groupId: 'wg-builder' })).rejects.toMatchObject({ code: 'conflict' })

    await groups.save({
      id: 'wg-public', schema: 1, name: 'Public', kind: 'worker', scope: { kind: 'shared' },
      visibility: 'public', capabilities: ['agent.prompt'], enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    await groups.saveMember({ groupId: 'wg-public', agentId: 'worker-c', enabled: true, weight: 1, addedBy: 'owner', addedAt: 1_001 })
    await workerGrants.save({
      id: 'grant-public', schema: 1, groupId: 'wg-public', principalId: 'user-a', tenantId: 'tenant-a',
      allowedCapabilities: ['agent.prompt'], maxConcurrentTasks: 1, maxQueuedTasks: 1, priority: 'normal',
      enabled: true, createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
    })
    const queued = { ...task('task-queued', 'worker-c', 'queued', 1_200), targetGroupId: 'wg-public', workerGrantId: 'grant-public' }
    await tasks.save(queued)
    await expect(router.route({
      groupId: 'wg-public', publicWorkerOptIn: true, grantId: 'grant-public',
    })).rejects.toMatchObject({ code: 'conflict' })
  })

})

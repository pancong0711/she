import { describe, expect, it } from 'vitest'
import {
  InMemoryAgentGroupRepository,
  InMemoryEventStore,
  InMemoryTaskRepository,
  InMemoryWorkerDataLeaseRepository,
  SequentialIdGenerator,
} from '@she/control'
import type { Task, WorkerDataPolicy } from '@she/core'
import type { AgentInstanceView } from '@she/protocol'
import { WorkerDataLifecycleService } from '../src/worker-data-lifecycle-service.js'

const policy: WorkerDataPolicy = {
  mode: 'ephemeral',
  retentionMs: 1_000,
  scrubScopes: ['scratch', 'cache', 'outbox'],
  restartAfterScrub: true,
  allowFollowUpWithinTtl: true,
}

function task(id: string, status: Task['status'], overrides: Partial<Task> = {}): Task {
  return {
    id,
    topicId: 'topic-1',
    seq: 1,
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
    agentId: 'worker-a',
    targetGroupId: 'wg-shared',
    reportArtifactId: null,
    error: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    startedAt: null,
    finishedAt: null,
    ...overrides,
  }
}

const agent: AgentInstanceView = {
  id: 'worker-a',
  displayName: 'worker-a',
  kind: 'dsh',
  adapterId: 'dsh',
  runtime: 'sandbox',
  sandboxName: 'sbx-worker-a',
  health: 'healthy',
  enabled: true,
  agentRole: 'worker',
  capabilities: ['agent.prompt'],
}

async function setup(
  scrubImpl?: (sandboxName: string, policy: WorkerDataPolicy) => Promise<void>,
  beforeScrub?: (lease: import('@she/core').WorkerDataLease) => Promise<void>,
) {
  const groups = new InMemoryAgentGroupRepository()
  const leases = new InMemoryWorkerDataLeaseRepository()
  const tasks = new InMemoryTaskRepository()
  const events = new InMemoryEventStore()
  const ids = new SequentialIdGenerator()
  let now = 1_000
  const scrubbed: string[] = []
  await groups.save({
    id: 'wg-shared', schema: 1, name: 'Shared', kind: 'worker', scope: { kind: 'shared' },
    visibility: 'public', capabilities: ['agent.prompt'], enabled: true, dataPolicy: policy,
    createdBy: 'owner', createdAt: 1_000, updatedAt: 1_000,
  })
  const service = new WorkerDataLifecycleService({
    clock: { now: () => now },
    ids,
    groups,
    leases,
    tasks,
    events,
    getAgent: async agentId => agentId === agent.id ? agent : undefined,
    scrubData: scrubImpl ?? (async (sandboxName) => { scrubbed.push(sandboxName) }),
    ...(beforeScrub === undefined ? {} : { beforeScrub }),
    pollIntervalMs: 1_000,
    retryDelayMs: 2_000,
    maxAttempts: 2,
  })
  return {
    service, groups, leases, tasks, events, scrubbed,
    advance: (ms: number) => { now += ms },
    now: () => now,
  }
}

describe('WorkerDataLifecycleService', () => {
  it('seals a completed shared-worker task and scrubs it after the TTL', async () => {
    const { service, leases, events, scrubbed, advance } = await setup()
    const completed = task('task-1', 'succeeded')
    await service.onTaskTerminal(completed)
    expect(await leases.getByTaskId('task-1')).toMatchObject({
      state: 'sealed', agentId: 'worker-a', sandboxName: 'sbx-worker-a', attempts: 0,
    })
    expect(scrubbed).toEqual([])
    advance(1_001)
    const reaped = await service.reapDue()
    expect(reaped).toMatchObject([{ taskId: 'task-1', state: 'cleaned', attempts: 1 }])
    expect(scrubbed).toEqual(['sbx-worker-a'])
    expect((await events.readAfter(null)).events.map(item => item.event.type)).toEqual([
      'worker_data.sealed',
      'worker_data.cleaned',
    ])
  })

  it('defers cleanup while the same worker still has an active task', async () => {
    const { service, tasks, leases, scrubbed, advance, now } = await setup()
    await tasks.save(task('task-1', 'succeeded'))
    await tasks.save(task('task-2', 'running', { seq: 2 }))
    await service.onTaskTerminal(task('task-1', 'succeeded'))
    advance(1_001)
    await service.reapDue()
    expect(scrubbed).toEqual([])
    expect((await leases.getByTaskId('task-1'))?.expiresAt).toBe(now() + 1_000)
  })

  it('keeps failed cleanup retryable and records metadata-only failure', async () => {
    const { service, leases, events, advance } = await setup(async () => {
      throw new Error('broker unavailable')
    })
    await service.onTaskTerminal(task('task-1', 'succeeded'))
    advance(1_001)
    await expect(service.reapDue()).resolves.toMatchObject([{ state: 'sealed', attempts: 1, lastError: 'broker unavailable' }])
    const lease = await leases.getByTaskId('task-1')
    expect(lease).toMatchObject({ state: 'sealed', attempts: 1, lastError: 'broker unavailable' })
    expect(lease?.expiresAt).toBeGreaterThan(1_001)
    expect((await events.readAfter(null)).events.some(item => item.event.type === 'worker_data.cleanup_failed')).toBe(true)
  })
  it('defers cleanup while a group backup hold is active', async () => {
    let held = true
    const { service, leases, scrubbed, advance } = await setup(undefined, async () => {
      if (held) throw new Error('group backup hold active: job-1')
    })
    await service.onTaskTerminal(task('task-1', 'succeeded'))
    advance(1_001)
    await expect(service.reapDue()).resolves.toMatchObject([{ state: 'sealed', attempts: 1, lastError: 'group backup hold active: job-1' }])
    expect(scrubbed).toEqual([])
    expect(await leases.getByTaskId('task-1')).toMatchObject({ state: 'sealed' })
    held = false
    advance(2_001)
    await expect(service.reapDue()).resolves.toMatchObject([{ taskId: 'task-1', state: 'cleaned', attempts: 2 }])
    expect(scrubbed).toEqual(['sbx-worker-a'])
  })

})

import { describe, expect, it } from 'vitest'
import { InMemoryAgentGroupRepository, InMemoryEventStore } from '@she/control'
import type { AgentInstanceView, SandboxApplySettingsRequest, SandboxApplySettingsResult, SandboxBatchLifecycleRequest, SandboxSharedMount, SandboxView } from '@she/protocol'
import { KeyedAsyncLock } from '../src/keyed-async-lock.js'
import { SandboxBatchLifecycleService, type SandboxBatchLifecycleBroker } from '../src/sandbox-batch-lifecycle-service.js'

function agentView(agentId: string, sandboxName: string): AgentInstanceView {
  return {
    id: agentId,
    displayName: agentId,
    kind: 'dsh',
    adapterId: 'dsh',
    runtime: 'sandbox',
    sandboxName,
    health: 'healthy',
    enabled: true,
    capabilities: ['agent.prompt'],
  }
}

function sandboxView(name: string, status: SandboxView['status'] = 'running'): SandboxView {
  return {
    name,
    role: 'worker',
    agentId: 'dsh',
    status,
    networkMode: 'egress',
    agentRuntime: {
      kind: 'dsh',
      mode: 'command',
      state: status === 'running' ? 'running' : 'stopped',
    },
  }
}

class FakeBroker implements SandboxBatchLifecycleBroker {
  readonly sandboxes = new Map<string, SandboxView>()
  readonly calls: string[] = []
  readonly fail = new Set<string>()

  async list(): Promise<readonly SandboxView[]> {
    return [...this.sandboxes.values()]
  }

  async inspect(name: string): Promise<SandboxView | undefined> {
    return this.sandboxes.get(name)
  }

  async restart(name: string): Promise<SandboxView> {
    this.calls.push(`restart:${name}`)
    if (this.fail.has(`restart:${name}`)) throw new Error(`restart failed: ${name}`)
    return this.sandboxes.get(name)!
  }

  async stop(name: string): Promise<SandboxView> {
    this.calls.push(`stop:${name}`)
    const current = this.sandboxes.get(name)!
    const next = { ...current, status: 'stopped' as const }
    this.sandboxes.set(name, next)
    return next
  }

  async start(name: string): Promise<SandboxView> {
    this.calls.push(`start:${name}`)
    const current = this.sandboxes.get(name)!
    const next = { ...current, status: 'running' as const }
    this.sandboxes.set(name, next)
    return next
  }

  async applySettings(name: string, input: SandboxApplySettingsRequest): Promise<SandboxApplySettingsResult> {
    this.calls.push(`apply:${name}`)
    if (this.fail.has(`apply:${name}`)) throw new Error(`apply failed: ${name}`)
    const current = this.sandboxes.get(name)!
    const sharedMounts = input.settings.sharedMounts === undefined
      ? current.sharedMounts
      : input.settings.sharedMounts.map(mount => ({
          resourceId: mount.resourceId,
          mountPath: `/shared/${mount.resourceId}`,
          readOnly: mount.readOnly !== false,
        }))
    const next: SandboxView = {
      ...current,
      status: input.startAfterApply === false ? 'stopped' : 'running',
      ...(sharedMounts === undefined ? {} : { sharedMounts }),
    }
    this.sandboxes.set(name, next)
    return {
      status: 'applied',
      sandbox: next,
      appliedChanges: Object.keys(input.settings),
      preservedData: ['/home/agent', '/workspace'],
      recreated: ['main-container'],
      sharedMounts: {
        before: (current.sharedMounts ?? []).map(mount => ({ resourceId: mount.resourceId, readOnly: mount.readOnly })),
        after: (sharedMounts ?? []).map(mount => ({ resourceId: mount.resourceId, readOnly: mount.readOnly })),
        refreshed: false,
      },
      sessionsInvalidated: input.settings.image !== undefined,
      warnings: [],
      rollbackPerformed: false,
    }
  }

  async recreate(name: string, input: { readonly sharedMounts?: readonly SandboxSharedMount[] } = {}): Promise<SandboxView> {
    this.calls.push(`recreate:${name}${input.sharedMounts === undefined ? '' : `:${input.sharedMounts.map(mount => `${mount.resourceId}:${mount.readOnly === false ? 'rw' : 'ro'}`).join(',')}`}`)
    if (this.fail.has(`recreate:${name}`)) throw new Error(`recreate failed: ${name}`)
    const current = this.sandboxes.get(name)!
    const next: SandboxView = input.sharedMounts === undefined
      ? { ...current, status: 'stopped' }
      : {
          ...current,
          status: 'stopped',
          sharedMounts: input.sharedMounts.map(mount => ({
            resourceId: mount.resourceId,
            mountPath: `/shared/${mount.resourceId}`,
            readOnly: mount.readOnly !== false,
          })),
        }
    this.sandboxes.set(name, next)
    return next
  }
}

async function setup(input: {
  readonly sandboxes?: readonly SandboxView[]
  readonly agents?: readonly AgentInstanceView[]
  readonly active?: readonly string[]
  readonly pollIntervalMs?: number
  readonly sleep?: (ms: number) => Promise<void>
  readonly resolveSharedMounts?: (input: { readonly agentId: string; readonly sandboxName: string }) => Promise<readonly SandboxSharedMount[]>
  readonly hasActiveAgentWork?: (agentId: string) => Promise<{ readonly active: boolean; readonly detail?: string }>
  readonly clock?: { now(): number }
} = {}) {
  const broker = new FakeBroker()
  for (const sandbox of input.sandboxes ?? []) broker.sandboxes.set(sandbox.name, sandbox)
  const agents = new Map((input.agents ?? []).map(agent => [agent.id, agent]))
  const groups = new InMemoryAgentGroupRepository()
  const active = new Set(input.active ?? [])
  const events = new InMemoryEventStore()
  let counter = 0
  const clock = input.clock ?? { now: () => 1_000 }
  const service = new SandboxBatchLifecycleService({
    broker,
    groups,
    getAgent: agentId => agents.get(agentId),
    hasActiveAgentWork: input.hasActiveAgentWork ?? (async agentId => active.has(agentId)
      ? { active: true, detail: `active task for ${agentId}` }
      : { active: false }),
    resolveSharedMounts: input.resolveSharedMounts ?? (async () => [
      { resourceId: 'agent-self-shared', readOnly: false },
      { resourceId: 'agent-peer-shared', readOnly: true },
    ]),
    events,
    ids: { next: prefix => `${prefix}-${String(++counter)}` },
    clock,
    sandboxLock: new KeyedAsyncLock(),
    pollIntervalMs: input.pollIntervalMs ?? 1,
    defaultWaitTimeoutMs: 5_000,
    ...(input.sleep === undefined ? {} : { sleep: input.sleep }),
  })
  return { broker, agents, groups, active, events, service, clock }
}

describe('SandboxBatchLifecycleService', () => {
  it('restarts running sandboxes, skips stopped ones, isolates per-item failures and writes audit events', async () => {
    const ctx = await setup({
      sandboxes: [
        sandboxView('sbx-a', 'running'),
        sandboxView('sbx-b', 'running'),
        sandboxView('sbx-c', 'stopped'),
      ],
      agents: [
        agentView('sandbox:sbx-a:dsh', 'sbx-a'),
        agentView('sandbox:sbx-b:dsh', 'sbx-b'),
        agentView('sandbox:sbx-c:dsh', 'sbx-c'),
      ],
    })
    ctx.broker.fail.add('restart:sbx-b')

    const result = await ctx.service.run({ mode: 'restart', scope: { kind: 'all' } })

    expect(result.batchId).toBe('sandbox-batch-1')
    expect(result.results.map(item => [item.sandboxName, item.status, item.action ?? null])).toEqual([
      ['sbx-a', 'ok', 'restart'],
      ['sbx-b', 'failed', null],
      ['sbx-c', 'skipped', null],
    ])
    expect(result.results[1]?.reason).toContain('restart failed: sbx-b')
    expect(result.results[2]?.reason).toBe('sandbox_not_running: stopped')
    expect(ctx.broker.calls).toEqual(['restart:sbx-a', 'restart:sbx-b'])

    const stored = await ctx.events.listByAggregate('sandbox', result.batchId, 20)
    expect(stored.map(item => item.event.type)).toEqual([
      'sandbox.batch_lifecycle.started',
      'sandbox.batch_lifecycle.item',
      'sandbox.batch_lifecycle.item',
      'sandbox.batch_lifecycle.item',
      'sandbox.batch_lifecycle.finished',
    ])
    expect(stored.at(-1)?.event.payload).toMatchObject({ okCount: 1, skippedCount: 1, failedCount: 1 })
  })

  it('stops running sandboxes without recreating and respects stopped/busy targets', async () => {
    const ctx = await setup({
      sandboxes: [
        sandboxView('sbx-a', 'running'),
        sandboxView('sbx-b', 'stopped'),
        sandboxView('sbx-c', 'running'),
      ],
      agents: [
        agentView('sandbox:sbx-a:dsh', 'sbx-a'),
        agentView('sandbox:sbx-b:dsh', 'sbx-b'),
        agentView('sandbox:sbx-c:dsh', 'sbx-c'),
      ],
      active: ['sandbox:sbx-c:dsh'],
    })

    const result = await ctx.service.run({ mode: 'stop', scope: { kind: 'all' } })
    expect(result.mode).toBe('stop')
    expect(result.results.map(item => [item.sandboxName, item.status, item.action ?? null])).toEqual([
      ['sbx-a', 'ok', 'stop'],
      ['sbx-b', 'skipped', null],
      ['sbx-c', 'skipped', null],
    ])
    expect(result.results[1]?.reason).toBe('sandbox_already_stopped')
    expect(result.results[2]).toMatchObject({ busy: true })
    expect(ctx.broker.calls).toEqual(['stop:sbx-a'])
    expect(ctx.broker.sandboxes.get('sbx-a')?.status).toBe('stopped')

    const forced = await ctx.service.run({
      mode: 'stop',
      scope: { kind: 'agents', agentIds: ['sandbox:sbx-c:dsh'] },
      busyPolicy: 'force',
      confirmForce: true,
    })
    expect(forced.results[0]).toMatchObject({ status: 'ok', action: 'stop', busy: true, forced: true })
    expect(ctx.broker.calls).toEqual(['stop:sbx-a', 'stop:sbx-c'])
  })

  it('recreates running sandboxes with stop→recreate→start and honors startAfterRecreate for stopped ones', async () => {
    const ctx = await setup({
      sandboxes: [sandboxView('sbx-a', 'running'), sandboxView('sbx-b', 'stopped')],
      agents: [
        agentView('sandbox:sbx-a:dsh', 'sbx-a'),
        agentView('sandbox:sbx-b:dsh', 'sbx-b'),
      ],
    })

    const result = await ctx.service.run({
      mode: 'recreate',
      scope: { kind: 'all' },
      startAfterRecreate: false,
    })

    expect(result.results).toMatchObject([
      { sandboxName: 'sbx-a', status: 'ok', action: 'recreate', startedAfterRecreate: true },
      { sandboxName: 'sbx-b', status: 'ok', action: 'recreate', startedAfterRecreate: false },
    ])
    expect(ctx.broker.calls).toEqual(['stop:sbx-a', 'recreate:sbx-a', 'start:sbx-a', 'recreate:sbx-b'])
    expect(ctx.broker.sandboxes.get('sbx-a')?.status).toBe('running')
    expect(ctx.broker.sandboxes.get('sbx-b')?.status).toBe('stopped')
  })

  it('refreshes shared mounts during recreate and does not stop a sandbox when planning fails', async () => {
    const ctx = await setup({
      sandboxes: [sandboxView('sbx-a', 'running')],
      agents: [agentView('sandbox:sbx-a:dsh', 'sbx-a')],
    })

    const result = await ctx.service.run({
      mode: 'recreate',
      scope: { kind: 'all' },
      refreshSharedMounts: true,
    })

    expect(result.results[0]).toMatchObject({ status: 'ok', sharedMountsRefreshed: true })
    expect(ctx.broker.calls).toEqual([
      'stop:sbx-a',
      'recreate:sbx-a:agent-self-shared:rw,agent-peer-shared:ro',
      'start:sbx-a',
    ])
    expect(ctx.broker.sandboxes.get('sbx-a')?.sharedMounts).toEqual([
      { resourceId: 'agent-self-shared', mountPath: '/shared/agent-self-shared', readOnly: false },
      { resourceId: 'agent-peer-shared', mountPath: '/shared/agent-peer-shared', readOnly: true },
    ])

    const failing = await setup({
      sandboxes: [sandboxView('sbx-a', 'running')],
      agents: [agentView('sandbox:sbx-a:dsh', 'sbx-a')],
      resolveSharedMounts: async () => { throw new Error('mount limit exceeded') },
    })
    const failed = await failing.service.run({
      mode: 'recreate',
      scope: { kind: 'all' },
      refreshSharedMounts: true,
    })
    expect(failed.results[0]).toMatchObject({
      status: 'failed',
      reason: 'shared_mount_resolution_failed: mount limit exceeded',
    })
    expect(failing.broker.calls).toEqual([])
  })

  it('supports skip, wait and confirmed force busy policies', async () => {
    const skippedCtx = await setup({
      sandboxes: [sandboxView('sbx-a', 'running')],
      agents: [agentView('sandbox:sbx-a:dsh', 'sbx-a')],
      active: ['sandbox:sbx-a:dsh'],
    })
    const skipped = await skippedCtx.service.run({ mode: 'restart', scope: { kind: 'all' } })
    expect(skipped.results[0]).toMatchObject({ status: 'skipped', busy: true })
    expect(skippedCtx.broker.calls).toEqual([])

    await expect(skippedCtx.service.run({
      mode: 'restart',
      scope: { kind: 'all' },
      busyPolicy: 'force',
    })).rejects.toMatchObject({ code: 'invalid_request', message: expect.stringContaining('confirmForce') })

    const forced = await skippedCtx.service.run({
      mode: 'restart',
      scope: { kind: 'all' },
      busyPolicy: 'force',
      confirmForce: true,
    })
    expect(forced.results[0]).toMatchObject({ status: 'ok', busy: true, forced: true })
    expect(skippedCtx.broker.calls).toEqual(['restart:sbx-a'])

    let now = 1_000
    let probes = 0
    const waitCtx = await setup({
      sandboxes: [sandboxView('sbx-a', 'running')],
      agents: [agentView('sandbox:sbx-a:dsh', 'sbx-a')],
      sleep: async () => { now += 10 },
      clock: { now: () => now },
      hasActiveAgentWork: async () => {
        probes += 1
        return probes < 2 ? { active: true, detail: 'turn still running' } : { active: false }
      },
    })
    const waited = await waitCtx.service.run({
      mode: 'restart',
      scope: { kind: 'all' },
      busyPolicy: 'wait',
      waitTimeoutMs: 100,
    })
    expect(waited.results[0]).toMatchObject({ status: 'ok', busy: false })
    expect(probes).toBe(2)
    expect(waitCtx.broker.calls).toEqual(['restart:sbx-a'])
  })

  it('resolves Team and Agent scopes and reports missing targets as per-item skips', async () => {
    const ctx = await setup({
      sandboxes: [sandboxView('sbx-a', 'running'), sandboxView('sbx-b', 'running')],
      agents: [
        agentView('sandbox:sbx-a:dsh', 'sbx-a'),
        agentView('sandbox:sbx-b:dsh', 'sbx-b'),
      ],
    })
    await ctx.groups.save({
      id: 'team-a', schema: 1, name: 'Team A', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, createdBy: 'owner', createdAt: 1, updatedAt: 1,
    })
    await ctx.groups.saveMember({ groupId: 'team-a', agentId: 'sandbox:sbx-a:dsh', enabled: true, addedBy: 'owner', addedAt: 1 })
    await ctx.groups.saveMember({ groupId: 'team-a', agentId: 'missing-agent', enabled: true, addedBy: 'owner', addedAt: 2 })
    await ctx.groups.saveMember({ groupId: 'team-a', agentId: 'sandbox:sbx-b:dsh', enabled: false, addedBy: 'owner', addedAt: 3 })

    const team = await ctx.service.run({ mode: 'restart', scope: { kind: 'team', teamGroupId: 'team-a' } })
    expect(team.results).toEqual([
      { sandboxName: 'sbx-a', agentId: 'sandbox:sbx-a:dsh', status: 'ok', action: 'restart', busy: false },
      { sandboxName: '', agentId: 'missing-agent', status: 'skipped', reason: 'agent_not_found' },
    ])
    expect(ctx.broker.calls).toEqual(['restart:sbx-a'])

    const explicit = await ctx.service.run({
      mode: 'restart',
      scope: { kind: 'agents', agentIds: ['sandbox:sbx-b:dsh', 'unknown-agent'] },
    })
    expect(explicit.results).toMatchObject([
      { sandboxName: 'sbx-b', agentId: 'sandbox:sbx-b:dsh', status: 'ok' },
      { sandboxName: '', agentId: 'unknown-agent', status: 'skipped', reason: 'agent_not_found' },
    ])
  })

  it('applies container settings across selected sandboxes and refreshes shared mounts', async () => {
    const ctx = await setup({
      sandboxes: [
        sandboxView('sbx-apply-a', 'running'),
        sandboxView('sbx-apply-b', 'stopped'),
      ],
      agents: [
        agentView('sandbox:sbx-apply-a:dsh', 'sbx-apply-a'),
        agentView('sandbox:sbx-apply-b:dsh', 'sbx-apply-b'),
      ],
    })
    const result = await ctx.service.run({
      mode: 'apply',
      scope: { kind: 'all' },
      settings: { resources: { cpus: 2, memoryMb: 512 }, image: 'she-opencode:new' },
      refreshSharedMounts: true,
      startAfterApply: false,
    })
    expect(result).toMatchObject({ mode: 'apply', startAfterApply: false, refreshSharedMounts: true })
    expect(result.results.map(item => [item.sandboxName, item.status, item.action])).toEqual([
      ['sbx-apply-a', 'ok', 'apply'],
      ['sbx-apply-b', 'ok', 'apply'],
    ])
    expect(result.results[0]).toMatchObject({
      sharedMountsRefreshed: true,
      sessionsInvalidated: true,
      rollbackPerformed: false,
    })
    expect(result.results[0]?.appliedChanges).toEqual(expect.arrayContaining([
      'resources',
      'image',
      'sharedMounts',
    ]))
    expect(ctx.broker.calls).toEqual(['apply:sbx-apply-a', 'apply:sbx-apply-b'])
    expect(ctx.broker.sandboxes.get('sbx-apply-a')?.status).toBe('stopped')
    expect(ctx.broker.sandboxes.get('sbx-apply-a')?.sharedMounts).toMatchObject([
      { resourceId: 'agent-self-shared', readOnly: false },
      { resourceId: 'agent-peer-shared', readOnly: true },
    ])
    const stored = await ctx.events.listByAggregate('sandbox', result.batchId, 20)
    const itemEvent = stored.find(item => item.event.type === 'sandbox.batch_lifecycle.item')
    expect(itemEvent?.event.payload).toMatchObject({
      mode: 'apply',
      action: 'apply',
      appliedChanges: expect.arrayContaining(['resources', 'sharedMounts']),
    })
  })

  it('validates apply batch settings and mutual exclusivity', async () => {
    const ctx = await setup({ sandboxes: [sandboxView('sbx-validate', 'running')] })
    await expect(ctx.service.run({
      mode: 'apply',
      scope: { kind: 'all' },
    })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(ctx.service.run({
      mode: 'restart',
      scope: { kind: 'all' },
      settings: { resources: { cpus: 2 } },
    })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(ctx.service.run({
      mode: 'apply',
      scope: { kind: 'all' },
      settings: { resources: { cpus: 2 } },
      busyPolicy: 'force',
    })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('rejects overlapping batches and invalid refresh/restart combinations', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolvePromise => { release = resolvePromise })
    const ctx = await setup({
      sandboxes: [sandboxView('sbx-a', 'running')],
      agents: [agentView('sandbox:sbx-a:dsh', 'sbx-a')],
      active: ['sandbox:sbx-a:dsh'],
      sleep: async () => { await gate },
    })
    const first = ctx.service.run({
      mode: 'restart',
      scope: { kind: 'all' },
      busyPolicy: 'wait',
      waitTimeoutMs: 10_000,
    })
    await new Promise(resolvePromise => setTimeout(resolvePromise, 0))
    await expect(ctx.service.run({ mode: 'restart', scope: { kind: 'all' } }))
      .rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('already running') })
    ctx.active.clear()
    release()
    await expect(first).resolves.toMatchObject({ results: [{ status: 'ok' }] })

    await expect(ctx.service.run({
      mode: 'restart',
      scope: { kind: 'all' },
      refreshSharedMounts: true,
    })).rejects.toMatchObject({ code: 'invalid_request', message: expect.stringContaining('refreshSharedMounts') })
  })
})

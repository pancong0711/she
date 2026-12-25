import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type {
  AgentInstanceView,
  SandboxSharedMount,
  SandboxSharedResourceDeletionView,
  SandboxSharedResourceView,
  SandboxSpec,
  SandboxView,
} from '@she/protocol'
import { SharedWorkspaceService, type SharedWorkspaceBroker } from '../src/shared-workspace-service.js'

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
    capabilityProfile: {
      canExecute: true,
      canBeEntry: true,
      canCoordinate: false,
      teamTools: 'readonly',
      teamToolsPolicy: 'worker',
      source: 'probe',
    },
  }
}

function sandboxView(name: string, agentId: string, overrides: Partial<SandboxView> = {}): SandboxView {
  return {
    name,
    role: 'worker',
    agentId,
    status: 'stopped',
    networkMode: 'none',
    ...overrides,
  }
}

function mountsOf(sandbox: SandboxView): SandboxSharedMount[] {
  return (sandbox.sharedMounts ?? []).map(mount => ({ resourceId: mount.resourceId, readOnly: mount.readOnly }))
}

function withMounts(sandbox: SandboxView, mounts: readonly SandboxSharedMount[]): SandboxView {
  if (mounts.length === 0) {
    const { sharedMounts: _removed, ...rest } = sandbox
    return rest
  }
  return {
    ...sandbox,
    sharedMounts: mounts.map(mount => ({
      resourceId: mount.resourceId,
      mountPath: `/shared/${mount.resourceId}`,
      readOnly: mount.readOnly !== false,
    })),
  }
}

async function setup(input: {
  readonly sandboxes?: readonly SandboxView[]
  readonly agents?: readonly AgentInstanceView[]
  readonly sharedMounts?: Readonly<Record<string, readonly SandboxSharedMount[]>>
} = {}) {
  const resources = new Map<string, {
    id: string
    name: string
    ownerAgentId?: string
    expiresAt?: number
    createdAt: number
    updatedAt: number
  }>()
  const sandboxes = new Map<string, SandboxView>()
  for (const sandbox of input.sandboxes ?? []) {
    sandboxes.set(sandbox.name, withMounts(sandbox, input.sharedMounts?.[sandbox.name] ?? mountsOf(sandbox)))
  }
  const agents = new Map((input.agents ?? []).map(agent => [agent.id, agent]))
  const calls: string[] = []
  const recreateCalls: Array<{ readonly name: string; readonly sharedMounts?: readonly SandboxSharedMount[] }> = []

  const resourceView = (resource: {
    id: string
    name: string
    ownerAgentId?: string
    expiresAt?: number
    createdAt: number
    updatedAt: number
  }): SandboxSharedResourceView => ({
    id: resource.id,
    name: resource.name,
    ...(resource.ownerAgentId === undefined ? {} : { ownerAgentId: resource.ownerAgentId }),
    mountPath: `/shared/${resource.id}`,
    createdAt: resource.createdAt,
    updatedAt: resource.updatedAt,
    ...(resource.expiresAt === undefined ? {} : { expiresAt: resource.expiresAt }),
    mounts: [...sandboxes.values()].flatMap(sandbox => {
      const mount = sandbox.sharedMounts?.find(item => item.resourceId === resource.id)
      return mount === undefined
        ? []
        : [{ sandboxName: sandbox.name, agentId: sandbox.agentId, readOnly: mount.readOnly }]
    }),
  })

  const broker: SharedWorkspaceBroker = {
    listSharedResources: async () => [...resources.values()].map(resourceView),
    inspectSharedResource: async id => {
      const resource = resources.get(id)
      return resource === undefined ? undefined : resourceView(resource)
    },
    createSharedResource: async request => {
      const id = request.id ?? 'shr-generated'
      const now = 100
      resources.set(id, {
        id,
        name: request.name ?? id,
        ...(request.ownerAgentId === undefined ? {} : { ownerAgentId: request.ownerAgentId }),
        ...(request.expiresAt === undefined ? {} : { expiresAt: request.expiresAt }),
        createdAt: now,
        updatedAt: now,
      })
      calls.push(`resource-create:${id}`)
      return resourceView(resources.get(id)!)
    },
    deleteSharedResource: async (id, options) => {
      calls.push(`resource-delete:${id}:${String(options?.purge === true)}`)
      resources.delete(id)
    },
    inspectSharedResourceDeletion: async (id): Promise<SandboxSharedResourceDeletionView> => ({
      resourceId: id,
      deletable: ![...sandboxes.values()].some(sandbox =>
        sandbox.sharedMounts?.some(mount => mount.resourceId === id)),
      blockers: [...sandboxes.values()].flatMap(sandbox => {
        const mount = sandbox.sharedMounts?.find(item => item.resourceId === id)
        if (mount === undefined) return []
        const requiresStop = sandbox.status === 'running'
        return [{
          sandboxName: sandbox.name,
          agentId: sandbox.agentId,
          readOnly: mount.readOnly,
          sandboxStatus: sandbox.status,
          canPolicyDetach: !requiresStop,
          requiresStop,
          pendingRecreate: sandbox.pendingRecreate === true,
          suggestedAction: requiresStop
            ? 'stop_then_detach' as const
            : 'policy_detach' as const,
          detail: requiresStop ? 'sandbox is running' : 'sandbox is stopped',
        }]
      }),
    }),
    detachSharedMountsPolicyOnly: async (name, input) => {
      calls.push(`policy-detach:${name}:${(input.resourceIds ?? []).join(',')}:${input.reason ?? ''}`)
      const sandbox = sandboxes.get(name)
      if (sandbox === undefined) throw new Error('not found')
      const target = new Set(input.resourceIds ?? [])
      const next = withMounts(sandbox, mountsOf(sandbox).filter(mount => !target.has(mount.resourceId)))
      const pending: SandboxView = {
        ...next,
        status: 'pending',
        pendingRecreate: true,
        ...(input.reason === undefined ? {} : { pendingRecreateReason: input.reason }),
      }
      sandboxes.set(name, pending)
      return pending
    },
    writeSharedResourceFile: async (id, input) => {
      calls.push(`file-write:${id}:${input.relativePath}`)
      const bytes = Buffer.from(input.bytesBase64, 'base64')
      return {
        resourceId: id,
        relativePath: input.relativePath,
        bytes: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      }
    },
    list: async () => [...sandboxes.values()],
    inspect: async name => sandboxes.get(name),
    stop: async name => {
      const sandbox = sandboxes.get(name)
      if (sandbox === undefined) throw new Error('not found')
      calls.push(`stop:${name}`)
      const stopped = { ...sandbox, status: 'stopped' as const }
      sandboxes.set(name, stopped)
      return stopped
    },
    start: async name => {
      const sandbox = sandboxes.get(name)
      if (sandbox === undefined) throw new Error('not found')
      calls.push(`start:${name}`)
      const started = { ...sandbox, status: 'running' as const }
      sandboxes.set(name, started)
      return started
    },
    recreate: async (name, request = {}) => {
      const sandbox = sandboxes.get(name)
      if (sandbox === undefined) throw new Error('not found')
      calls.push(`recreate:${name}`)
      recreateCalls.push({ name, ...(request.sharedMounts === undefined ? {} : { sharedMounts: request.sharedMounts }) })
      const next = request.sharedMounts === undefined ? sandbox : withMounts(sandbox, request.sharedMounts)
      sandboxes.set(name, next)
      return next
    },
  }

  let active = false
  let activeDetail = 'active turn'
  const service = new SharedWorkspaceService({
    broker,
    getAgent: agentId => agents.get(agentId),
    hasActiveAgentWork: async () => ({ active, ...(active ? { detail: activeDetail } : {}) }),
  })

  return {
    service,
    resources,
    sandboxes,
    calls,
    recreateCalls,
    setActive(value: boolean, detail = 'active turn') {
      active = value
      activeDetail = detail
    },
    async addResource(id: string, ownerAgentId?: string) {
      resources.set(id, {
        id,
        name: id,
        ...(ownerAgentId === undefined ? {} : { ownerAgentId }),
        createdAt: 1,
        updatedAt: 1,
      })
    },
  }
}

describe('SharedWorkspaceService', () => {
  it('binds an owned shared workspace rw to the owner and ro to another stopped agent', async () => {
    const ownerAgent = agentView('agent-a', 'sbx-a')
    const readerAgent = agentView('agent-b', 'sbx-b')
    const ctx = await setup({
      agents: [ownerAgent, readerAgent],
      sandboxes: [
        sandboxView('sbx-a', 'agent-a', { status: 'stopped' }),
        sandboxView('sbx-b', 'agent-b', { status: 'stopped' }),
      ],
    })
    await ctx.addResource('team-shared', 'agent-a')

    const ownerView = await ctx.service.bind('team-shared', 'agent-a', { mode: 'rw' })
    expect(ownerView.bindings).toEqual([
      { agentId: 'agent-a', sandboxName: 'sbx-a', mode: 'rw', sandboxStatus: 'stopped' },
    ])
    expect(ctx.recreateCalls.at(-1)).toEqual({
      name: 'sbx-a',
      sharedMounts: [{ resourceId: 'team-shared', readOnly: false }],
    })

    const readerView = await ctx.service.bind('team-shared', 'agent-b', { mode: 'ro' })
    expect(readerView.bindings).toEqual([
      { agentId: 'agent-a', sandboxName: 'sbx-a', mode: 'rw', sandboxStatus: 'stopped' },
      { agentId: 'agent-b', sandboxName: 'sbx-b', mode: 'ro', sandboxStatus: 'stopped' },
    ])
    expect(ctx.recreateCalls.at(-1)).toEqual({
      name: 'sbx-b',
      sharedMounts: [{ resourceId: 'team-shared', readOnly: true }],
    })
  })

  it('preserves existing shared mounts when adding another binding', async () => {
    const ctx = await setup({
      agents: [agentView('agent-b', 'sbx-b')],
      sandboxes: [sandboxView('sbx-b', 'agent-b', { status: 'stopped' })],
      sharedMounts: { 'sbx-b': [{ resourceId: 'existing', readOnly: true }] },
    })
    await ctx.addResource('new-shared')
    await ctx.service.bind('new-shared', 'agent-b', { mode: 'ro' })
    expect(ctx.recreateCalls.at(-1)?.sharedMounts).toEqual([
      { resourceId: 'existing', readOnly: true },
      { resourceId: 'new-shared', readOnly: true },
    ])
  })

  it('rejects read-write binding for a non-owner', async () => {
    const ctx = await setup({
      agents: [agentView('agent-b', 'sbx-b')],
      sandboxes: [sandboxView('sbx-b', 'agent-b', { status: 'stopped' })],
    })
    await ctx.addResource('owned-shared', 'agent-a')
    await expect(ctx.service.bind('owned-shared', 'agent-b', { mode: 'rw' }))
      .rejects.toMatchObject({ code: 'forbidden' })
    expect(ctx.recreateCalls).toEqual([])
  })

  it('refuses to rebind a running sandbox unless rebind=true and the agent is idle', async () => {
    const ctx = await setup({
      agents: [agentView('agent-a', 'sbx-a')],
      sandboxes: [sandboxView('sbx-a', 'agent-a', { status: 'running' })],
    })
    await ctx.addResource('running-shared')

    await expect(ctx.service.bind('running-shared', 'agent-a', { mode: 'ro' }))
      .rejects.toMatchObject({ code: 'conflict' })
    expect(ctx.calls).toEqual([])

    ctx.setActive(true, 'active task task-123')
    await expect(ctx.service.bind('running-shared', 'agent-a', { mode: 'ro', rebind: true }))
      .rejects.toMatchObject({ code: 'conflict' })
    expect(ctx.calls).toEqual([])
  })

  it('stops, recreates and restarts a running idle sandbox when rebind=true', async () => {
    const ctx = await setup({
      agents: [agentView('agent-a', 'sbx-a')],
      sandboxes: [sandboxView('sbx-a', 'agent-a', { status: 'running' })],
    })
    await ctx.addResource('live-shared')

    const view = await ctx.service.bind('live-shared', 'agent-a', { mode: 'ro', rebind: true })
    expect(view.bindings[0]).toEqual({
      agentId: 'agent-a',
      sandboxName: 'sbx-a',
      mode: 'ro',
      sandboxStatus: 'running',
    })
    expect(ctx.calls).toEqual([
      'stop:sbx-a',
      'recreate:sbx-a',
      'start:sbx-a',
    ])
    expect(ctx.recreateCalls[0]).toEqual({
      name: 'sbx-a',
      sharedMounts: [{ resourceId: 'live-shared', readOnly: true }],
    })
  })

  it('unbinds a shared workspace with the same idle/rebind safety gate', async () => {
    const ctx = await setup({
      agents: [agentView('agent-a', 'sbx-a')],
      sandboxes: [sandboxView('sbx-a', 'agent-a', { status: 'running' })],
      sharedMounts: { 'sbx-a': [{ resourceId: 'live-shared', readOnly: true }] },
    })
    await ctx.addResource('live-shared')

    await expect(ctx.service.unbind('live-shared', 'agent-a'))
      .rejects.toMatchObject({ code: 'conflict' })
    const view = await ctx.service.unbind('live-shared', 'agent-a', { rebind: true })
    expect(view.bindings).toEqual([])
    expect(ctx.recreateCalls[0]).toEqual({ name: 'sbx-a', sharedMounts: [] })
    expect(ctx.calls).toEqual(['stop:sbx-a', 'recreate:sbx-a', 'start:sbx-a'])
  })

  it('requires the owner agent to exist when creating a shared workspace', async () => {
    const ctx = await setup()
    await expect(ctx.service.create({ id: 'shared-x', ownerAgentId: 'missing-agent' }))
      .rejects.toMatchObject({ code: 'not_found' })
  })

  it('uploads user files into a shared workspace through the broker', async () => {
    const ctx = await setup()
    await ctx.addResource('downloads')
    const bytes = Buffer.from('user file', 'utf8')
    const view = await ctx.service.uploadFile('downloads', { relativePath: 'specs/input.txt', bytes })
    expect(view).toEqual({
      resourceId: 'downloads',
      relativePath: 'specs/input.txt',
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })
    expect(ctx.calls).toContain('file-write:downloads:specs/input.txt')
  })

  it('passes an optional expiresAt through when creating a shared workspace', async () => {
    const ctx = await setup()
    const view = await ctx.service.create({ id: 'shared-ttl', expiresAt: 123_456 })
    expect(view.expiresAt).toBe(123_456)
  })

  it('rejects a second read-write binding before stopping the target sandbox', async () => {
    const ctx = await setup({
      agents: [agentView('agent-a', 'sbx-a'), agentView('agent-b', 'sbx-b')],
      sandboxes: [
        sandboxView('sbx-a', 'agent-a', { status: 'running' }),
        sandboxView('sbx-b', 'agent-b', { status: 'running' }),
      ],
      sharedMounts: { 'sbx-a': [{ resourceId: 'one-writer', readOnly: false }] },
    })
    await ctx.addResource('one-writer')
    await expect(ctx.service.bind('one-writer', 'agent-b', { mode: 'rw', rebind: true }))
      .rejects.toMatchObject({ code: 'conflict' })
    expect(ctx.calls).toEqual([])
  })

  it('plans deletion blockers and policy-detaches a stopped or explicitly stopped sandbox', async () => {
    const ctx = await setup({
      agents: [agentView('agent-a', 'sbx-a')],
      sandboxes: [sandboxView('sbx-a', 'agent-a', { status: 'running' })],
      sharedMounts: { 'sbx-a': [{ resourceId: 'release-me', readOnly: true }] },
    })
    await ctx.addResource('release-me')
    ctx.setActive(true, 'active task task-release')

    await expect(ctx.service.deletionPlan('release-me')).resolves.toMatchObject({
      resourceId: 'release-me',
      deletable: false,
      blockers: [{
        agentId: 'agent-a',
        sandboxName: 'sbx-a',
        sandboxStatus: 'running',
        requiresStop: true,
        canPolicyDetach: false,
        activeWork: true,
      }],
    })
    await expect(ctx.service.detachPolicy('release-me', { agentId: 'agent-a' }))
      .rejects.toMatchObject({ code: 'conflict' })
    await expect(ctx.service.detachPolicy('release-me', {
      agentId: 'agent-a',
      stopIfRunning: true,
      force: false,
    })).rejects.toMatchObject({ code: 'conflict' })
    expect(ctx.calls).toEqual([])

    ctx.setActive(false)
    const view = await ctx.service.detachPolicy('release-me', {
      agentId: 'agent-a',
      stopIfRunning: true,
    })
    expect(view.bindings).toEqual([])
    expect(ctx.calls).toEqual([
      'stop:sbx-a',
      'policy-detach:sbx-a:release-me:policy_detach_after_stop',
    ])
    expect(ctx.sandboxes.get('sbx-a')).toMatchObject({
      status: 'pending',
      pendingRecreate: true,
    })
    await expect(ctx.service.deletionPlan('release-me')).resolves.toMatchObject({
      deletable: true,
      blockers: [],
    })
    await ctx.service.delete('release-me', { purge: false })
    expect(ctx.calls.at(-1)).toBe('resource-delete:release-me:false')
  })

  it('preserves the broker method receiver during policy-only detach', async () => {
    const agent = agentView('agent-a', 'sbx-a')
    let mounts: readonly SandboxSharedMount[] = [{ resourceId: 'receiver-shared', readOnly: true }]
    let sandbox = withMounts(sandboxView('sbx-a', 'agent-a', { status: 'stopped' }), mounts)
    const requestCalls: string[] = []
    const broker = {
      requestJson(name: string): void {
        requestCalls.push(name)
      },
      async inspectSharedResource() {
        return {
          id: 'receiver-shared',
          name: 'receiver-shared',
          mountPath: '/shared/receiver-shared',
          createdAt: 1,
          updatedAt: 1,
          mounts: sandbox.sharedMounts?.map(mount => ({
            sandboxName: sandbox.name,
            agentId: agent.id,
            readOnly: mount.readOnly !== false,
          })) ?? [],
        }
      },
      async list() {
        return [sandbox]
      },
      async inspect() {
        return sandbox
      },
      async detachSharedMountsPolicyOnly(
        name: string,
        input: { readonly resourceIds?: readonly string[] },
      ) {
        // Mirror SandboxBrokerClient, which invokes this.requestJson().
        this.requestJson(name)
        const removed = new Set(input.resourceIds ?? [])
        mounts = mounts.filter(mount => !removed.has(mount.resourceId))
        sandbox = withMounts(sandbox, mounts)
        return sandbox
      },
    } as unknown as SharedWorkspaceBroker
    const service = new SharedWorkspaceService({
      broker,
      getAgent: agentId => agentId === agent.id ? agent : undefined,
      hasActiveAgentWork: async () => ({ active: false }),
    })

    await expect(service.detachPolicy('receiver-shared', { agentId: 'agent-a' }))
      .resolves.toMatchObject({ id: 'receiver-shared', bindings: [] })
    expect(requestCalls).toEqual(['sbx-a'])
  })
})

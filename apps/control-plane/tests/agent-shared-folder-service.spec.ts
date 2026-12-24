import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { InMemoryAgentGroupRepository } from '@she/control'
import type {
  AgentInstanceView,
  CreateSharedWorkspaceRequest,
  SandboxSharedMount,
  SandboxSharedResourceView,
  SandboxView,
  SharedWorkspaceView,
} from '@she/protocol'
import {
  AgentSharedFolderService,
  MAX_AGENT_SHARED_MOUNTS,
  personalSharedMountPath,
  personalSharedResourceId,
  personalTaskDir,
  personalTaskDirAtMountPath,
  personalTaskRoot,
  personalTaskRootAtMountPath,
  resolveAgentSharedMount,
  resolveAgentSharedMountPath,
} from '../src/agent-shared-folder-service.js'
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

interface FakeResource {
  id: string
  name: string
  ownerAgentId?: string
  createdAt: number
  updatedAt: number
}

async function setup(input: {
  readonly agents: readonly AgentInstanceView[]
  readonly members?: readonly string[]
  readonly teamGroupId?: string
} ) {
  const groups = new InMemoryAgentGroupRepository()
  const teamGroupId = input.teamGroupId ?? 'team-a'
  await groups.save({
    id: teamGroupId,
    schema: 1,
    name: 'Team A',
    kind: 'team',
    scope: { kind: 'owner' },
    visibility: 'private',
    capabilities: [],
    enabled: true,
    createdBy: 'owner',
    createdAt: 1,
    updatedAt: 1,
  })
  for (const [index, agentId] of (input.members ?? input.agents.map(agent => agent.id)).entries()) {
    await groups.saveMember({
      groupId: teamGroupId,
      agentId,
      enabled: true,
      addedBy: 'owner',
      addedAt: index + 1,
    })
  }

  const agents = new Map(input.agents.map(agent => [agent.id, agent]))
  const sandboxes = new Map<string, SandboxView>()
  for (const agent of input.agents) {
    if (agent.sandboxName === undefined) continue
    sandboxes.set(agent.sandboxName, sandboxView(agent.sandboxName, agent.id, { status: 'running' }))
  }
  const resources = new Map<string, FakeResource>()
  const calls: string[] = []
  const recreateCalls: Array<{ readonly name: string; readonly sharedMounts?: readonly SandboxSharedMount[] }> = []

  const resourceView = (resource: FakeResource): SandboxSharedResourceView => ({
    id: resource.id,
    name: resource.name,
    ...(resource.ownerAgentId === undefined ? {} : { ownerAgentId: resource.ownerAgentId }),
    mountPath: `/shared/${resource.id}`,
    createdAt: resource.createdAt,
    updatedAt: resource.updatedAt,
    mounts: [...sandboxes.values()].flatMap(sandbox => {
      const mount = sandbox.sharedMounts?.find(item => item.resourceId === resource.id)
      return mount === undefined
        ? []
        : [{ sandboxName: sandbox.name, agentId: sandbox.agentId, readOnly: mount.readOnly !== false }]
    }),
  })

  const broker: SharedWorkspaceBroker = {
    listSharedResources: async () => [...resources.values()].map(resourceView),
    inspectSharedResource: async id => {
      const resource = resources.get(id)
      return resource === undefined ? undefined : resourceView(resource)
    },
    createSharedResource: async (request: CreateSharedWorkspaceRequest) => {
      const id = request.id ?? `shr-${String(resources.size + 1)}`
      if (resources.has(id)) throw Object.assign(new Error('already exists'), { code: 'conflict' })
      const resource: FakeResource = {
        id,
        name: request.name ?? id,
        ...(request.ownerAgentId === undefined ? {} : { ownerAgentId: request.ownerAgentId }),
        createdAt: 100,
        updatedAt: 100,
      }
      resources.set(id, resource)
      calls.push(`resource-create:${id}`)
      return resourceView(resource)
    },
    deleteSharedResource: async id => {
      calls.push(`resource-delete:${id}`)
      resources.delete(id)
    },
    writeSharedResourceFile: async (id, request) => {
      const bytes = Buffer.from(request.bytesBase64, 'base64')
      return {
        resourceId: id,
        relativePath: request.relativePath,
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
  const sharedWorkspaces = new SharedWorkspaceService({
    broker,
    getAgent: agentId => agents.get(agentId),
    hasActiveAgentWork: async () => ({ active }),
  })
  const service = new AgentSharedFolderService({
    sharedWorkspaces,
    groups,
    getAgent: agentId => agents.get(agentId),
  })

  return {
    service,
    sharedWorkspaces,
    groups,
    agents,
    sandboxes,
    resources,
    calls,
    recreateCalls,
    setActive(value: boolean) { active = value },
    teamGroupId,
  }
}

function mountMode(view: SharedWorkspaceView, agentId: string): string | undefined {
  return view.bindings.find(binding => binding.agentId === agentId)?.mode
}

describe('AgentSharedFolderService', () => {
  it('derives a stable, broker-valid personal shared folder id and path', () => {
    const first = personalSharedResourceId('sandbox:sbx-a:dsh')
    expect(first).toBe(personalSharedResourceId('sandbox:sbx-a:dsh'))
    expect(first).toMatch(/^[a-z0-9][a-z0-9._-]{0,63}$/)
    expect(first).not.toBe(personalSharedResourceId('sandbox:sbx-b:dsh'))
    expect(personalSharedMountPath('sandbox:sbx-a:dsh')).toBe(`/shared/${first}`)
  })

  it('uses a workspace project namespace for task directories and falls back for legacy tasks', () => {
    const agentId = 'sandbox:sbx-a:dsh'
    const base = personalSharedMountPath(agentId)
    expect(personalTaskRoot(agentId)).toBe(`${base}/tasks`)
    expect(personalTaskRoot(agentId, 'ws-1')).toBe(`${base}/projects/ws-1/tasks`)
    expect(personalTaskDir(agentId, 'task-1')).toBe(`${base}/tasks/task-1`)
    expect(personalTaskDir(agentId, 'task-1', 'ws-1')).toBe(`${base}/projects/ws-1/tasks/task-1`)
    expect(personalTaskDir(agentId, 'task-1', '  ')).toBe(`${base}/tasks/task-1`)
    expect(personalTaskRootAtMountPath('/shared/shr-test-shared-01', 'ws-1'))
      .toBe('/shared/shr-test-shared-01/projects/ws-1/tasks')
    expect(personalTaskDirAtMountPath('/shared/shr-test-shared-01', 'task-1'))
      .toBe('/shared/shr-test-shared-01/tasks/task-1')
  })

  it('resolves the actual mounted shared folder path instead of guessing the deterministic id', () => {
    const agentId = 'sandbox:sbx-a:dsh'
    const workspace = (
      id: string,
      bindings: SharedWorkspaceView['bindings'],
      ownerAgentId?: string,
    ): SharedWorkspaceView => ({
      id,
      name: id,
      ...(ownerAgentId === undefined ? {} : { ownerAgentId }),
      mountPath: `/shared/${id}`,
      createdAt: 1,
      updatedAt: 1,
      bindings,
    })
    const manual = workspace('shr-test-shared-01', [{
      agentId,
      sandboxName: 'sbx-a',
      mode: 'rw',
      sandboxStatus: 'running',
    }], agentId)
    expect(resolveAgentSharedMountPath(agentId, [manual])).toBe('/shared/shr-test-shared-01')

    const ownerless = workspace('shr-ownerless', [{
      agentId,
      sandboxName: 'sbx-a',
      mode: 'rw',
      sandboxStatus: 'running',
    }])
    expect(resolveAgentSharedMountPath(agentId, [manual, ownerless])).toBe('/shared/shr-test-shared-01')
    expect(resolveAgentSharedMountPath(agentId, [ownerless])).toBe('/shared/shr-ownerless')

    const deterministicId = personalSharedResourceId(agentId)
    const deterministic = workspace(deterministicId, [{
      agentId,
      sandboxName: 'sbx-a',
      mode: 'rw',
      sandboxStatus: 'running',
    }], agentId)
    expect(resolveAgentSharedMountPath(agentId, [manual, deterministic])).toBe(`/shared/${deterministicId}`)

    // A canonical resource that is not yet mounted must not mask the folder
    // that is actually present in the sandbox.
    const unmountedDeterministic = workspace(deterministicId, [], agentId)
    expect(resolveAgentSharedMountPath(agentId, [manual, unmountedDeterministic])).toBe('/shared/shr-test-shared-01')
    expect(resolveAgentSharedMount(agentId, [manual])).toEqual({
      resourceId: 'shr-test-shared-01',
      mountPath: '/shared/shr-test-shared-01',
      readOnly: false,
      mounted: true,
    })

    const readOnlyManual = workspace('shr-readonly', [{
      agentId,
      sandboxName: 'sbx-a',
      mode: 'ro',
      sandboxStatus: 'running',
    }], agentId)
    expect(resolveAgentSharedMount(agentId, [readOnlyManual])).toMatchObject({
      mountPath: '/shared/shr-readonly',
      readOnly: true,
      mounted: true,
    })
  })

  it('rejects unsafe workspaceId or taskId path segments', () => {
    const agentId = 'sandbox:sbx-a:dsh'
    expect(() => personalTaskDir(agentId, 'task-1', '../escape')).toThrow(/workspaceId/)
    expect(() => personalTaskDir(agentId, 'nested/task', 'ws-1')).toThrow(/taskId/)
    expect(() => personalTaskRoot(agentId, 'a/b')).toThrow(/workspaceId/)
  })

  it('prepares a new Team Agent with its own folder rw and existing members ro', async () => {
    const coord = agentView('sandbox:sbx-a:dsh', 'sbx-a')
    const ctx = await setup({ agents: [coord] })
    const newAgentId = 'sandbox:sbx-b:dsh'

    const mounts = await ctx.service.prepareTeamAgentMounts({
      teamGroupId: ctx.teamGroupId,
      agentId: newAgentId,
      existingMounts: [{ resourceId: 'user-shared', readOnly: true }],
    })

    expect(mounts).toEqual([
      { resourceId: 'user-shared', readOnly: true },
      { resourceId: personalSharedResourceId(newAgentId), readOnly: false },
      { resourceId: personalSharedResourceId(coord.id), readOnly: true },
    ])
    const coordFolder = ctx.resources.get(personalSharedResourceId(coord.id))
    const newFolder = ctx.resources.get(personalSharedResourceId(newAgentId))
    expect(coordFolder?.ownerAgentId).toBe(coord.id)
    expect(newFolder?.ownerAgentId).toBe(newAgentId)
  })

  it('syncs Team members so each Agent mounts its own folder rw and teammates ro while preserving user mounts', async () => {
    const coord = agentView('sandbox:sbx-a:dsh', 'sbx-a')
    const worker = agentView('sandbox:sbx-b:dsh', 'sbx-b')
    const ctx = await setup({ agents: [coord, worker] })
    await ctx.sharedWorkspaces.create({ id: 'user-shared', name: 'User Shared' })
    ctx.sandboxes.set('sbx-a', withMounts(ctx.sandboxes.get('sbx-a')!, [{ resourceId: 'user-shared', readOnly: true }]))

    const result = await ctx.service.syncTeam(ctx.teamGroupId)

    expect(result.memberCount).toBe(2)
    expect(result.results.map(item => item.status)).toEqual(['ok', 'ok'])
    expect(result.results.map(item => item.changed)).toEqual([true, true])
    const coordMounts = mountsOf(ctx.sandboxes.get('sbx-a')!)
    const workerMounts = mountsOf(ctx.sandboxes.get('sbx-b')!)
    expect(coordMounts).toEqual([
      { resourceId: 'user-shared', readOnly: true },
      { resourceId: personalSharedResourceId(coord.id), readOnly: false },
      { resourceId: personalSharedResourceId(worker.id), readOnly: true },
    ])
    expect(workerMounts).toEqual([
      { resourceId: personalSharedResourceId(worker.id), readOnly: false },
      { resourceId: personalSharedResourceId(coord.id), readOnly: true },
    ])
    expect(ctx.calls.filter(call => call.startsWith('stop:'))).toEqual(['stop:sbx-a', 'stop:sbx-b'])
    expect(ctx.calls.filter(call => call.startsWith('start:'))).toEqual(['start:sbx-a', 'start:sbx-b'])
  })

  it('reuses existing personal folders on repeated Team sync without deleting or recreating them', async () => {
    const coord = agentView('sandbox:sbx-a:dsh', 'sbx-a')
    const worker = agentView('sandbox:sbx-b:dsh', 'sbx-b')
    const ctx = await setup({ agents: [coord, worker] })

    await ctx.service.syncTeam(ctx.teamGroupId)
    const resourceIds = [...ctx.resources.keys()]
    expect(resourceIds).toEqual(expect.arrayContaining([
      personalSharedResourceId(coord.id),
      personalSharedResourceId(worker.id),
    ]))
    ctx.calls.length = 0
    ctx.recreateCalls.length = 0

    const second = await ctx.service.syncTeam(ctx.teamGroupId)

    expect(second.results.every(item => item.status === 'ok')).toBe(true)
    expect(second.results.every(item => item.changed === false && item.folderCreated === false)).toBe(true)
    expect(ctx.calls.filter(call => call.startsWith('resource-create:') || call.startsWith('resource-delete:'))).toEqual([])
    expect(ctx.recreateCalls).toEqual([])
    expect([...ctx.resources.keys()]).toEqual(expect.arrayContaining(resourceIds))
  })

  it('skips a busy member instead of interrupting active work', async () => {
    const coord = agentView('sandbox:sbx-a:dsh', 'sbx-a')
    const worker = agentView('sandbox:sbx-b:dsh', 'sbx-b')
    const ctx = await setup({ agents: [coord, worker] })
    ctx.setActive(true)

    const result = await ctx.service.syncTeam(ctx.teamGroupId)

    expect(result.results.every(item => item.status === 'skipped')).toBe(true)
    expect(result.results.every(item => item.reason?.includes('not idle') === true)).toBe(true)
    expect(ctx.calls.filter(call => call.startsWith('stop:'))).toEqual([])
    expect(ctx.recreateCalls).toEqual([])
  })

  it('shares one personal folder with a specific Agent read-only (share2x)', async () => {
    const owner = agentView('sandbox:sbx-a:dsh', 'sbx-a')
    const target = agentView('sandbox:sbx-b:dsh', 'sbx-b')
    const ctx = await setup({ agents: [owner, target], members: [owner.id] })

    const view = await ctx.service.sharePersonalFolderWithAgent(owner.id, target.id)

    expect(view.id).toBe(personalSharedResourceId(owner.id))
    expect(mountMode(view, target.id)).toBe('ro')
    expect(mountMode(view, owner.id)).toBeUndefined()
  })

  it('keeps Worker mounts at two above 16 members and fails closed only for the over-limit Coordinator', async () => {
    expect(MAX_AGENT_SHARED_MOUNTS).toBe(16)
    const agents = Array.from(
      { length: MAX_AGENT_SHARED_MOUNTS + 1 },
      (_, index) => agentView(`sandbox:sbx-${String(index)}:dsh`, `sbx-${String(index)}`),
    )
    const ctx = await setup({ agents })

    const result = await ctx.service.syncTeam(ctx.teamGroupId)
    expect(result.memberCount).toBe(MAX_AGENT_SHARED_MOUNTS + 1)
    const coordinatorResult = result.results.find(item => item.agentId === agents[0]!.id)
    expect(coordinatorResult).toMatchObject({
      status: 'failed',
      reason: expect.stringContaining('mount_limit_exceeded'),
    })
    for (const item of result.results.slice(1)) {
      expect(item.status).toBe('ok')
      expect(mountsOf(ctx.sandboxes.get(item.sandboxName!)!)).toHaveLength(2)
    }

    // Adding one more Worker stays at 2 mounts; a new Coordinator's full view
    // is still checked and fails closed before crossing the broker limit.
    const mounts = await ctx.service.prepareTeamAgentMounts({
      teamGroupId: ctx.teamGroupId,
      agentId: 'sandbox:sbx-new:dsh',
    })
    expect(mounts).toHaveLength(2)
    await expect(ctx.service.planAgentMounts(agents[0]!.id)).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('limit'),
    })
  })

  it('uses star topology for three or more members so Workers do not mount each other', async () => {
    const coord = agentView('sandbox:sbx-a:dsh', 'sbx-a')
    const workerA = agentView('sandbox:sbx-b:dsh', 'sbx-b')
    const workerB = agentView('sandbox:sbx-c:dsh', 'sbx-c')
    const ctx = await setup({ agents: [coord, workerA, workerB] })

    const result = await ctx.service.ensureTeamSharedSpace(ctx.teamGroupId)
    expect(result.results.every(item => item.status === 'ok')).toBe(true)
    expect(mountsOf(ctx.sandboxes.get('sbx-a')!)).toEqual(expect.arrayContaining([
      { resourceId: personalSharedResourceId(coord.id), readOnly: false },
      { resourceId: personalSharedResourceId(workerA.id), readOnly: true },
      { resourceId: personalSharedResourceId(workerB.id), readOnly: true },
    ]))
    for (const sandbox of ['sbx-b', 'sbx-c']) {
      const mounts = mountsOf(ctx.sandboxes.get(sandbox)!)
      expect(mounts).toHaveLength(2)
      expect(mounts).toEqual(expect.arrayContaining([
        { resourceId: personalSharedResourceId(coord.id), readOnly: true },
      ]))
      expect(mounts.some(mount => mount.resourceId === personalSharedResourceId(workerA.id))).toBe(sandbox === 'sbx-b')
      expect(mounts.some(mount => mount.resourceId === personalSharedResourceId(workerB.id))).toBe(sandbox === 'sbx-c')
    }
  })

  it('preserves an explicit cross-Team share when the target Team syncs', async () => {
    const coordA = agentView('sandbox:sbx-a:dsh', 'sbx-a')
    const coordB = agentView('sandbox:sbx-b:dsh', 'sbx-b')
    const ctx = await setup({
      agents: [coordA, coordB],
      members: [coordA.id],
      teamGroupId: 'team-a',
    })
    await ctx.groups.save({
      id: 'team-b', schema: 1, name: 'Team B', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, createdBy: 'owner', createdAt: 1, updatedAt: 1,
    })
    await ctx.groups.saveMember({ groupId: 'team-b', agentId: coordB.id, enabled: true, addedBy: 'owner', addedAt: 1 })
    await ctx.service.syncTeam('team-b')
    await ctx.service.sharePersonalFolderWithAgent(coordA.id, coordB.id)

    const result = await ctx.service.syncTeam('team-b')

    expect(result.results.find(item => item.agentId === coordB.id)?.status).toBe('ok')
    const mounts = mountsOf(ctx.sandboxes.get('sbx-b')!)
    expect(mounts).toHaveLength(2)
    expect(mounts).toEqual(expect.arrayContaining([
      { resourceId: personalSharedResourceId(coordA.id), readOnly: true },
      { resourceId: personalSharedResourceId(coordB.id), readOnly: false },
    ]))
  })

  it('plans a complete mount list across all current Team memberships while preserving explicit cross-Team shares', async () => {
    const a = agentView('sandbox:sbx-a:dsh', 'sbx-a')
    const b = agentView('sandbox:sbx-b:dsh', 'sbx-b')
    const c = agentView('sandbox:sbx-c:dsh', 'sbx-c')
    const ctx = await setup({ agents: [a, b, c], members: [a.id, b.id], teamGroupId: 'team-a' })
    await ctx.groups.save({
      id: 'team-b', schema: 1, name: 'Team B', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, createdBy: 'owner', createdAt: 1, updatedAt: 1,
    })
    await ctx.groups.saveMember({ groupId: 'team-b', agentId: c.id, enabled: true, addedBy: 'owner', addedAt: 1 })
    await ctx.service.syncTeam('team-a')
    await ctx.service.syncTeam('team-b')
    await ctx.service.sharePersonalFolderWithAgent(c.id, b.id)

    const planned = await ctx.service.planAgentMounts(b.id)

    expect(planned).toHaveLength(3)
    expect(planned).toEqual(expect.arrayContaining([
      { resourceId: personalSharedResourceId(a.id), readOnly: true },
      { resourceId: personalSharedResourceId(b.id), readOnly: false },
      { resourceId: personalSharedResourceId(c.id), readOnly: true },
    ]))
  })

  it('removes stale teammate folders after a member leaves and keeps the departed folder', async () => {
    const coord = agentView('sandbox:sbx-a:dsh', 'sbx-a')
    const worker = agentView('sandbox:sbx-b:dsh', 'sbx-b')
    const ctx = await setup({ agents: [coord, worker] })
    // Seed all current Team mounts first.
    await ctx.service.syncTeam(ctx.teamGroupId)
    ctx.calls.length = 0
    await ctx.groups.deleteMember(ctx.teamGroupId, worker.id)

    const result = await ctx.service.reconcileAfterMemberRemoved(ctx.teamGroupId, worker.id)

    expect(result.results.find(item => item.agentId === coord.id)?.status).toBe('ok')
    expect(mountsOf(ctx.sandboxes.get('sbx-a')!)).toEqual([
      { resourceId: personalSharedResourceId(coord.id), readOnly: false },
    ])
    expect(mountsOf(ctx.sandboxes.get('sbx-b')!)).toEqual([
      { resourceId: personalSharedResourceId(worker.id), readOnly: false },
    ])
  })
})

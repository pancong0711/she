import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentGroupMember, Task } from '@she/core'
import type { AgentInstanceView, SandboxView } from '@she/protocol'
import { ControlPlaneGroupBackupSourceProvider } from '../src/group-backup-source-provider.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

function agent(id: string, role: 'secretary' | 'worker', sandboxName?: string): AgentInstanceView {
  return {
    id,
    displayName: id,
    kind: 'sandbox',
    adapterId: 'test',
    runtime: sandboxName === undefined ? 'host' : 'sandbox',
    ...(sandboxName === undefined ? {} : { sandboxName }),
    health: 'healthy',
    enabled: true,
    agentRole: role,
    capabilities: [],
  } as unknown as AgentInstanceView
}

function sandbox(name: string, agentId: string, workspacePath: string): SandboxView {
  return {
    name,
    role: 'agent',
    agentId,
    status: 'running',
    networkMode: 'none',
    workspaceMount: { source: workspacePath, readOnly: false },
  } as unknown as SandboxView
}

describe('ControlPlaneGroupBackupSourceProvider', () => {
  it('resolves only group-associated leader and task sandbox workspaces', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-group-source-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const leaderPath = join(root, 'leader')
    const workerPath = join(root, 'worker')
    const otherPath = join(root, 'other')
    await Promise.all([leaderPath, workerPath, otherPath].map(path => mkdir(path, { recursive: true })))
    const members = [
      { groupId: 'team-a', agentId: 'leader-1', enabled: true, addedBy: 'user', addedAt: 1 },
      { groupId: 'team-a', agentId: 'worker-1', enabled: true, addedBy: 'user', addedAt: 1 },
    ] as AgentGroupMember[]
    const agents = new Map([
      ['leader-1', agent('leader-1', 'secretary', 'sbx-leader')],
      ['worker-1', agent('worker-1', 'worker', 'sbx-worker')],
      ['other-1', agent('other-1', 'worker', 'sbx-other')],
    ])
    const tasks = [{
      id: 'task-1', teamGroupId: 'team-a', sandboxName: 'sbx-worker', agentSessionId: 'session-1', agentId: 'worker-1',
    }] as unknown as Task[]
    const provider = new ControlPlaneGroupBackupSourceProvider({
      listMembers: async () => members,
      listTasks: async () => tasks,
      getAgent: async agentId => agents.get(agentId),
      resolveCoordinator: async () => 'leader-1',
      listSandboxes: async () => [
        sandbox('sbx-leader', 'leader-1', leaderPath),
        sandbox('sbx-worker', 'worker-1', workerPath),
        sandbox('sbx-other', 'other-1', otherPath),
      ],
      sandboxRoot: join(root, 'sandboxes'),
      hostWorkspacePath: join(root, 'host'),
    })
    const resolved = await provider.resolve('team-a')
    expect(resolved.leaderAgentId).toBe('leader-1')
    expect(resolved.sources.map(source => ({ id: source.id, kind: source.kind, rootPath: source.rootPath }))).toEqual([
      { id: 'leader:sbx-leader', kind: 'leader-sandbox-workspace', rootPath: leaderPath },
      { id: 'task:task-1:sbx-worker', kind: 'task-sandbox-workspace', rootPath: workerPath },
    ])
    expect(resolved.sources.some(source => source.rootPath === otherPath)).toBe(false)
  })

  it('matches team-managed agents by sandboxName when SandboxView.agentId stores the recipe id', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-group-source-team-managed-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const leaderSandboxRoot = join(root, 'sandboxes', 'sbx-team-leader', 'scratch')
    await mkdir(leaderSandboxRoot, { recursive: true })
    const leaderAgentId = 'sandbox:sbx-team-leader:dsh'
    const provider = new ControlPlaneGroupBackupSourceProvider({
      listMembers: async () => [{ groupId: 'team-a', agentId: leaderAgentId, enabled: true, addedBy: 'u', addedAt: 1 }] as AgentGroupMember[],
      listTasks: async () => [],
      getAgent: async agentId => agentId === leaderAgentId ? agent(leaderAgentId, 'secretary', 'sbx-team-leader') : undefined,
      resolveCoordinator: async () => leaderAgentId,
      listSandboxes: async () => [sandbox('sbx-team-leader', 'dsh-acp-minimal', join(root, 'missing-mounted-workspace'))],
      sandboxRoot: join(root, 'sandboxes'),
      hostWorkspacePath: join(root, 'host'),
    })
    const resolved = await provider.resolve('team-a')
    expect(resolved.leaderAgentId).toBe(leaderAgentId)
    expect(resolved.sources).toEqual([
      expect.objectContaining({
        id: 'leader:sbx-team-leader',
        kind: 'leader-sandbox-workspace',
        agentId: leaderAgentId,
        sandboxName: 'sbx-team-leader',
      }),
    ])
  })

  it('includes host agent workspace and missing sandbox scratch fallback', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-group-source-host-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const hostWorkspace = join(root, 'host-workspace')
    await mkdir(hostWorkspace, { recursive: true })
    const provider = new ControlPlaneGroupBackupSourceProvider({
      listMembers: async () => [{ groupId: 'team-a', agentId: 'host-1', enabled: true, addedBy: 'u', addedAt: 1 }] as AgentGroupMember[],
      listTasks: async () => [],
      getAgent: async () => agent('host-1', 'worker'),
      listSandboxes: async () => [],
      sandboxRoot: join(root, 'sandboxes'),
      hostWorkspacePath: hostWorkspace,
    })
    const resolved = await provider.resolve('team-a')
    expect(resolved.sources).toEqual([
      expect.objectContaining({ id: 'agent:host-1:host-workspace', rootPath: hostWorkspace, logicalRoot: 'agents/host-1/workspace' }),
    ])
  })
})

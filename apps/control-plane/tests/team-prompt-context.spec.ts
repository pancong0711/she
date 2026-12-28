import { describe, expect, it } from 'vitest'
import type { AgentGroup, AgentGroupMember } from '@she/core'
import type { AgentInstanceView, SharedWorkspaceView } from '@she/protocol'
import { buildMailboxTeamPromptContext, buildTaskFileDeliveryPromptContext, buildTaskTeamPromptContext } from '../src/team-prompt-context.js'

function agent(id: string, capability: 'coordinator' | 'worker' | 'degraded', legacyRole?: AgentInstanceView['agentRole']): AgentInstanceView {
  return {
    id,
    displayName: `Display ${id}`,
    kind: 'opencode',
    adapterId: 'opencode',
    runtime: 'sandbox',
    health: 'healthy',
    enabled: true,
    ...(legacyRole === undefined ? {} : { agentRole: legacyRole }),
    capabilities: ['agent.prompt'],
    capabilityProfile: capability === 'degraded'
      ? { canExecute: true, canBeEntry: true, canCoordinate: false, teamTools: 'readonly', teamToolsPolicy: 'worker', source: 'probe' }
      : {
          canExecute: true,
          canBeEntry: true,
          canCoordinate: capability === 'coordinator',
          teamTools: capability === 'coordinator' ? 'full' : 'readonly',
          teamToolsPolicy: capability === 'coordinator' ? 'coordinator' : 'worker',
          source: 'probe',
        },
  }
}

function sharedWorkspace(
  id: string,
  ownerAgentId: string,
  bindings: readonly { readonly agentId: string; readonly sandboxName: string; readonly mode: 'ro' | 'rw' }[],
): SharedWorkspaceView {
  return {
    id,
    name: id,
    ownerAgentId,
    mountPath: `/shared/${id}`,
    createdAt: 1,
    updatedAt: 1,
    bindings: bindings.map(binding => ({ ...binding, sandboxStatus: 'running' as const })),
  }
}

async function buildFor(
  actorId: string,
  coordinatorId: string | undefined,
  taskId: string | null = 'task-1',
  aliases?: ReadonlyMap<string, string>,
  workspaceId?: string,
  sharedWorkspaces?: readonly SharedWorkspaceView[],
  title?: string,
  resultPath?: string,
): Promise<string | undefined> {
  const agents = new Map([
    ['coord', agent('coord', 'coordinator', 'secretary')],
    // Coordinator-capable but not the current Coordinator, with legacy role
    // metadata that would previously have leaked into authorization.
    ['worker-capable', agent('worker-capable', 'coordinator', 'worker')],
    ['worker', agent('worker', 'worker', 'worker')],
  ])
  const group: AgentGroup = {
    id: 'team-a',
    schema: 1,
    name: 'Team A',
    kind: 'team',
    scope: { kind: 'owner' },
    visibility: 'private',
    capabilities: [],
    enabled: true,
    ...(coordinatorId === undefined ? {} : { coordinatorAgentId: coordinatorId }),
    createdBy: 'owner',
    createdAt: 1,
    updatedAt: 1,
  }
  const members: AgentGroupMember[] = [...agents.keys()].map((agentId, index) => ({
    groupId: 'team-a',
    agentId,
    enabled: true,
    addedBy: 'owner',
    addedAt: index + 1,
  }))
  return await buildTaskTeamPromptContext({
    actorAgentId: actorId,
    ...(taskId === null ? {} : { taskId }),
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(title === undefined ? {} : { title }),
    ...(resultPath === undefined ? {} : { resultPath }),
  }, {
    listGroupsForAgent: async () => [group],
    listMembers: async () => members,
    getAgent: async agentId => agents.get(agentId),
    ...(aliases === undefined ? {} : { aliasOf: (agentId: string) => aliases.get(agentId) }),
    ...(sharedWorkspaces === undefined ? {} : { listSharedWorkspaces: () => sharedWorkspaces }),
  })
}

async function buildFourMemberContext(actorId: string): Promise<{ readonly team: string; readonly combined: string }> {
  const agents = new Map<string, AgentInstanceView>([
    ['coord', agent('coord', 'coordinator', 'secretary')],
    ['worker-1', agent('worker-1', 'worker', 'worker')],
    ['worker-2', agent('worker-2', 'worker', 'worker')],
    ['worker-3', agent('worker-3', 'worker', 'worker')],
  ])
  const group: AgentGroup = {
    id: 'team-a', schema: 1, name: 'Team A', kind: 'team', scope: { kind: 'owner' },
    visibility: 'private', capabilities: [], enabled: true, coordinatorAgentId: 'coord',
    createdBy: 'owner', createdAt: 1, updatedAt: 1,
  }
  const members: AgentGroupMember[] = [...agents.keys()].map((agentId, index) => ({
    groupId: 'team-a', agentId, enabled: true, addedBy: 'owner', addedAt: index + 1,
  }))
  const team = await buildTaskTeamPromptContext({
    actorAgentId: actorId, taskId: 'task-1', title: 'test', workspaceId: 'ws-1',
  }, {
    listGroupsForAgent: async () => [group],
    listMembers: async () => members,
    getAgent: async agentId => agents.get(agentId),
  })
  const delivery = buildTaskFileDeliveryPromptContext({ taskId: 'task-1', workspaceId: 'ws-1' })
  expect(team).toBeDefined()
  expect(delivery).toBeDefined()
  return { team: team!, combined: `${team!.trim()}\n\n${delivery!.trim()}` }
}

describe('task Team prompt context', () => {
  it('gives the current Coordinator a compact member list after the delegation boundary', async () => {
    const context = await buildFor('coord', 'coord')
    expect(context).toContain('Members (Coordinator-only)')
    expect(context).toContain('Display coord | coord | coordinator | enabled')
    expect(context).toContain('Display worker-capable | worker-capable | worker | enabled')
    expect(context).toContain('Display worker | worker | worker | enabled')
    expect(context).toContain('Shared folder: yours is /shared/agent-')
    expect(context).toContain('task dir tasks/task-1/')
    expect(context).not.toContain('| shared /shared/')
    // Tool activity and result details live in the Team tool descriptions now.
    expect(context).not.toContain('execution_log.md')
    expect(context).not.toContain('tool_call_details.md')
    expect(context).not.toContain('standard first-activation')
    expect(context).not.toContain('standard first path')
    expect(context).toContain('Delegation: only for genuinely independent work')
    expect(context).toContain('never fan out to every Worker')
    expect(context).toContain('"test this change" yourself')
    expect(context).toContain('write brief.md + inputs there')
    expect(context).toContain('team_delegate_task(workerAgentId, title, briefPath/inputPaths; omit resultPath)')
    expect(context).toContain('Worker writes result.md + result/ in its own shared task dir')
    expect(context).toContain('team_wait_for_task (bounded)')
    expect(context).toContain('never finish while children run')
    expect(context).toContain('SHE sends task.report to your mailbox automatically')
    expect(context).toContain('never duplicate via team_send_message')
    expect(context).toContain('Never end a turn on a plan or progress message')
    const boundaryIndex = context!.indexOf('Delegation: only for genuinely independent work')
    expect(boundaryIndex).toBeGreaterThanOrEqual(0)
    expect(boundaryIndex).toBeLessThan(context!.indexOf('Flow:'))
    expect(boundaryIndex).toBeLessThan(context!.indexOf('Members (Coordinator-only'))
  })

  it('uses workspace-scoped shared-folder task paths when the task has a Workspace', async () => {
    const coordinatorContext = await buildFor('coord', 'coord', 'task-1', undefined, 'ws-1')
    expect(coordinatorContext).toContain('task dir projects/ws-1/tasks/task-1/')
    expect(coordinatorContext).toContain('Current task: task-1')
    expect(coordinatorContext).toContain('workspace ws-1')
    expect(coordinatorContext).not.toContain('undefined')

    const workerContext = await buildFor('worker', 'coord', 'task-1', undefined, 'ws-1')
    expect(workerContext).toContain('task dir: projects/ws-1/tasks/task-1/')
    expect(workerContext).toContain('read brief/inputs; write result.md + result/')
    expect(workerContext).toContain('workspace ws-1')
  })

  it('reports actual mounted shared-folder paths from broker-authoritative workspaces', async () => {
    const sharedWorkspaces = [
      sharedWorkspace('shr-test-shared-01', 'coord', [
        { agentId: 'coord', sandboxName: 'sbx-coord', mode: 'rw' },
      ]),
      sharedWorkspace('shr-worker-folder', 'worker', [
        { agentId: 'worker', sandboxName: 'sbx-worker', mode: 'rw' },
        { agentId: 'coord', sandboxName: 'sbx-coord', mode: 'ro' },
      ]),
    ]
    const coordinatorContext = await buildFor(
      'coord', 'coord', 'task-1', undefined, 'ws-1', sharedWorkspaces,
    )
    expect(coordinatorContext).toContain('Shared folder: yours is /shared/shr-test-shared-01 (read-write)')
    expect(coordinatorContext).toContain('task dir projects/ws-1/tasks/task-1/')
    expect(coordinatorContext).not.toContain('yours is /shared/agent-')
    expect(coordinatorContext).not.toContain('| shared /shared/')

    const workerContext = await buildFor(
      'worker', 'coord', 'task-1', undefined, 'ws-1', sharedWorkspaces,
    )
    expect(workerContext).toContain('Shared folder: /shared/shr-worker-folder (read-write)')
    expect(workerContext).toContain('task dir: projects/ws-1/tasks/task-1/')
    expect(workerContext).toContain('read brief/inputs; write result.md + result/')
    expect(workerContext).toContain('Coordinator: Display coord | coord | /shared/shr-test-shared-01')
  })

  it('does not claim read-write access when the Agent is mounted read-only', async () => {
    const sharedWorkspaces = [
      sharedWorkspace('shr-readonly', 'worker', [
        { agentId: 'worker', sandboxName: 'sbx-worker', mode: 'ro' },
      ]),
    ]
    const workerContext = await buildFor(
      'worker', 'coord', 'task-1', undefined, undefined, sharedWorkspaces,
    )
    expect(workerContext).toContain('Shared folder: /shared/shr-readonly (read-only; rebind this Agent rw before writing)')
  })

  it('exposes member aliases to the Coordinator but not to Workers', async () => {
    const aliases = new Map([
      ['worker', 'coder'],
      ['worker-capable', 'backup-coder'],
    ])
    const coordinatorContext = await buildFor('coord', 'coord', 'task-1', aliases)
    expect(coordinatorContext).toContain('Display worker | worker | alias coder | worker | enabled')
    const workerContext = await buildFor('worker', 'coord', 'task-1', aliases)
    expect(workerContext).not.toContain('alias backup-coder')
  })

  it('gives a Worker only its own identity, result path and Coordinator, without delegation guidance', async () => {
    const context = await buildFor('worker', 'coord')
    expect(context).toContain('You: Display worker | worker')
    expect(context).toContain('Coordinator: Display coord | coord')
    expect(context).not.toContain('worker-capable')
    expect(context).not.toContain('Members (Coordinator-only')
    expect(context).not.toContain('model ')
    expect(context).not.toContain('team_delegate_task')
    expect(context).not.toContain('team_wait_for_task')
    expect(context).not.toContain('Delegation')
    expect(context).not.toContain('standard first')
    expect(context).toContain('never end a turn on a plan or progress message')
    expect(context).toContain('SHE sends task.report automatically; no completion mail')
    expect(context).toContain('team_send_message to {"kind":"coordinator"}')
    expect(context).toContain('Current task: task-1')
    expect(context).toContain('Shared folder: /shared/agent-')
    expect(context).toContain('result.md')
    expect(context).not.toContain('execution_log.md')
    expect(context).not.toContain('tool_call_details.md')
    expect(context).not.toContain('tool activity')
  })

  it('uses the explicit resultPath for a Worker when provided', async () => {
    const context = await buildFor(
      'worker', 'coord', 'task-1', undefined, 'ws-1', undefined, undefined,
      '/shared/custom-worker/projects/ws-1/tasks/task-1/out/result.md',
    )
    expect(context).toContain('result: /shared/custom-worker/projects/ws-1/tasks/task-1/out/result.md')
    expect(context).toContain('artifacts: /shared/custom-worker/projects/ws-1/tasks/task-1/out/result/')
    expect(context).toContain('read brief/inputs; Coordinator read-only')
  })

  it('states the shared-folder delegation and automatic task.report loop', async () => {
    const coordinator = await buildFor('coord', 'coord')
    const worker = await buildFor('worker', 'coord')
    expect(coordinator).toContain('write brief.md + inputs there')
    expect(coordinator).toContain('team_delegate_task(workerAgentId, title, briefPath/inputPaths; omit resultPath)')
    expect(coordinator).toContain('Worker writes result.md + result/ in its own shared task dir')
    expect(coordinator).toContain('SHE sends task.report to your mailbox automatically')
    expect(coordinator).toContain('never duplicate via team_send_message')
    expect(worker).toContain('read brief/inputs; write result.md + result/')
    expect(worker).toContain('SHE sends task.report automatically; no completion mail')
    expect(worker).not.toContain('team_delegate_task')
  })

  it('omits the task line for mailbox-only delivery context', async () => {
    const context = await buildFor('worker', 'coord', null)
    expect(context).toContain('Coordinator: Display coord | coord')
    expect(context).not.toContain('Current task:')
  })

  it('treats a coordinator-capable non-active member as a Worker for context', async () => {
    const context = await buildFor('worker-capable', 'coord')
    expect(context).toContain('You: Display worker-capable | worker-capable')
    expect(context).not.toContain('Members (Coordinator-only')
    expect(context).not.toContain('Display worker |')
  })

  it('does not expose the member list when the Coordinator capability is degraded', async () => {
    const agents = new Map<string, AgentInstanceView>([
      ['coord', agent('coord', 'degraded', 'secretary')],
      ['worker', agent('worker', 'worker', 'worker')],
    ])
    const group: AgentGroup = {
      id: 'team-a', schema: 1, name: 'Team A', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, coordinatorAgentId: 'coord',
      createdBy: 'owner', createdAt: 1, updatedAt: 1,
    }
    const members: AgentGroupMember[] = [
      { groupId: 'team-a', agentId: 'coord', enabled: true, addedBy: 'owner', addedAt: 1 },
      { groupId: 'team-a', agentId: 'worker', enabled: true, addedBy: 'owner', addedAt: 2 },
    ]
    const context = await buildTaskTeamPromptContext({ taskId: 'task-1', actorAgentId: 'coord' }, {
      listGroupsForAgent: async () => [group],
      listMembers: async () => members,
      getAgent: async agentId => agents.get(agentId),
    })
    expect(context).not.toContain('Members (Coordinator-only')
    expect(context).toContain('Coordinator: Display coord | coord')
    expect(context).not.toContain('team_delegate_task')
  })

  it('treats an omitted task line as absent when neither task nor workspace exists', async () => {
    const context = await buildTaskTeamPromptContext({ actorAgentId: 'worker' }, {
      listGroupsForAgent: async () => [{
        id: 'team-a', schema: 1, name: 'Team A', kind: 'team', scope: { kind: 'owner' },
        visibility: 'private', capabilities: [], enabled: true, coordinatorAgentId: 'coord',
        createdBy: 'owner', createdAt: 1, updatedAt: 1,
      }],
      listMembers: async () => [],
      getAgent: async agentId => agentId === 'worker' ? agent('worker', 'worker') : agent('coord', 'coordinator'),
    })
    expect(context).toContain('Team: Team A (team-a) · role: worker')
    expect(context).not.toContain('Current task:')
    expect(context).not.toContain('Current workspace:')
  })
})

describe('task file delivery prompt context', () => {
  it('instructs sandbox agents to publish only relative /outbox paths', () => {
    const context = buildTaskFileDeliveryPromptContext({ taskId: 'task-1' })
    expect(context).toContain('task_publish_artifact')
    expect(context).toContain('/outbox')
    expect(context).toContain('routing is host-owned')
    expect(context).toContain('paths relative to /outbox')
    expect(context).not.toContain('Current task:')
    expect(context).not.toContain('team_send_message')
    expect(context).not.toContain('personal shared folder')
    expect(context).not.toContain('Team Agent handoff')
    expect(context).not.toContain('projects/')
  })

  it('keeps user file delivery independent of Team shared-folder rules', () => {
    const context = buildTaskFileDeliveryPromptContext({ taskId: 'task-1', workspaceId: 'ws-1' })
    expect(context).toBeDefined()
    expect(context!.length).toBeLessThanOrEqual(180)
    expect(context).not.toContain('team_delegate_task')
    expect(context).not.toContain('/shared/')
  })

  it('omits the hint outside a task turn', () => {
    expect(buildTaskFileDeliveryPromptContext({})).toBeUndefined()
  })
})

describe('mailbox Team prompt context', () => {
  function setup(actorId: string): { readonly deps: Parameters<typeof buildMailboxTeamPromptContext>[1] } {
    const agents = new Map([
      ['coord', agent('coord', 'coordinator', 'secretary')],
      ['worker', agent('worker', 'worker', 'worker')],
    ])
    const group: AgentGroup = {
      id: 'team-a', schema: 1, name: 'Team A', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, coordinatorAgentId: 'coord',
      createdBy: 'owner', createdAt: 1, updatedAt: 1,
    }
    return {
      deps: {
        listGroupsForAgent: async () => [group],
        listMembers: async () => [
          { groupId: 'team-a', agentId: 'coord', enabled: true, addedBy: 'owner', addedAt: 1 },
          { groupId: 'team-a', agentId: 'worker', enabled: true, addedBy: 'owner', addedAt: 2 },
        ],
        getAgent: async agentId => agents.get(agentId),
        ...(actorId === 'coord'
          ? { listSharedWorkspaces: async () => [sharedWorkspace('shr-test-shared-01', 'coord', [
              { agentId: 'coord', sandboxName: 'sbx-coord', mode: 'rw' },
            ])] }
          : {}),
      },
    }
  }

  it('gives the Coordinator role-scoped mailbox hints without member or file-delivery sections', async () => {
    const { deps } = setup('coord')
    const context = await buildMailboxTeamPromptContext({ actorAgentId: 'coord' }, deps)
    expect(context).toContain('[SHE mailbox team context]')
    expect(context).toContain('Team: Team A (team-a) · role coordinator · current Coordinator: Display coord | coord')
    expect(context).toContain('Shared folder: yours is /shared/shr-test-shared-01')
    // Full membership, action and report semantics stay in team_context and tool descriptions.
    expect(context).not.toContain('team_delegate_task')
    expect(context).not.toContain('team_list_members')
    expect(context).not.toContain('task.report')
    expect(context).not.toContain('Host records tool activity')
    expect(context).not.toContain('Members (Coordinator-only')
    expect(context).not.toContain('/outbox')
    expect(context!.length).toBeLessThanOrEqual(300)
  })

  it('does not tell a Worker to use Coordinator-only delegation or member tools', async () => {
    const { deps } = setup('worker')
    const context = await buildMailboxTeamPromptContext({ actorAgentId: 'worker' }, deps)
    expect(context).toContain('Team: Team A (team-a) · role worker · current Coordinator: Display coord | coord')
    expect(context).not.toContain('team_delegate_task')
    expect(context).not.toContain('team_list_members')
    expect(context).not.toContain('Members (Coordinator-only')
    expect(context).not.toContain('/outbox')
    expect(context!.length).toBeLessThanOrEqual(300)
  })
})

describe('prompt size budgets', () => {
  it('keeps Coordinator, Worker and combined task contexts within budget', async () => {
    const coordinator = await buildFourMemberContext('coord')
    const worker = await buildFourMemberContext('worker-1')
    const delivery = buildTaskFileDeliveryPromptContext({ taskId: 'task-1', workspaceId: 'ws-1' })
    expect(coordinator.team.length).toBeLessThanOrEqual(1_250)
    expect(coordinator.combined.length).toBeLessThanOrEqual(1_450)
    expect(worker.team.length).toBeLessThanOrEqual(650)
    expect(worker.combined.length).toBeLessThanOrEqual(850)
    expect(delivery!.length).toBeLessThanOrEqual(180)
    for (const line of coordinator.team.split('\n').filter(item => item.startsWith('  - '))) {
      expect(line.length).toBeLessThanOrEqual(60)
      expect(line).not.toContain('/shared/')
    }
  })
})

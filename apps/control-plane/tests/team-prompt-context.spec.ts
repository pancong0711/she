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
  }, {
    listGroupsForAgent: async () => [group],
    listMembers: async () => members,
    getAgent: async agentId => agents.get(agentId),
    ...(aliases === undefined ? {} : { aliasOf: (agentId: string) => aliases.get(agentId) }),
    ...(sharedWorkspaces === undefined ? {} : { listSharedWorkspaces: () => sharedWorkspaces }),
  })
}

describe('task Team prompt context', () => {
  it('gives the current Coordinator the full member list', async () => {
    const context = await buildFor('coord', 'coord')
    expect(context).toContain('Members (Coordinator-only visibility)')
    expect(context).toContain('Display coord | coord | coordinator')
    expect(context).toContain('Display worker-capable | worker-capable | worker')
    expect(context).toContain('Display worker | worker | worker')
    expect(context).toContain('Your personal shared folder: /shared/agent-')
    expect(context).toContain('shared /shared/agent-')
    expect(context).toContain('tasks/<taskId>')
    expect(context).toContain('do not ask Workers to write execution_log.md or tool_call_details.md')
    expect(context).toContain('toolCallId')
  })

  it('uses workspace-scoped shared-folder task paths when the task has a Workspace', async () => {
    const coordinatorContext = await buildFor('coord', 'coord', 'task-1', undefined, 'ws-1')
    expect(coordinatorContext).toContain('/projects/ws-1/tasks/task-1/')
    expect(coordinatorContext).toContain('Current Workspace: ws-1')
    expect(coordinatorContext).toContain('/shared/<agentSharedId>/projects/ws-1/tasks/task-1/{brief.md,inputs/,notes/}')
    expect(coordinatorContext).not.toContain('Current Workspace: undefined')

    const workerContext = await buildFor('worker', 'coord', 'task-1', undefined, 'ws-1')
    expect(workerContext).toContain('/projects/ws-1/tasks/task-1/result.md')
    expect(workerContext).toContain('<workerSharedId>/projects/ws-1/tasks/task-1/{result.md,result/}')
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
    expect(coordinatorContext).toContain('Your personal shared folder: /shared/shr-test-shared-01 (read-write)')
    expect(coordinatorContext).toContain('/shared/shr-test-shared-01/projects/ws-1/tasks/task-1/')
    expect(coordinatorContext).toContain('Display worker | worker | worker | enabled | shared /shared/shr-worker-folder')
    expect(coordinatorContext).not.toContain('Your personal shared folder: /shared/agent-')

    const workerContext = await buildFor(
      'worker', 'coord', 'task-1', undefined, 'ws-1', sharedWorkspaces,
    )
    expect(workerContext).toContain('Your personal shared folder: /shared/shr-worker-folder (read-write)')
    expect(workerContext).toContain('/shared/shr-worker-folder/projects/ws-1/tasks/task-1/result.md')
    expect(workerContext).toContain('Current Coordinator: Display coord | coord | shared /shared/shr-test-shared-01')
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
    expect(workerContext).toContain('Your personal shared folder: /shared/shr-readonly (read-only; rebind this Agent rw before writing)')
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

  it('gives a Worker only its own identity and the current Coordinator', async () => {
    const context = await buildFor('worker', 'coord')
    expect(context).toContain('You are: Display worker | worker | worker')
    expect(context).toContain('Current Coordinator: Display coord | coord')
    expect(context).not.toContain('worker-capable')
    expect(context).not.toContain('Members (Coordinator-only visibility)')
    expect(context).not.toContain('model ')
    expect(context).toContain('recipient {"kind":"coordinator"}')
    expect(context).toContain('Current task: task-1')
    expect(context).toContain('Your personal shared folder: /shared/agent-')
    expect(context).toContain('result.md')
    expect(context).toContain('Do not create execution_log.md or tool_call_details.md')
    expect(context).toContain('tool activity automatically by toolCallId')
  })

  it('omits the task line for mailbox-only delivery context', async () => {
    const context = await buildFor('worker', 'coord', null)
    expect(context).toContain('Current Coordinator: Display coord | coord')
    expect(context).not.toContain('Current task:')
  })

  it('treats a coordinator-capable non-active member as a Worker for context', async () => {
    const context = await buildFor('worker-capable', 'coord')
    expect(context).toContain('You are: Display worker-capable | worker-capable | worker')
    expect(context).not.toContain('Members (Coordinator-only visibility)')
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
    expect(context).not.toContain('Members (Coordinator-only visibility)')
    expect(context).toContain('Current Coordinator: Display coord | coord')
  })
})

describe('task file delivery prompt context', () => {
  it('instructs sandbox agents to publish only relative /outbox paths', () => {
    const context = buildTaskFileDeliveryPromptContext({ taskId: 'task-1' })
    expect(context).toContain('Current task: task-1')
    expect(context).toContain('task_publish_artifact')
    expect(context).toContain('/outbox')
    expect(context).toContain('Never accept or invent a user, chat, or connector identifier')
    expect(context).toContain('personal shared folder under /shared/<agentSharedId>')
    expect(context).not.toContain('team_send_file')
  })

  it('includes the workspace-scoped Team shared-folder handoff in task hints', () => {
    const context = buildTaskFileDeliveryPromptContext({ taskId: 'task-1', workspaceId: 'ws-1' })
    expect(context).toContain('personal shared folder under /shared/<agentSharedId>/projects/<workspaceId>/tasks/<taskId>')
    expect(context).toContain('/outbox')
  })

  it('omits the hint outside a task turn', () => {
    expect(buildTaskFileDeliveryPromptContext({})).toBeUndefined()
  })
  it('uses the actual mounted personal folder path in mailbox context', async () => {
    const agents = new Map([
      ['coord', agent('coord', 'coordinator', 'secretary')],
    ])
    const group: AgentGroup = {
      id: 'team-a', schema: 1, name: 'Team A', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, coordinatorAgentId: 'coord',
      createdBy: 'owner', createdAt: 1, updatedAt: 1,
    }
    const context = await buildMailboxTeamPromptContext({ actorAgentId: 'coord' }, {
      listGroupsForAgent: async () => [group],
      listMembers: async () => [],
      getAgent: async agentId => agents.get(agentId),
      listSharedWorkspaces: async () => [sharedWorkspace('shr-test-shared-01', 'coord', [
        { agentId: 'coord', sandboxName: 'sbx-coord', mode: 'rw' },
      ])],
    })
    expect(context).toContain('your personal folder is /shared/shr-test-shared-01')
    expect(context).not.toContain('your personal folder is /shared/agent-')
    expect(context).toContain('Host tool telemetry is authoritative')
  })

  it('builds a minimal mailbox context without member lists or file handoff instructions', async () => {
    const agents = new Map([
      ['coord', agent('coord', 'coordinator', 'secretary')],
      ['worker', agent('worker', 'worker', 'worker')],
    ])
    const group: AgentGroup = {
      id: 'team-a', schema: 1, name: 'Team A', kind: 'team', scope: { kind: 'owner' },
      visibility: 'private', capabilities: [], enabled: true, coordinatorAgentId: 'coord',
      createdBy: 'owner', createdAt: 1, updatedAt: 1,
    }
    const context = await buildMailboxTeamPromptContext({ actorAgentId: 'worker' }, {
      listGroupsForAgent: async () => [group],
      listMembers: async () => [
        { groupId: 'team-a', agentId: 'coord', enabled: true, addedBy: 'owner', addedAt: 1 },
        { groupId: 'team-a', agentId: 'worker', enabled: true, addedBy: 'owner', addedAt: 2 },
      ],
      getAgent: async agentId => agents.get(agentId),
    })
    expect(context).toContain('[SHE mailbox team context]')
    expect(context).toContain('Team: Team A (team-a)')
    expect(context).toContain('current Coordinator: Display coord | coord')
    expect(context).toContain('task.report')
    expect(context).toContain('Shared-folder pointers')
    expect(context).not.toContain('Members (Coordinator-only visibility)')
    expect(context).not.toContain('File handoff')
    expect(context).not.toContain('/outbox')
  })

})

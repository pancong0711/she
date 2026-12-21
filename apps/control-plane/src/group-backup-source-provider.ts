/** Resolve a TeamGroup's current agent/sandbox workspaces without introducing GroupWorkspace. */

import { join } from 'node:path'
import type { AgentGroupMember, Task } from '@she/core'
import type { AgentInstanceView, SandboxView } from '@she/protocol'
import { resolveGroupWorkspaceSources, type GroupBackupSourceProvider, type GroupBackupSourceResolution, type GroupWorkspaceCandidate } from '@she/backup'

export interface GroupBackupSourceProviderDeps {
  readonly listMembers: (groupId: string) => Promise<readonly AgentGroupMember[]>
  readonly listTasks: () => Promise<readonly Task[]>
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined>
  /** TeamGroup.coordinatorAgentId resolver; never derived from legacy agentRole. */
  readonly resolveCoordinator?: (groupId: string) => Promise<string | undefined> | string | undefined
  readonly listSandboxes: () => Promise<readonly SandboxView[]>
  readonly sandboxRoot: string
  readonly hostWorkspacePath: string
}

export class ControlPlaneGroupBackupSourceProvider implements GroupBackupSourceProvider {
  constructor(private readonly deps: GroupBackupSourceProviderDeps) {}

  async resolve(groupId: string): Promise<GroupBackupSourceResolution> {
    const members = (await this.deps.listMembers(groupId)).filter(member => member.enabled)
    const memberAgents = (await Promise.all(members.map(member => this.deps.getAgent(member.agentId))))
      .filter((agent): agent is AgentInstanceView => agent !== undefined)
    const enabledAgentIds = new Set(memberAgents.filter(agent => agent.enabled).map(agent => agent.id))
    // Team-managed sandboxes record the runtime/recipe id (for example
    // `dsh-acp-minimal`) in SandboxView.agentId, while the registered Agent id
    // is `sandbox:<sandboxName>:<runtimeKind>`. Associate them by sandboxName
    // as well so a fresh team with no delegated task is not resolved as an
    // empty backup scope.
    const agentBySandbox = new Map<string, AgentInstanceView>()
    for (const agent of memberAgents) {
      if (agent.enabled && agent.sandboxName !== undefined && agent.sandboxName !== '') {
        agentBySandbox.set(agent.sandboxName, agent)
      }
    }
    const resolvedLeader = await this.deps.resolveCoordinator?.(groupId)
    const leaderAgentId = resolvedLeader !== undefined && enabledAgentIds.has(resolvedLeader)
      ? resolvedLeader
      : undefined
    const tasks = (await this.deps.listTasks()).filter(task => task.teamGroupId === groupId)
    const taskBySandbox = new Map<string, Task>()
    for (const task of tasks) {
      if (task.sandboxName !== null && !taskBySandbox.has(task.sandboxName)) taskBySandbox.set(task.sandboxName, task)
    }
    const warnings: string[] = []
    let sandboxes: readonly SandboxView[]
    try {
      sandboxes = await this.deps.listSandboxes()
    } catch (error) {
      warnings.push(`sandbox broker unavailable during source resolution: ${error instanceof Error ? error.message : String(error)}`)
      sandboxes = []
    }
    const candidates: GroupWorkspaceCandidate[] = []
    for (const sandbox of sandboxes) {
      const task = taskBySandbox.get(sandbox.name)
      const sandboxAgent = agentBySandbox.get(sandbox.name)
      if (sandboxAgent === undefined && !enabledAgentIds.has(sandbox.agentId) && task === undefined) continue
      const agentId = sandboxAgent?.id ?? (enabledAgentIds.has(sandbox.agentId) ? sandbox.agentId : task?.agentId ?? sandbox.agentId)
      const mount = sandbox.workspaceMount
      const rootPath = mount?.source ?? join(this.deps.sandboxRoot, sandbox.name, 'scratch')
      if (agentId === leaderAgentId) {
        candidates.push({
          id: `leader:${sandbox.name}`,
          groupIds: [groupId],
          kind: 'leader-sandbox-workspace',
          workspacePath: rootPath,
          logicalRoot: `agents/${agentId}/leader-workspace`,
          agentId,
          sandboxName: sandbox.name,
          ...(mount === undefined ? {} : { readOnly: mount.readOnly }),
        })
      } else if (task !== undefined) {
        candidates.push({
          id: `task:${task.id}:${sandbox.name}`,
          groupIds: [groupId],
          kind: 'task-sandbox-workspace',
          workspacePath: rootPath,
          logicalRoot: `tasks/${task.id}/workspace`,
          agentId,
          ...(task.agentSessionId === null ? {} : { agentSessionId: task.agentSessionId }),
          taskId: task.id,
          sandboxName: sandbox.name,
          ...(mount === undefined ? {} : { readOnly: mount.readOnly }),
        })
      } else {
        candidates.push({
          id: `agent:${agentId}:${sandbox.name}`,
          groupIds: [groupId],
          kind: 'agent-workspace',
          workspacePath: rootPath,
          logicalRoot: `agents/${agentId}/sandboxes/${sandbox.name}`,
          agentId,
          sandboxName: sandbox.name,
          ...(mount === undefined ? {} : { readOnly: mount.readOnly }),
        })
      }
    }
    const hostAgents = memberAgents.filter(agent => agent.enabled && agent.runtime === 'host' && agent.sandboxName === undefined)
    if (hostAgents.length > 0) {
      for (const agent of hostAgents) {
        candidates.push({
          id: `agent:${agent.id}:host-workspace`,
          groupIds: [groupId],
          kind: 'agent-workspace',
          workspacePath: this.deps.hostWorkspacePath,
          logicalRoot: `agents/${agent.id}/workspace`,
          agentId: agent.id,
        })
      }
    }
    if (candidates.length === 0) warnings.push('group has no associated agent or sandbox workspace')
    const resolved = await resolveGroupWorkspaceSources({
      groupId,
      ...(leaderAgentId === undefined ? {} : { leaderAgentId }),
      candidates,
    })
    return {
      sources: resolved.sources,
      ...(leaderAgentId === undefined ? {} : { leaderAgentId }),
      warnings: [...warnings, ...resolved.warnings],
    }
  }
}

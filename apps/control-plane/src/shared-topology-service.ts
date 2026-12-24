/** Read-only shared-folder topology projection (never a second source of truth). */

import type { AgentGroupRepository, Clock } from '@she/core'
import type {
  AgentInstanceView,
  SandboxView,
  SharedTopologyAgentNodeView,
  SharedTopologyCollaborationView,
  SharedTopologyEdgeView,
  SharedTopologyNodeRef,
  SharedTopologyPersonalFolderView,
  SharedTopologyRoleView,
  SharedTopologyTeamView,
  SharedTopologyView,
  SharedTopologyWorkspaceNodeView,
  SharedWorkspaceView,
} from '@she/protocol'
import { personalSharedResourceId } from './agent-shared-folder-service.js'

export interface SharedTopologyServiceDeps {
  readonly groups: Pick<AgentGroupRepository, 'listAll' | 'listMembers'>
  readonly listAgents: () => Promise<readonly AgentInstanceView[]>
  readonly listSharedWorkspaces: () => Promise<readonly SharedWorkspaceView[]>
  readonly listSandboxes?: () => Promise<readonly SandboxView[]>
  /** Optional host-aggregated pair collaboration hints; never raw task content. */
  readonly listCollaborationMetrics?: () => Promise<readonly SharedTopologyCollaborationView[]>
  readonly clock: Clock
}

function isSystemPersonalFolder(workspace: SharedWorkspaceView): boolean {
  const owner = workspace.ownerAgentId?.trim()
  return owner !== undefined && owner !== '' && personalSharedResourceId(owner) === workspace.id
}

function nodeRef(kind: SharedTopologyNodeRef['kind'], id: string): SharedTopologyNodeRef {
  return { kind, id }
}

function edgeIdOf(kind: SharedTopologyEdgeView['kind'], source: SharedTopologyNodeRef, target: SharedTopologyNodeRef): string {
  return `${kind}:${source.kind}:${source.id}->${target.kind}:${target.id}`
}

export class SharedTopologyService {
  constructor(private readonly deps: SharedTopologyServiceDeps) {}

  async get(): Promise<SharedTopologyView> {
    const [groups, agents, workspaces, sandboxes, collaborationMetrics] = await Promise.all([
      this.deps.groups.listAll(),
      this.deps.listAgents(),
      this.deps.listSharedWorkspaces(),
      this.deps.listSandboxes === undefined ? Promise.resolve([]) : this.deps.listSandboxes(),
      this.deps.listCollaborationMetrics === undefined
        ? Promise.resolve<readonly SharedTopologyCollaborationView[]>([])
        : this.deps.listCollaborationMetrics(),
    ])
    const sandboxByName = new Map(sandboxes.map(sandbox => [sandbox.name, sandbox]))
    const workspaceById = new Map(workspaces.map(workspace => [workspace.id, workspace]))
    const bindingsByResource = new Map<string, Map<string, SharedWorkspaceView['bindings'][number]>>()
    for (const workspace of workspaces) {
      const byAgent = new Map<string, SharedWorkspaceView['bindings'][number]>()
      for (const binding of workspace.bindings) byAgent.set(binding.agentId, binding)
      bindingsByResource.set(workspace.id, byAgent)
    }

    const teamGroups = groups
      .filter(group => group.kind === 'team' && group.enabled && group.archivedAt === undefined)
      .sort((left, right) => left.id.localeCompare(right.id))
    const teamRecords = await Promise.all(teamGroups.map(async group => ({
      group,
      members: (await this.deps.groups.listMembers(group.id)).filter(member => member.enabled),
    })))
    const warnings = new Set<string>()
    const teams: SharedTopologyTeamView[] = []
    const rolesByAgent = new Map<string, SharedTopologyRoleView[]>()
    const coordinatorTeamsByAgent = new Map<string, string[]>()
    for (const { group, members } of teamRecords) {
      const memberIds = new Set(members.map(member => member.agentId.trim()).filter(agentId => agentId !== ''))
      const coordinatorAgentId = group.coordinatorAgentId?.trim() || undefined
      if (coordinatorAgentId !== undefined) memberIds.add(coordinatorAgentId)
      const sortedMembers = [...memberIds].sort((left, right) => left.localeCompare(right))
      teams.push({
        teamId: group.id,
        name: group.name,
        ...(coordinatorAgentId === undefined ? {} : { coordinatorAgentId }),
        memberAgentIds: sortedMembers,
      })
      if (coordinatorAgentId === undefined) {
        warnings.add(`team ${group.id} has no current coordinator`)
      } else {
        const coordinated = coordinatorTeamsByAgent.get(coordinatorAgentId) ?? []
        coordinated.push(group.id)
        coordinatorTeamsByAgent.set(coordinatorAgentId, coordinated)
        if (!members.some(member => member.agentId === coordinatorAgentId)) {
          warnings.add(`team ${group.id} coordinator ${coordinatorAgentId} is not an enabled member`)
        }
      }
      for (const agentId of sortedMembers) {
        const roles = rolesByAgent.get(agentId) ?? []
        roles.push({
          teamId: group.id,
          role: coordinatorAgentId === agentId ? 'coordinator' : 'worker',
        })
        rolesByAgent.set(agentId, roles)
      }
    }

    const agentNodes: SharedTopologyAgentNodeView[] = agents
      .map(agent => {
        const personalId = personalSharedResourceId(agent.id)
        const workspace = workspaceById.get(personalId)
        const binding = bindingsByResource.get(personalId)?.get(agent.id)
        const personalFolder: SharedTopologyPersonalFolderView | undefined = workspace === undefined
          ? undefined
          : {
              resourceId: workspace.id,
              name: workspace.name,
              mountPath: workspace.mountPath,
              source: 'system-auto',
              mounted: binding !== undefined,
              readOnly: binding?.mode === 'ro',
            }
        return {
          agentId: agent.id,
          displayName: agent.displayName,
          ...(agent.sandboxName === undefined ? {} : { sandboxName: agent.sandboxName }),
          enabled: agent.enabled,
          health: agent.health,
          rolesByTeam: [...(rolesByAgent.get(agent.id) ?? [])].sort((left, right) => left.teamId.localeCompare(right.teamId)),
          ...(personalFolder === undefined ? {} : { personalFolder }),
        }
      })
      .sort((left, right) => left.agentId.localeCompare(right.agentId))

    const workspacesView: SharedTopologyWorkspaceNodeView[] = workspaces
      .filter(workspace => !isSystemPersonalFolder(workspace))
      .map((workspace): SharedTopologyWorkspaceNodeView => ({
        resourceId: workspace.id,
        name: workspace.name,
        ...(workspace.ownerAgentId === undefined ? {} : { ownerAgentId: workspace.ownerAgentId }),
        mountPath: workspace.mountPath,
        source: 'manual',
        ...(workspace.expiresAt === undefined ? {} : { expiresAt: workspace.expiresAt }),
        bindings: workspace.bindings.map(binding => ({
          agentId: binding.agentId,
          sandboxName: binding.sandboxName,
          mode: binding.mode,
          sandboxStatus: binding.sandboxStatus,
          pendingRecreate: sandboxByName.get(binding.sandboxName)?.pendingRecreate === true,
        })),
      }))
      .sort((left, right) => left.resourceId.localeCompare(right.resourceId))

    const edges = new Map<string, SharedTopologyEdgeView>()
    const addEdge = (edge: SharedTopologyEdgeView): void => {
      if (!edges.has(edge.edgeId)) edges.set(edge.edgeId, edge)
    }
    const actualMode = (agentId: string, resourceId: string): 'ro' | 'rw' | undefined =>
      bindingsByResource.get(resourceId)?.get(agentId)?.mode

    // Personal folder ownership edges (agent owns its system folder rw).
    for (const agent of agentNodes) {
      const folder = agent.personalFolder
      if (folder === undefined) continue
      const mode = actualMode(agent.agentId, folder.resourceId)
      const applied = mode === 'rw'
      addEdge({
        edgeId: edgeIdOf(
          'personal-folder-owner',
          nodeRef('agent', agent.agentId),
          nodeRef('personal-folder', folder.resourceId),
        ),
        kind: 'personal-folder-owner',
        source: nodeRef('agent', agent.agentId),
        target: nodeRef('personal-folder', folder.resourceId),
        mode: 'rw',
        editable: false,
        derived: true,
        status: applied ? 'applied' : 'drift',
        ...(applied ? {} : { statusReason: `owner binding is ${mode ?? 'missing'}, expected rw` }),
      })
    }

    // Team star edges: coordinator <-> member read-only, derived from Team membership.
    for (const { group, members } of teamRecords) {
      const coordinatorAgentId = group.coordinatorAgentId?.trim() || undefined
      const coordinatorFolder = coordinatorAgentId === undefined
        ? undefined
        : workspaceById.get(personalSharedResourceId(coordinatorAgentId))
      const memberIds = new Set(members.map(member => member.agentId.trim()).filter(agentId => agentId !== ''))
      if (coordinatorAgentId !== undefined) memberIds.add(coordinatorAgentId)
      if (coordinatorAgentId === undefined) continue
      if (coordinatorFolder === undefined) {
        warnings.add(`team ${group.id} coordinator ${coordinatorAgentId} has no personal folder`)
      }
      for (const memberId of memberIds) {
        if (memberId === coordinatorAgentId) continue
        const memberFolder = workspaceById.get(personalSharedResourceId(memberId))
        if (memberFolder === undefined) {
          warnings.add(`team ${group.id} member ${memberId} has no personal folder`)
        } else {
          const mode = actualMode(coordinatorAgentId, memberFolder.id)
          const applied = mode === 'ro'
          const source = nodeRef('agent', coordinatorAgentId)
          const target = nodeRef('personal-folder', memberFolder.id)
          addEdge({
            edgeId: edgeIdOf('team-star', source, target),
            kind: 'team-star',
            source,
            target,
            mode: 'ro',
            editable: false,
            derived: true,
            teamId: group.id,
            status: applied ? 'applied' : 'drift',
            ...(applied ? {} : { statusReason: `coordinator binding is ${mode ?? 'missing'}, expected ro` }),
          })
          if (!applied) warnings.add(`team ${group.id}: coordinator ${coordinatorAgentId} is missing ro mount for ${memberId}`)
        }
        if (coordinatorFolder !== undefined) {
          const mode = actualMode(memberId, coordinatorFolder.id)
          const applied = mode === 'ro'
          const source = nodeRef('agent', memberId)
          const target = nodeRef('personal-folder', coordinatorFolder.id)
          addEdge({
            edgeId: edgeIdOf('team-star', source, target),
            kind: 'team-star',
            source,
            target,
            mode: 'ro',
            editable: false,
            derived: true,
            teamId: group.id,
            status: applied ? 'applied' : 'drift',
            ...(applied ? {} : { statusReason: `member binding is ${mode ?? 'missing'}, expected ro` }),
          })
          if (!applied) warnings.add(`team ${group.id}: member ${memberId} is missing ro mount for coordinator ${coordinatorAgentId}`)
        }
      }
    }

    // Manual workspace bindings.
    for (const workspace of workspacesView) {
      for (const binding of workspace.bindings) {
        const source = nodeRef('agent', binding.agentId)
        const target = nodeRef('workspace', workspace.resourceId)
        addEdge({
          edgeId: edgeIdOf('workspace-mount', source, target),
          kind: 'workspace-mount',
          source,
          target,
          mode: binding.mode,
          editable: true,
          derived: false,
          status: 'applied',
        })
      }
    }

    // Explicit personal-folder shares beyond Team-derived star edges (share2x).
    for (const workspace of workspaces) {
      if (!isSystemPersonalFolder(workspace)) continue
      const ownerAgentId = workspace.ownerAgentId!.trim()
      for (const binding of workspace.bindings) {
        if (binding.agentId === ownerAgentId) continue
        const source = nodeRef('agent', binding.agentId)
        const target = nodeRef('personal-folder', workspace.id)
        const teamEdgeId = edgeIdOf('team-star', source, target)
        if (edges.has(teamEdgeId)) continue
        const sourceTeams = coordinatorTeamsByAgent.get(ownerAgentId) ?? []
        const targetTeams = coordinatorTeamsByAgent.get(binding.agentId) ?? []
        const crossTeam = sourceTeams.some(sourceTeamId =>
          targetTeams.some(targetTeamId => targetTeamId !== sourceTeamId))
        if (crossTeam && binding.mode === 'ro') {
          addEdge({
            edgeId: edgeIdOf('cross-team-coordinator', source, target),
            kind: 'cross-team-coordinator',
            source,
            target,
            mode: 'ro',
            editable: true,
            derived: false,
            status: 'applied',
          })
          continue
        }
        // Remaining personal-folder bindings are explicit share2x or stale
        // cross-Team mounts awaiting reconciliation; projection stays read-only
        // and shows the actual binding as an editable mount.
        addEdge({
          edgeId: edgeIdOf('workspace-mount', source, target),
          kind: 'workspace-mount',
          source,
          target,
          mode: binding.mode,
          editable: true,
          derived: false,
          status: 'applied',
        })
      }
    }

    for (const agent of agentNodes) {
      const mountCount = workspaces.reduce((count, workspace) =>
        count + (workspace.bindings.some(binding => binding.agentId === agent.agentId) ? 1 : 0), 0)
      if (mountCount > 16) {
        warnings.add(`agent ${agent.agentId} has ${String(mountCount)} shared mounts, exceeding the 16-mount limit`)
      }
    }

    const knownAgentIds = new Set(agentNodes.map(agent => agent.agentId))
    const collaboration = collaborationMetrics
      .filter(item => knownAgentIds.has(item.sourceAgentId) && knownAgentIds.has(item.targetAgentId))
      .map(item => ({
        sourceAgentId: item.sourceAgentId,
        targetAgentId: item.targetAgentId,
        taskInteractions: Math.max(0, item.taskInteractions),
        outputFiles: Math.max(0, item.outputFiles),
        outputBytes: Math.max(0, item.outputBytes),
        outputByteSquareSum: Math.max(0, item.outputByteSquareSum),
      }))
    return {
      schema: 1,
      generatedAt: this.deps.clock.now(),
      teams,
      agents: agentNodes,
      workspaces: workspacesView,
      edges: [...edges.values()].sort((left, right) => left.edgeId.localeCompare(right.edgeId)),
      warnings: [...warnings].sort((left, right) => left.localeCompare(right)),
      ...(collaboration.length === 0 ? {} : { collaboration }),
    }
  }
}

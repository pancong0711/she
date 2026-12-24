import { describe, expect, it } from 'vitest'
import { InMemoryAgentGroupRepository } from '@she/control'
import type {
  AgentInstanceView,
  SandboxView,
  SharedTopologyCollaborationView,
  SharedTopologyEdgeView,
  SharedWorkspaceView,
} from '@she/protocol'
import { personalSharedResourceId } from '../src/agent-shared-folder-service.js'
import { SharedTopologyService } from '../src/shared-topology-service.js'

function agent(id: string, sandboxName: string): AgentInstanceView {
  return {
    id,
    displayName: `Display ${id}`,
    kind: 'dsh',
    adapterId: 'dsh',
    runtime: 'sandbox',
    sandboxName,
    health: 'healthy',
    enabled: true,
    capabilities: ['agent.prompt'],
  }
}

function workspace(
  id: string,
  bindings: readonly { readonly agentId: string; readonly sandboxName: string; readonly mode: 'ro' | 'rw'; readonly sandboxStatus?: 'running' | 'stopped' }[],
  ownerAgentId?: string,
): SharedWorkspaceView {
  return {
    id,
    name: id,
    ...(ownerAgentId === undefined ? {} : { ownerAgentId }),
    mountPath: `/shared/${id}`,
    createdAt: 1,
    updatedAt: 1,
    bindings: bindings.map(binding => ({
      agentId: binding.agentId,
      sandboxName: binding.sandboxName,
      mode: binding.mode,
      sandboxStatus: binding.sandboxStatus ?? 'running',
    })),
  }
}

async function setup(
  workspaces: readonly SharedWorkspaceView[],
  options: {
    readonly secondCoordinatorTeam?: boolean
    readonly collaboration?: readonly SharedTopologyCollaborationView[]
  } = {},
) {
  const groups = new InMemoryAgentGroupRepository()
  await groups.save({
    id: 'team-a',
    schema: 1,
    name: 'Team A',
    kind: 'team',
    scope: { kind: 'owner' },
    visibility: 'private',
    capabilities: [],
    enabled: true,
    coordinatorAgentId: 'coord',
    createdBy: 'owner',
    createdAt: 1,
    updatedAt: 1,
  })
  await groups.saveMember({ groupId: 'team-a', agentId: 'coord', enabled: true, addedBy: 'owner', addedAt: 1 })
  await groups.saveMember({ groupId: 'team-a', agentId: 'worker', enabled: true, addedBy: 'owner', addedAt: 2 })
  if (options.secondCoordinatorTeam === true) {
    await groups.save({
      id: 'team-b',
      schema: 1,
      name: 'Team B',
      kind: 'team',
      scope: { kind: 'owner' },
      visibility: 'private',
      capabilities: [],
      enabled: true,
      coordinatorAgentId: 'viewer',
      createdBy: 'owner',
      createdAt: 1,
      updatedAt: 1,
    })
    await groups.saveMember({ groupId: 'team-b', agentId: 'viewer', enabled: true, addedBy: 'owner', addedAt: 1 })
  }
  const agents = [agent('coord', 'sbx-coord'), agent('worker', 'sbx-worker'), agent('viewer', 'sbx-viewer')]
  const sandboxes: SandboxView[] = agents.map(item => ({
    name: item.sandboxName!,
    role: 'worker',
    agentId: item.id,
    status: 'running',
    networkMode: 'egress',
    ...(item.id === 'worker' ? { pendingRecreate: true } : {}),
  }))
  const service = new SharedTopologyService({
    groups,
    listAgents: async () => agents,
    listSharedWorkspaces: async () => workspaces,
    listSandboxes: async () => sandboxes,
    ...(options.collaboration === undefined
      ? {}
      : { listCollaborationMetrics: async () => options.collaboration! }),
    clock: { now: () => 1_000 },
  })
  return { service }
}

function edge(
  edges: readonly SharedTopologyEdgeView[],
  kind: SharedTopologyEdgeView['kind'],
  sourceId: string,
  targetId: string,
): SharedTopologyEdgeView | undefined {
  return edges.find(item => item.kind === kind && item.source.id === sourceId && item.target.id === targetId)
}

describe('SharedTopologyService', () => {
  it('projects team stars, personal folders, manual workspace bindings and derived edge statuses', async () => {
    const coordFolder = personalSharedResourceId('coord')
    const workerFolder = personalSharedResourceId('worker')
    const { service } = await setup([
      workspace(coordFolder, [
        { agentId: 'coord', sandboxName: 'sbx-coord', mode: 'rw' },
        { agentId: 'worker', sandboxName: 'sbx-worker', mode: 'ro' },
      ], 'coord'),
      workspace(workerFolder, [
        { agentId: 'worker', sandboxName: 'sbx-worker', mode: 'rw' },
        { agentId: 'coord', sandboxName: 'sbx-coord', mode: 'ro' },
      ], 'worker'),
      workspace('shared-docs', [
        { agentId: 'coord', sandboxName: 'sbx-coord', mode: 'rw' },
        { agentId: 'worker', sandboxName: 'sbx-worker', mode: 'ro' },
      ]),
    ])

    const topology = await service.get()
    expect(topology).toMatchObject({ schema: 1, generatedAt: 1_000, warnings: [] })
    expect(topology.teams).toEqual([{
      teamId: 'team-a',
      name: 'Team A',
      coordinatorAgentId: 'coord',
      memberAgentIds: ['coord', 'worker'],
    }])
    expect(topology.agents.find(item => item.agentId === 'coord')).toMatchObject({
      rolesByTeam: [{ teamId: 'team-a', role: 'coordinator' }],
      personalFolder: {
        resourceId: coordFolder,
        source: 'system-auto',
        mounted: true,
        readOnly: false,
      },
    })
    expect(topology.workspaces).toEqual([expect.objectContaining({
      resourceId: 'shared-docs',
      source: 'manual',
      bindings: expect.arrayContaining([
        expect.objectContaining({ agentId: 'coord', mode: 'rw', pendingRecreate: false }),
        expect.objectContaining({ agentId: 'worker', mode: 'ro', pendingRecreate: true }),
      ]),
    })])

    expect(edge(topology.edges, 'personal-folder-owner', 'coord', coordFolder)).toMatchObject({
      mode: 'rw', editable: false, derived: true, status: 'applied',
    })
    expect(edge(topology.edges, 'team-star', 'coord', workerFolder)).toMatchObject({
      mode: 'ro', editable: false, derived: true, teamId: 'team-a', status: 'applied',
    })
    expect(edge(topology.edges, 'team-star', 'worker', coordFolder)).toMatchObject({
      mode: 'ro', status: 'applied',
    })
    expect(edge(topology.edges, 'workspace-mount', 'coord', 'shared-docs')).toMatchObject({
      mode: 'rw', editable: true, derived: false, status: 'applied',
    })
    expect(edge(topology.edges, 'workspace-mount', 'worker', 'shared-docs')).toMatchObject({
      mode: 'ro', status: 'applied',
    })
  })

  it('classifies a read-only binding between two different Team Coordinators as a cross-team edge', async () => {
    const coordFolder = personalSharedResourceId('coord')
    const { service } = await setup([
      workspace(coordFolder, [
        { agentId: 'coord', sandboxName: 'sbx-coord', mode: 'rw' },
        { agentId: 'viewer', sandboxName: 'sbx-viewer', mode: 'ro' },
      ], 'coord'),
    ], { secondCoordinatorTeam: true })

    const topology = await service.get()
    expect(edge(topology.edges, 'cross-team-coordinator', 'viewer', coordFolder)).toMatchObject({
      mode: 'ro',
      editable: true,
      derived: false,
      status: 'applied',
    })
    expect(edge(topology.edges, 'workspace-mount', 'viewer', coordFolder)).toBeUndefined()
  })

  it('reports drift for missing team-star bindings and projects extra share2x bindings as editable edges', async () => {
    const coordFolder = personalSharedResourceId('coord')
    const workerFolder = personalSharedResourceId('worker')
    const { service } = await setup([
      workspace(coordFolder, [
        { agentId: 'coord', sandboxName: 'sbx-coord', mode: 'rw' },
        { agentId: 'viewer', sandboxName: 'sbx-viewer', mode: 'ro' },
      ], 'coord'),
      workspace(workerFolder, [
        { agentId: 'worker', sandboxName: 'sbx-worker', mode: 'rw' },
      ], 'worker'),
    ])

    const topology = await service.get()
    expect(edge(topology.edges, 'team-star', 'coord', workerFolder)).toMatchObject({
      status: 'drift',
      statusReason: expect.stringContaining('missing'),
    })
    expect(edge(topology.edges, 'team-star', 'worker', coordFolder)).toMatchObject({
      status: 'drift',
      statusReason: expect.stringContaining('missing'),
    })
    expect(edge(topology.edges, 'workspace-mount', 'viewer', coordFolder)).toMatchObject({
      mode: 'ro', editable: true, derived: false, status: 'applied',
    })
    expect(topology.warnings).toEqual(expect.arrayContaining([
      expect.stringContaining('coordinator coord is missing ro mount for worker'),
      expect.stringContaining('member worker is missing ro mount for coordinator coord'),
    ]))
  })
  it('passes only known-Agent collaboration signals through as a bounded optional hint', async () => {
    const coordFolder = personalSharedResourceId('coord')
    const { service } = await setup([
      workspace(coordFolder, [
        { agentId: 'coord', sandboxName: 'sbx-coord', mode: 'rw' },
        { agentId: 'worker', sandboxName: 'sbx-worker', mode: 'ro' },
      ], 'coord'),
    ], {
      collaboration: [
        {
          sourceAgentId: 'coord',
          targetAgentId: 'worker',
          taskInteractions: 4,
          outputFiles: 2,
          outputBytes: 2048,
          outputByteSquareSum: 2_097_152,
        },
        {
          sourceAgentId: 'coord',
          targetAgentId: 'unknown-agent',
          taskInteractions: 99,
          outputFiles: 99,
          outputBytes: 99,
          outputByteSquareSum: 99,
        },
      ],
    })
    const topology = await service.get()
    expect(topology.collaboration).toEqual([{
      sourceAgentId: 'coord',
      targetAgentId: 'worker',
      taskInteractions: 4,
      outputFiles: 2,
      outputBytes: 2048,
      outputByteSquareSum: 2_097_152,
    }])
  })

})

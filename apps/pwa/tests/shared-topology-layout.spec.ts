import { describe, expect, it } from 'vitest'
import type { SharedTopologyAgentNodeView, SharedTopologyView } from '@she/protocol'
import {
  buildSharedTopologyLayout,
  collaborationPairKey,
  collaborationSignalWeight,
  type CollaborationSignal,
} from '../src/shared-topology-layout.js'

function agent(
  agentId: string,
  displayName: string,
  teamId: string,
  role: 'coordinator' | 'worker',
): SharedTopologyAgentNodeView {
  return {
    agentId,
    displayName,
    sandboxName: `sb-${agentId}`,
    enabled: true,
    health: 'healthy',
    rolesByTeam: [{ teamId, role }],
    personalFolder: {
      resourceId: `agent-${agentId}-shared`,
      name: `${displayName} shared`,
      mountPath: `/shared/agent-${agentId}-shared`,
      source: 'system-auto',
      mounted: true,
      readOnly: false,
    },
  }
}

function fixture(): SharedTopologyView {
  return {
    schema: 1,
    generatedAt: 1,
    teams: [
      { teamId: 'team-a', name: 'Alpha', coordinatorAgentId: 'a', memberAgentIds: ['a', 'b', 'c'] },
      { teamId: 'team-b', name: 'Beta', coordinatorAgentId: 'd', memberAgentIds: ['d'] },
    ],
    agents: [
      agent('a', 'Coordinator A', 'team-a', 'coordinator'),
      agent('b', 'Worker B', 'team-a', 'worker'),
      agent('c', 'Worker C', 'team-a', 'worker'),
      agent('d', 'Coordinator D', 'team-b', 'coordinator'),
    ],
    workspaces: [
      {
        resourceId: 'ws-shared',
        name: 'Shared Docs',
        mountPath: '/shared/ws-shared',
        source: 'manual',
        bindings: [{
          agentId: 'b',
          sandboxName: 'sb-b',
          mode: 'rw',
          sandboxStatus: 'running',
          pendingRecreate: false,
        }],
      },
    ],
    edges: [],
    warnings: [],
  }
}

function distance(
  nodes: readonly { readonly key: string; readonly x: number; readonly y: number }[],
  left: string,
  right: string,
): number {
  const a = nodes.find(node => node.key === left)!
  const b = nodes.find(node => node.key === right)!
  return Math.hypot(a.x - b.x, a.y - b.y)
}

describe('shared topology layout', () => {
  it('is deterministic and places Team Coordinators inside their islands', () => {
    const topology = fixture()
    const first = buildSharedTopologyLayout(topology)
    const second = buildSharedTopologyLayout(topology)
    expect(second).toEqual(first)
    expect(first.islands).toHaveLength(2)
    for (const island of first.islands) {
      const coordinatorId = island.coordinatorAgentId
      expect(coordinatorId).toBeDefined()
      const coordinator = first.nodes.find(node => node.key === `agent:${coordinatorId}`)!
      expect(Math.abs(coordinator.x - island.centerX)).toBeLessThan(30)
      expect(Math.abs(coordinator.y - island.centerY)).toBeLessThan(30)
    }
  })

  it('separates Team islands and attaches personal folders to their owners', () => {
    const layout = buildSharedTopologyLayout(fixture())
    const [alpha, beta] = layout.islands
    expect(alpha).toBeDefined()
    expect(beta).toBeDefined()
    const alphaRight = alpha!.x + alpha!.width
    const betaLeft = beta!.x
    expect(betaLeft).toBeGreaterThanOrEqual(alphaRight)
    const owner = layout.nodes.find(node => node.key === 'agent:b')!
    const folder = layout.nodes.find(node => node.key === 'personal-folder:agent-b-shared')!
    const folderDistance = Math.hypot(folder.x - owner.x, folder.y - owner.y)
    expect(folderDistance).toBeGreaterThan(30)
    expect(folderDistance).toBeLessThanOrEqual(60)
  })

  it('only lays out selected visible Agents and keeps one node for multi-Team Agents', () => {
    const topology = fixture()
    const withUnassigned = [...topology.agents, {
      ...agent('e', 'Solo E', 'team-b', 'worker'),
      rolesByTeam: [],
      personalFolder: undefined,
    }]
    const full = buildSharedTopologyLayout({ ...topology, agents: withUnassigned })
    expect(full.nodes.some(node => node.key === 'agent:e')).toBe(true)
    const hidden = buildSharedTopologyLayout(
      { ...topology, agents: withUnassigned },
      { visibleAgentIds: new Set(['a', 'b', 'c', 'd']) },
    )
    expect(hidden.nodes.some(node => node.key === 'agent:e')).toBe(false)

    const multiTeam: SharedTopologyView = {
      ...topology,
      teams: [
        ...topology.teams,
        { teamId: 'team-c', name: 'Gamma', coordinatorAgentId: 'a', memberAgentIds: ['a', 'e'] },
      ],
      agents: [
        ...topology.agents,
        { ...agent('e', 'Worker E', 'team-c', 'worker'), rolesByTeam: [{ teamId: 'team-c', role: 'worker' }] },
      ],
    }
    const multiLayout = buildSharedTopologyLayout(multiTeam)
    expect(multiLayout.nodes.filter(node => node.key === 'agent:a')).toHaveLength(1)
  })


  it('never pushes close ring neighbours apart and keeps every shift within the Euclidean budget', () => {
    const workers = Array.from({ length: 10 }, (_, index) => String.fromCharCode('b'.charCodeAt(0) + index))
    const topology: SharedTopologyView = {
      schema: 1,
      generatedAt: 1,
      teams: [{
        teamId: 'team-big',
        name: 'Big Team',
        coordinatorAgentId: 'a',
        memberAgentIds: ['a', ...workers],
      }],
      agents: [
        agent('a', 'Coordinator A', 'team-big', 'coordinator'),
        ...workers.map(workerId => agent(workerId, `Worker ${workerId}`, 'team-big', 'worker')),
      ],
      workspaces: [],
      edges: [],
      warnings: [],
    }
    const heavy: CollaborationSignal = {
      taskInteractions: 100,
      outputFiles: 30,
      outputBytes: 1024 ** 3,
      outputByteSquareSum: 1024 ** 6,
    }
    const strength = 0.28
    const plain = buildSharedTopologyLayout(topology)
    const weighted = buildSharedTopologyLayout(topology, {
      collaboration: new Map([[collaborationPairKey('b', 'c'), heavy]]),
      collaborationStrength: strength,
    })
    const plainBc = distance(plain.nodes, 'agent:b', 'agent:c')
    const weightedBc = distance(weighted.nodes, 'agent:b', 'agent:c')
    expect(weightedBc).toBeLessThan(plainBc)

    // The shift budget is 26px * strength in Euclidean distance, not per axis.
    const budget = 26 * strength + 1e-6
    for (const id of ['b', 'c']) {
      const before = plain.nodes.find(node => node.key === `agent:${id}`)!
      const after = weighted.nodes.find(node => node.key === `agent:${id}`)!
      expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThanOrEqual(budget)
    }
  })

  it('normalises only visible same-Team pairs so unrelated signals cannot distort spacing', () => {
    const topology = fixture()
    const withinTeam = new Map<string, CollaborationSignal>([[
      collaborationPairKey('b', 'c'),
      { taskInteractions: 5, outputFiles: 2, outputBytes: 4096, outputByteSquareSum: 4096 ** 2 },
    ]])
    const baseline = buildSharedTopologyLayout(topology, { collaboration: withinTeam })
    const withCrossTeam = buildSharedTopologyLayout(topology, {
      collaboration: new Map([
        ...withinTeam,
        [collaborationPairKey('a', 'd'), {
          taskInteractions: 10_000,
          outputFiles: 10_000,
          outputBytes: 1024 ** 4,
          outputByteSquareSum: 1024 ** 12,
        }],
      ]),
    })
    expect(withCrossTeam).toEqual(baseline)
  })

  it('treats task/file evidence as a bounded secondary spacing signal', () => {
    const topology = fixture()
    const lightKey = collaborationPairKey('b', 'c')
    const heavyKey = collaborationPairKey('b', 'c')
    expect(lightKey).toBe(heavyKey)
    const light: CollaborationSignal = {
      taskInteractions: 1,
      outputFiles: 1,
      outputBytes: 1024,
      outputByteSquareSum: 1024 ** 2,
    }
    const heavy: CollaborationSignal = {
      taskInteractions: 80,
      outputFiles: 24,
      outputBytes: 400 * 1024 * 1024,
      outputByteSquareSum: (400 * 1024 * 1024) ** 2,
    }
    expect(collaborationSignalWeight(heavy)).toBeGreaterThan(collaborationSignalWeight(light))
    expect(Number.isFinite(collaborationSignalWeight({
      taskInteractions: Number.MAX_SAFE_INTEGER,
      outputFiles: Number.MAX_SAFE_INTEGER,
      outputBytes: Number.MAX_SAFE_INTEGER,
      outputByteSquareSum: Number.MAX_SAFE_INTEGER ** 2,
    }))).toBe(true)

    const plain = buildSharedTopologyLayout(topology)
    const weighted = buildSharedTopologyLayout(topology, {
      collaboration: new Map([[heavyKey, heavy]]),
      collaborationStrength: 0.4,
    })
    const plainBc = distance(plain.nodes, 'agent:b', 'agent:c')
    const weightedBc = distance(weighted.nodes, 'agent:b', 'agent:c')
    expect(weightedBc).toBeLessThan(plainBc)

    // The strongest signal must not override topology by moving a node more
    // than the bounded shift budget.
    const bPlain = plain.nodes.find(node => node.key === 'agent:b')!
    const bWeighted = weighted.nodes.find(node => node.key === 'agent:b')!
    expect(Math.hypot(bWeighted.x - bPlain.x, bWeighted.y - bPlain.y)).toBeLessThanOrEqual(14)
  })
})

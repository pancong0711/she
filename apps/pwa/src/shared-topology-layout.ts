/**
 * Deterministic, topology-first layout for the shared-folder graph.
 *
 * Permission/membership structure is always the primary layout signal:
 * - each Team gets an island;
 * - its current Coordinator sits at the centre and Workers form a ring;
 * - auto-created personal folders stay attached to their owner;
 * - manual Workspaces sit below the agents they are connected to.
 *
 * Optional collaboration signals may gently pull frequently interacting
 * agents closer. They are deliberately bounded and only used as a secondary
 * signal so the picture never implies a permission edge that does not exist.
 */

import type { SharedTopologyView } from '@she/protocol'

export interface CollaborationSignal {
  /** Number of host-observed task interactions between two Agents. */
  readonly taskInteractions: number
  /** Number of output files produced/consumed by the pair's tasks. */
  readonly outputFiles: number
  /** Sum of file sizes in bytes (kept for display/debugging). */
  readonly outputBytes: number
  /** Sum of squared file sizes in bytes²; log-compressed before layout. */
  readonly outputByteSquareSum: number
}

export interface TopologyLayoutNode {
  readonly key: string
  readonly kind: 'agent' | 'personal-folder' | 'workspace'
  readonly id: string
  readonly x: number
  readonly y: number
  readonly radius: number
  readonly label: string
  readonly teamId?: string
  readonly role?: 'coordinator' | 'worker'
  readonly ownerAgentId?: string
}

export interface TopologyLayoutIsland {
  readonly teamId: string
  readonly name: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly centerX: number
  readonly centerY: number
  readonly coordinatorAgentId?: string
  readonly memberCount: number
}

export interface TopologyLayout {
  readonly nodes: readonly TopologyLayoutNode[]
  readonly islands: readonly TopologyLayoutIsland[]
  readonly width: number
  readonly height: number
}

export interface TopologyLayoutOptions {
  /** Only agents in this set are laid out. Defaults to every Agent node. */
  readonly visibleAgentIds?: ReadonlySet<string>
  /** Canonical pair key (see `collaborationPairKey`) -> observed signal. */
  readonly collaboration?: ReadonlyMap<string, CollaborationSignal>
  /** Maximum fractional shortening (0..0.5). Default 0.28. */
  readonly collaborationStrength?: number
}

const AGENT_RADIUS = 24
const FOLDER_RADIUS = 17
const WORKSPACE_RADIUS = 29
const FOLDER_OFFSET = AGENT_RADIUS + 26
const ISLAND_PADDING = 44
const ISLAND_GAP_X = 84
const ISLAND_GAP_Y = 88
const GRID_COLUMNS = 2
const MIN_AGENT_PAIR_DISTANCE = 66
const MAX_COLLABORATION_SHIFT = 26
const GIB_SQUARED = 1024 ** 6

export function topologyNodeKey(kind: TopologyLayoutNode['kind'], id: string): string {
  return `${kind}:${id}`
}

export function collaborationPairKey(leftAgentId: string, rightAgentId: string): string {
  return leftAgentId < rightAgentId
    ? `${leftAgentId}|${rightAgentId}`
    : `${rightAgentId}|${leftAgentId}`
}

function finiteNonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Convert raw host telemetry into a bounded, comparable pair signal.
 *
 * Raw counts are heavy-tailed and squared byte sizes grow with the square of
 * file size (and overflow quickly). We therefore log-compress every term and
 * normalise byte² to GiB² first. Callers can treat the result as a ranking
 * weight, not as a human-readable unit.
 */
export function collaborationSignalWeight(signal: CollaborationSignal): number {
  const interactions = Math.log1p(finiteNonNegative(signal.taskInteractions))
  const files = Math.log1p(finiteNonNegative(signal.outputFiles))
  const squaredGib = finiteNonNegative(signal.outputByteSquareSum) / GIB_SQUARED
  const sizeTerm = Math.log1p(Math.min(squaredGib, 1_000_000_000_000))
  return 0.55 * interactions + 0.25 * files + 0.2 * sizeTerm
}

function hashIndex(value: string, mod: number): number {
  let hash = 2_166_136_261
  for (const char of value) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 16_777_619)
  }
  return Math.abs(hash) % mod
}

function stableAngle(agentId: string): number {
  return (hashIndex(agentId, 360) * Math.PI) / 180
}

interface PlacedAgent {
  readonly agentId: string
  x: number
  y: number
  readonly baseX: number
  readonly baseY: number
  readonly teamId?: string
  readonly role?: 'coordinator' | 'worker'
}

interface IslandGeometry {
  readonly teamId: string
  readonly name: string
  readonly coordinatorAgentId?: string
  readonly memberCount: number
  readonly centerX: number
  readonly centerY: number
  readonly halfWidth: number
  readonly halfHeight: number
  readonly ringRadius: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

function pickPrimaryRole(
  teams: SharedTopologyView['teams'],
  agentId: string,
): { readonly teamId: string; readonly role: 'coordinator' | 'worker' } | undefined {
  let workerTeamId: string | undefined
  for (const team of teams) {
    if (!team.memberAgentIds.includes(agentId) && team.coordinatorAgentId !== agentId) continue
    if (team.coordinatorAgentId === agentId) return { teamId: team.teamId, role: 'coordinator' }
    if (workerTeamId === undefined) workerTeamId = team.teamId
  }
  return workerTeamId === undefined ? undefined : { teamId: workerTeamId, role: 'worker' }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function edgePadding(node: TopologyLayoutNode): number {
  if (node.kind === 'workspace') return node.radius + 4
  if (node.kind === 'personal-folder') return node.radius + 4
  return node.radius + 3
}

function folderPosition(
  owner: { readonly x: number; readonly y: number },
  island: IslandGeometry,
  index: number,
  total: number,
): { readonly x: number; readonly y: number } {
  const dx = owner.x - island.centerX
  const dy = owner.y - island.centerY
  let ux: number
  let uy: number
  if (Math.hypot(dx, dy) < 6) {
    // Coordinator at the island centre: alternate slightly so multiple
    // coordinators/overlapping islands stay visually distinct.
    const angle = total <= 1 ? Math.PI / 2 : -Math.PI / 2 + (2 * Math.PI * index) / total
    ux = Math.cos(angle)
    uy = Math.sin(angle)
  } else {
    const length = Math.hypot(dx, dy)
    ux = dx / length
    uy = dy / length
  }
  return {
    x: owner.x + ux * FOLDER_OFFSET,
    y: owner.y + uy * FOLDER_OFFSET,
  }
}

function sameTeamPairKeys(agents: readonly PlacedAgent[]): ReadonlySet<string> {
  const byTeam = new Map<string, string[]>()
  for (const agent of agents) {
    if (agent.teamId === undefined) continue
    const list = byTeam.get(agent.teamId) ?? []
    list.push(agent.agentId)
    byTeam.set(agent.teamId, list)
  }
  const keys = new Set<string>()
  for (const agentIds of byTeam.values()) {
    const sorted = [...agentIds].sort((left, right) => left.localeCompare(right))
    for (let left = 0; left < sorted.length; left += 1) {
      for (let right = left + 1; right < sorted.length; right += 1) {
        keys.add(collaborationPairKey(sorted[left]!, sorted[right]!))
      }
    }
  }
  return keys
}

function normalizePairWeights(
  collaboration: ReadonlyMap<string, CollaborationSignal> | undefined,
  eligiblePairs: ReadonlySet<string>,
): ReadonlyMap<string, number> {
  const result = new Map<string, number>()
  if (collaboration === undefined || collaboration.size === 0) return result
  let max = 0
  for (const [key, signal] of collaboration) {
    if (!eligiblePairs.has(key)) continue
    max = Math.max(max, collaborationSignalWeight(signal))
  }
  if (max <= 0) return result
  for (const [key, signal] of collaboration) {
    if (!eligiblePairs.has(key)) continue
    result.set(key, clamp(collaborationSignalWeight(signal) / max, 0, 1))
  }
  return result
}

function clampToShiftBudget(
  position: { x: number; y: number },
  baseX: number,
  baseY: number,
  maxShift: number,
): void {
  const dx = position.x - baseX
  const dy = position.y - baseY
  const distance = Math.hypot(dx, dy)
  if (distance <= maxShift || distance === 0) return
  const ratio = maxShift / distance
  position.x = baseX + dx * ratio
  position.y = baseY + dy * ratio
}

function relaxCollaboration(
  agents: readonly PlacedAgent[],
  islands: ReadonlyMap<string, IslandGeometry>,
  weights: ReadonlyMap<string, number>,
  strength: number,
): Map<string, { readonly x: number; readonly y: number }> {
  const positions = new Map<string, { x: number; y: number }>()
  for (const agent of agents) positions.set(agent.agentId, { x: agent.x, y: agent.y })
  if (weights.size === 0 || strength <= 0) return positions
  const maxShift = MAX_COLLABORATION_SHIFT * strength
  const byTeam = new Map<string, PlacedAgent[]>()
  for (const agent of agents) {
    if (agent.teamId === undefined || agent.role === undefined) continue
    const list = byTeam.get(agent.teamId) ?? []
    list.push(agent)
    byTeam.set(agent.teamId, list)
  }
  for (const [teamId, teamAgents] of byTeam) {
    const island = islands.get(teamId)
    if (island === undefined || teamAgents.length < 2) continue
    for (let iteration = 0; iteration < 18; iteration += 1) {
      for (let left = 0; left < teamAgents.length; left += 1) {
        const a = teamAgents[left]!
        const pa = positions.get(a.agentId)!
        for (let right = left + 1; right < teamAgents.length; right += 1) {
          const b = teamAgents[right]!
          const pb = positions.get(b.agentId)!
          const dx = pb.x - pa.x
          const dy = pb.y - pa.y
          const distance = Math.max(0.001, Math.hypot(dx, dy))
          const ux = dx / distance
          const uy = dy / distance
          const weight = weights.get(collaborationPairKey(a.agentId, b.agentId)) ?? 0
          // Repel overlapping nodes unconditionally.
          if (distance < MIN_AGENT_PAIR_DISTANCE) {
            const push = (MIN_AGENT_PAIR_DISTANCE - distance) * 0.22
            pa.x -= ux * push
            pa.y -= uy * push
            pb.x += ux * push
            pb.y += uy * push
          }
          if (weight > 0) {
            // Shorten relative to this pair's own structural distance. Using
            // the island radius here would push close ring neighbours apart.
            const baseDistance = Math.max(1, Math.hypot(b.baseX - a.baseX, b.baseY - a.baseY))
            const desired = baseDistance * (1 - Math.min(0.5, strength * weight) * 0.62)
            // Attraction only: collaboration must never push a pair farther
            // apart than the pure topology layout.
            const pull = Math.max(0, distance - desired) * 0.055 * weight
            pa.x += ux * pull
            pa.y += uy * pull
            pb.x -= ux * pull
            pb.y -= uy * pull
          }
        }
      }
      for (const agent of teamAgents) {
        const position = positions.get(agent.agentId)!
        // Keep nodes inside their Team island, then enforce a Euclidean (not
        // per-axis) shift budget so the documented maximum displacement holds.
        const minX = island.x + ISLAND_PADDING
        const maxX = island.x + island.width - ISLAND_PADDING
        const minY = island.y + ISLAND_PADDING
        const maxY = island.y + island.height - ISLAND_PADDING
        position.x = clamp(position.x, minX, maxX)
        position.y = clamp(position.y, minY, maxY)
        clampToShiftBudget(position, agent.baseX, agent.baseY, maxShift)
      }
    }
  }
  return positions
}

function clampNodeToIsland(
  island: IslandGeometry,
  x: number,
  y: number,
  radius: number,
): { readonly x: number; readonly y: number } {
  return {
    x: clamp(x, island.x + radius + 6, island.x + island.width - radius - 6),
    y: clamp(y, island.y + radius + 6, island.y + island.height - radius - 6),
  }
}

export function buildSharedTopologyLayout(
  topology: SharedTopologyView,
  options: TopologyLayoutOptions = {},
): TopologyLayout {
  const visibleAgentIds = options.visibleAgentIds
  const agentsById = new Map(topology.agents.map(agent => [agent.agentId, agent]))
  const collaboration = options.collaboration
  const collaborationStrength = clamp(options.collaborationStrength ?? 0.28, 0, 0.5)

  // Resolve one primary team placement per Agent. A multi-Team Agent is still
  // one graph node; it is anchored in its coordinator Team when possible.
  const primaryRoleByAgent = new Map<string, { readonly teamId: string; readonly role: 'coordinator' | 'worker' }>()
  for (const agent of topology.agents) {
    if (visibleAgentIds !== undefined && !visibleAgentIds.has(agent.agentId)) continue
    const primary = pickPrimaryRole(topology.teams, agent.agentId)
    if (primary !== undefined) primaryRoleByAgent.set(agent.agentId, primary)
  }

  const islands: IslandGeometry[] = []
  const placedAgents: PlacedAgent[] = []
  const islandByTeam = new Map<string, IslandGeometry>()

  // First compute island sizes using the number of members actually drawn in
  // each team (not just Team metadata) so empty/multi-Team overlap stays sane.
  const teamMemberIds = new Map<string, string[]>()
  for (const team of topology.teams) {
    const ids = new Set<string>()
    for (const agentId of team.memberAgentIds) {
      if (!agentsById.has(agentId)) continue
      if (visibleAgentIds !== undefined && !visibleAgentIds.has(agentId)) continue
      const primary = primaryRoleByAgent.get(agentId)
      if (primary?.teamId === team.teamId) ids.add(agentId)
    }
    if (team.coordinatorAgentId !== undefined && agentsById.has(team.coordinatorAgentId)) {
      if (visibleAgentIds === undefined || visibleAgentIds.has(team.coordinatorAgentId)) {
        const primary = primaryRoleByAgent.get(team.coordinatorAgentId)
        if (primary?.teamId === team.teamId) ids.add(team.coordinatorAgentId)
      }
    }
    teamMemberIds.set(team.teamId, [...ids].sort((left, right) => left.localeCompare(right)))
  }

  let cursorX = 0
  let cursorY = 0
  let rowHeight = 0
  for (const [teamIndex, team] of topology.teams.entries()) {
    const memberIds = teamMemberIds.get(team.teamId) ?? []
    const count = memberIds.length
    const ringRadius = count <= 2 ? 92 : count <= 4 ? 116 : count <= 7 ? 142 : 164
    const halfWidth = ringRadius + FOLDER_OFFSET + ISLAND_PADDING
    const halfHeight = ringRadius + FOLDER_OFFSET + ISLAND_PADDING
    if (teamIndex > 0 && teamIndex % GRID_COLUMNS === 0) {
      cursorX = 0
      cursorY += rowHeight + ISLAND_GAP_Y
      rowHeight = 0
    }
    const geometry: IslandGeometry = {
      teamId: team.teamId,
      name: team.name,
      ...(team.coordinatorAgentId === undefined ? {} : { coordinatorAgentId: team.coordinatorAgentId }),
      memberCount: count,
      centerX: cursorX + halfWidth,
      centerY: cursorY + halfHeight,
      halfWidth,
      halfHeight,
      ringRadius,
      x: cursorX,
      y: cursorY,
      width: halfWidth * 2,
      height: halfHeight * 2,
    }
    islands.push(geometry)
    islandByTeam.set(team.teamId, geometry)
    cursorX += geometry.width + ISLAND_GAP_X
    rowHeight = Math.max(rowHeight, geometry.height)
  }

  if (islands.length === 0) {
    cursorX = 0
    cursorY = 0
  }

  // Place team agents: Coordinator (or first member) at the centre, Workers
  // on a deterministic ring.
  for (const island of islands) {
    const memberIds = teamMemberIds.get(island.teamId) ?? []
    if (memberIds.length === 0) continue
    const coordinatorId = island.coordinatorAgentId
    const centreId = coordinatorId !== undefined && memberIds.includes(coordinatorId)
      ? coordinatorId
      : memberIds[0]!
    const centreAgent = agentsById.get(centreId)
    if (centreAgent !== undefined) {
      placedAgents.push({
        agentId: centreId,
        x: island.centerX,
        y: island.centerY,
        baseX: island.centerX,
        baseY: island.centerY,
        teamId: island.teamId,
        role: centreId === coordinatorId ? 'coordinator' : 'worker',
      })
    }
    const workers = memberIds.filter(agentId => agentId !== centreId)
    for (const [index, workerId] of workers.entries()) {
      if (!agentsById.has(workerId)) continue
      const angle = workers.length === 1
        ? -Math.PI / 2
        : -Math.PI / 2 + (2 * Math.PI * index) / workers.length
      const x = island.centerX + Math.cos(angle) * island.ringRadius
      const y = island.centerY + Math.sin(angle) * island.ringRadius
      placedAgents.push({
        agentId: workerId,
        x,
        y,
        baseX: x,
        baseY: y,
        teamId: island.teamId,
        role: 'worker',
      })
    }
  }

  const unassignedAgentIds = topology.agents
    .filter(agent => visibleAgentIds === undefined || visibleAgentIds.has(agent.agentId))
    .map(agent => agent.agentId)
    .filter(agentId => !primaryRoleByAgent.has(agentId))
    .sort((left, right) => left.localeCompare(right))
  const unassignedBaseY = islands.length === 0 ? 96 : cursorY + rowHeight + 126
  for (const [index, agentId] of unassignedAgentIds.entries()) {
    const x = 108 + index * 146
    const y = unassignedBaseY + (index % 2) * 24
    placedAgents.push({
      agentId,
      x,
      y,
      baseX: x,
      baseY: y,
    })
  }

  // Normalise only signals between Agents that are actually drawn in the
  // same Team island. Cross-Team or hidden pairs cannot influence spacing.
  const pairWeights = normalizePairWeights(collaboration, sameTeamPairKeys(placedAgents))
  const relaxed = relaxCollaboration(
    placedAgents,
    islandByTeam,
    pairWeights,
    collaborationStrength,
  )

  const nodes: TopologyLayoutNode[] = []
  const agentNodeByAgentId = new Map<string, TopologyLayoutNode>()
  for (const placed of placedAgents) {
    const agent = agentsById.get(placed.agentId)
    if (agent === undefined) continue
    const position = relaxed.get(placed.agentId) ?? { x: placed.x, y: placed.y }
    const node: TopologyLayoutNode = {
      key: topologyNodeKey('agent', placed.agentId),
      kind: 'agent',
      id: placed.agentId,
      x: position.x,
      y: position.y,
      radius: AGENT_RADIUS,
      label: agent.displayName,
      ...(placed.teamId === undefined ? {} : { teamId: placed.teamId }),
      ...(placed.role === undefined ? {} : { role: placed.role }),
    }
    nodes.push(node)
    agentNodeByAgentId.set(placed.agentId, node)
  }

  // Attach each auto personal folder to its owner. The folder sits outward
  // from the island centre so it rarely covers the Agent label.
  const folders = topology.agents
    .filter(agent => agent.personalFolder !== undefined && agentNodeByAgentId.has(agent.agentId))
    .sort((left, right) => left.agentId.localeCompare(right.agentId))
  for (const [index, agent] of folders.entries()) {
    const folder = agent.personalFolder
    if (folder === undefined) continue
    const ownerNode = agentNodeByAgentId.get(agent.agentId)!
    const teamIsland = ownerNode.teamId === undefined ? undefined : islandByTeam.get(ownerNode.teamId)
    let position: { readonly x: number; readonly y: number }
    if (teamIsland !== undefined) {
      position = folderPosition(ownerNode, teamIsland, index, folders.length)
      position = clampNodeToIsland(teamIsland, position.x, position.y, FOLDER_RADIUS)
    } else {
      position = { x: ownerNode.x + FOLDER_OFFSET, y: ownerNode.y }
    }
    nodes.push({
      key: topologyNodeKey('personal-folder', folder.resourceId),
      kind: 'personal-folder',
      id: folder.resourceId,
      x: position.x,
      y: position.y,
      radius: FOLDER_RADIUS,
      label: folder.name,
      ownerAgentId: agent.agentId,
      ...(ownerNode.teamId === undefined ? {} : { teamId: ownerNode.teamId }),
    })
  }

  // Snapshot owner positions after relaxation for workspace placement and
  // cross-team edge calculations.
  const finalAgentNodes = new Map(nodes.filter(node => node.kind === 'agent').map(node => [node.id, node]))
  const islandBottomByTeam = new Map<string, number>()
  for (const island of islands) {
    islandBottomByTeam.set(island.teamId, island.y + island.height)
  }
  const workspaceNodes: TopologyLayoutNode[] = []
  const placedWorkspaces: Array<{ x: number; y: number; radius: number }> = []
  const sortedWorkspaces = [...topology.workspaces].sort((left, right) =>
    left.resourceId.localeCompare(right.resourceId))
  for (const workspace of sortedWorkspaces) {
    const connected = workspace.bindings
      .map(binding => finalAgentNodes.get(binding.agentId))
      .filter((node): node is TopologyLayoutNode => node !== undefined)
    const centerX = connected.length === 0
      ? 108 + (workspaceNodes.length % 4) * 160
      : connected.reduce((sum, node) => sum + node.x, 0) / connected.length
    const islandBottoms = connected
      .map(node => node.teamId === undefined ? undefined : islandBottomByTeam.get(node.teamId))
      .filter((value): value is number => value !== undefined)
    let y = connected.length === 0
      ? unassignedBaseY + 126
      : Math.max(...islandBottoms, unassignedBaseY) + 86 + (workspaceNodes.length % 2) * 78
    // Simple deterministic separation between manual Workspaces.
    let guard = 0
    while (guard < 12 && placedWorkspaces.some(point =>
      Math.hypot(point.x - centerX, point.y - y) < point.radius + WORKSPACE_RADIUS + 14)) {
      y += 76
      guard += 1
    }
    const node: TopologyLayoutNode = {
      key: topologyNodeKey('workspace', workspace.resourceId),
      kind: 'workspace',
      id: workspace.resourceId,
      x: centerX,
      y,
      radius: WORKSPACE_RADIUS,
      label: workspace.name,
    }
    workspaceNodes.push(node)
    nodes.push(node)
    placedWorkspaces.push({ x: centerX, y, radius: WORKSPACE_RADIUS })
  }

  let maxX = 0
  let maxY = 0
  for (const island of islands) {
    maxX = Math.max(maxX, island.x + island.width)
    maxY = Math.max(maxY, island.y + island.height)
  }
  for (const node of nodes) {
    maxX = Math.max(maxX, node.x + node.radius + 52)
    maxY = Math.max(maxY, node.y + node.radius + 52)
  }
  const width = Math.max(520, Math.ceil(maxX + 36))
  const height = Math.max(360, Math.ceil(maxY + 36))

  return {
    nodes,
    islands: islands.map(island => ({
      teamId: island.teamId,
      name: island.name,
      x: island.x,
      y: island.y,
      width: island.width,
      height: island.height,
      centerX: island.centerX,
      centerY: island.centerY,
      ...(island.coordinatorAgentId === undefined ? {} : { coordinatorAgentId: island.coordinatorAgentId }),
      memberCount: island.memberCount,
    })),
    width,
    height,
  }
}

/** Exposed for edge renderers to keep endpoint spacing consistent with nodes. */
export function topologyNodeEdgePadding(node: TopologyLayoutNode): number {
  return edgePadding(node)
}

export { AGENT_RADIUS, FOLDER_RADIUS, WORKSPACE_RADIUS }

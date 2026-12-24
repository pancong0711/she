<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  SharedTopologyAgentNodeView,
  SharedTopologyApplyItemResult,
  SharedTopologyApplyOperation,
  SharedTopologyApplyRequest,
  SharedTopologyEdgeView,
  SharedTopologyView,
  SharedTopologyWorkspaceNodeView,
  SharedWorkspaceMountMode,
} from '@she/protocol'
import {
  applySharedTopology,
  loadSharedTopology,
} from '../api/shared-workspaces.js'
import { invalidateQueries } from '../api/http.js'
import {
  buildSharedTopologyLayout,
  collaborationPairKey,
  topologyNodeEdgePadding,
  topologyNodeKey,
  type CollaborationSignal,
  type TopologyLayout,
  type TopologyLayoutIsland,
  type TopologyLayoutNode,
} from '../shared-topology-layout.js'

const TEAM_PALETTE = ['#22d3ee', '#a78bfa', '#34d399', '#fbbf24', '#fb7185', '#60a5fa', '#f472b6', '#4ade80']
const WORKER_PALETTE = ['#0e7490', '#5b21b6', '#047857', '#92400e', '#9f1239', '#1d4ed8', '#86198f', '#166534']
const WORKSPACE_PALETTE = ['#38bdf8', '#c084fc', '#34d399', '#fbbf24', '#fb7185', '#818cf8']

interface DraftChange {
  readonly id: string
  readonly label: string
  readonly operation: SharedTopologyApplyOperation
  readonly status: 'pending' | 'failed'
  readonly reason?: string
}

type PendingAction =
  | {
      readonly kind: 'workspace-bind'
      readonly agentId: string
      readonly workspaceId: string
      readonly workspaceName: string
      readonly rwBlocked: boolean
      readonly rwBlockedReason?: string
    }
  | {
      readonly kind: 'folder-share'
      readonly agentId: string
      readonly ownerAgentId: string
      readonly resourceId: string
      readonly resourceName: string
    }
  | {
      readonly kind: 'cross-team'
      readonly firstAgentId: string
      readonly secondAgentId: string
      readonly firstTeamId?: string
      readonly secondTeamId?: string
    }

interface DerivedHint {
  readonly teamId?: string
  readonly teamName?: string
  readonly message: string
}

interface VisualEdge {
  readonly id: string
  readonly kind: SharedTopologyEdgeView['kind']
  readonly sourceKey: string
  readonly targetKey: string
  readonly sourceLabel: string
  readonly targetLabel: string
  readonly mode: SharedWorkspaceMountMode
  readonly status: 'applied' | 'drift' | 'draft-add' | 'draft-remove'
  readonly statusReason?: string
  readonly label: string
  readonly color: string
  readonly width: number
  readonly dash: string
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
  readonly labelX: number
  readonly labelY: number
  readonly arrowPoints: string
}

interface ApplySummaryItem {
  readonly label: string
  readonly status: 'applied' | 'failed'
  readonly reason?: string
}

const topology = ref<SharedTopologyView | null>(null)
const loading = ref(false)
const applying = ref(false)
const error = ref('')
const notice = ref('')
const selectedNodeKey = ref('')
const selectedTeamId = ref('')
const selectedEdgeId = ref('')
const pendingAction = ref<PendingAction | null>(null)
const pendingMode = ref<SharedWorkspaceMountMode>('ro')
const derivedHint = ref<DerivedHint | null>(null)
const draft = ref<readonly DraftChange[]>([])
const rebindRunning = ref(true)
const applySummary = ref<readonly ApplySummaryItem[]>([])
const showAgentPicker = ref(false)
const agentPickerQuery = ref('')
const searchQuery = ref('')
const hiddenAgentIds = ref<ReadonlySet<string>>(new Set())
const addedAgentIds = ref<ReadonlySet<string>>(new Set())
const collaborationLayoutEnabled = ref(true)
const viewBox = ref({ x: 0, y: 0, width: 960, height: 620 })

const svgRef = ref<SVGSVGElement | null>(null)
let activeLoad: AbortController | null = null
let panState: {
  readonly startX: number
  readonly startY: number
  readonly originX: number
  readonly originY: number
  readonly scaleX: number
  readonly scaleY: number
  moved: boolean
} | null = null
let suppressCanvasClick = false

const agentById = computed<ReadonlyMap<string, SharedTopologyAgentNodeView>>(() => new Map(
  (topology.value?.agents ?? []).map(agent => [agent.agentId, agent]),
))
const workspaceById = computed<ReadonlyMap<string, SharedTopologyWorkspaceNodeView>>(() => new Map(
  (topology.value?.workspaces ?? []).map(workspace => [workspace.resourceId, workspace]),
))
const teamById = computed(() => new Map(
  (topology.value?.teams ?? []).map(team => [team.teamId, team]),
))
const folderOwnerByResourceId = computed<ReadonlyMap<string, string>>(() => {
  const result = new Map<string, string>()
  for (const agent of topology.value?.agents ?? []) {
    if (agent.personalFolder !== undefined) result.set(agent.personalFolder.resourceId, agent.agentId)
  }
  return result
})
const relevantAgentIds = computed<ReadonlySet<string>>(() => {
  const result = new Set<string>()
  const current = topology.value
  if (current === null) return result
  for (const agent of current.agents) {
    if (agent.rolesByTeam.length > 0) result.add(agent.agentId)
  }
  for (const workspace of current.workspaces) {
    for (const binding of workspace.bindings) result.add(binding.agentId)
  }
  for (const edge of current.edges) {
    if (edge.source.kind === 'agent') result.add(edge.source.id)
    if (edge.target.kind === 'agent') result.add(edge.target.id)
    if (edge.target.kind === 'personal-folder') {
      const owner = folderOwnerByResourceId.value.get(edge.target.id)
      if (owner !== undefined) result.add(owner)
    }
  }
  return result
})
const collaborationSignals = computed<ReadonlyMap<string, CollaborationSignal>>(() => {
  const result = new Map<string, CollaborationSignal>()
  for (const item of topology.value?.collaboration ?? []) {
    result.set(collaborationPairKey(item.sourceAgentId, item.targetAgentId), {
      taskInteractions: item.taskInteractions,
      outputFiles: item.outputFiles,
      outputBytes: item.outputBytes,
      outputByteSquareSum: item.outputByteSquareSum,
    })
  }
  return result
})
const visibleAgentIds = computed<ReadonlySet<string>>(() => {
  const result = new Set(relevantAgentIds.value)
  for (const agentId of addedAgentIds.value) {
    if (agentById.value.has(agentId)) result.add(agentId)
  }
  for (const agentId of hiddenAgentIds.value) result.delete(agentId)
  return result
})
const layout = computed<TopologyLayout>(() => {
  if (topology.value === null) {
    return { nodes: [], islands: [], width: 960, height: 620 }
  }
  return buildSharedTopologyLayout(topology.value, {
    visibleAgentIds: visibleAgentIds.value,
    collaborationStrength: 0.28,
    ...(collaborationLayoutEnabled.value ? { collaboration: collaborationSignals.value } : {}),
  })
})
const nodeByKey = computed<ReadonlyMap<string, TopologyLayoutNode>>(() => new Map(
  layout.value.nodes.map(node => [node.key, node]),
))
const selectedNode = computed<TopologyLayoutNode | undefined>(() =>
  nodeByKey.value.get(selectedNodeKey.value))
const selectedAgent = computed<SharedTopologyAgentNodeView | undefined>(() => {
  const node = selectedNode.value
  return node?.kind === 'agent' ? agentById.value.get(node.id) : undefined
})
const selectedWorkspace = computed<SharedTopologyWorkspaceNodeView | undefined>(() => {
  const node = selectedNode.value
  return node?.kind === 'workspace' ? workspaceById.value.get(node.id) : undefined
})
const selectedPersonalFolder = computed(() => {
  const node = selectedNode.value
  if (node?.kind !== 'personal-folder') return undefined
  const ownerAgentId = folderOwnerByResourceId.value.get(node.id)
  const owner = ownerAgentId === undefined ? undefined : agentById.value.get(ownerAgentId)
  return {
    resourceId: node.id,
    name: node.label,
    ownerAgentId,
    ownerName: owner?.displayName ?? ownerAgentId ?? 'unknown',
    mountPath: owner?.personalFolder?.mountPath ?? node.id,
    mounted: owner?.personalFolder?.mounted === true,
    readOnly: owner?.personalFolder?.readOnly === true,
  }
})
const selectedTeam = computed(() => selectedTeamId.value === ''
  ? undefined
  : teamById.value.get(selectedTeamId.value))
const searchMatchKeys = computed<ReadonlySet<string>>(() => {
  const query = searchQuery.value.trim().toLowerCase()
  if (query === '') return new Set<string>()
  return new Set(layout.value.nodes
    .filter(node => node.label.toLowerCase().includes(query) || node.id.toLowerCase().includes(query))
    .map(node => node.key))
})
const searchMatches = computed(() => layout.value.nodes
  .filter(node => searchMatchKeys.value.has(node.key)))
const pickerAgents = computed(() => {
  const query = agentPickerQuery.value.trim().toLowerCase()
  return [...(topology.value?.agents ?? [])]
    .sort((left, right) => left.displayName.localeCompare(right.displayName) || left.agentId.localeCompare(right.agentId))
    .filter(agent => query === ''
      || agent.displayName.toLowerCase().includes(query)
      || agent.agentId.toLowerCase().includes(query))
})
const draftTeamIds = computed<ReadonlySet<string>>(() => new Set(draft.value.flatMap(item =>
  item.operation.kind === 'team-sync' ? [item.operation.teamGroupId] : [])))
const draftCount = computed(() => draft.value.length)

function hashIndex(value: string, mod: number): number {
  let hash = 2_166_136_261
  for (const char of value) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 16_777_619)
  }
  return Math.abs(hash) % mod
}

function teamColor(teamId: string | undefined): string {
  if (teamId === undefined) return '#64748b'
  return TEAM_PALETTE[hashIndex(teamId, TEAM_PALETTE.length)] ?? '#64748b'
}

function teamBackground(teamId: string): string {
  return `${teamColor(teamId)}18`
}

function workerColor(agentId: string): string {
  return WORKER_PALETTE[hashIndex(agentId, WORKER_PALETTE.length)] ?? '#0e7490'
}

function workspaceColor(resourceId: string): string {
  return WORKSPACE_PALETTE[hashIndex(resourceId, WORKSPACE_PALETTE.length)] ?? '#38bdf8'
}

function agentName(agentId: string): string {
  return agentById.value.get(agentId)?.displayName ?? agentId
}

function nodeTitle(node: TopologyLayoutNode): string {
  if (node.kind === 'agent') {
    const agent = agentById.value.get(node.id)
    const role = agent?.rolesByTeam
      .map(item => `${teamById.value.get(item.teamId)?.name ?? item.teamId}:${item.role}`)
      .join(', ')
    return `${agent?.displayName ?? node.id} (${node.id})${role === undefined || role === '' ? '' : ` · ${role}`}`
  }
  if (node.kind === 'personal-folder') {
    const owner = folderOwnerByResourceId.value.get(node.id)
    return `${node.label} (${node.id}) · 系统自动${owner === undefined ? '' : ` · owner ${agentName(owner)}`}`
  }
  const workspace = workspaceById.value.get(node.id)
  return `${workspace?.name ?? node.label} (${node.id}) · 手动 Workspace`
}

function truncateLabel(value: string, max = 15): string {
  const text = value.trim()
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`
}

function folderIconPath(x: number, y: number): string {
  return `M ${x - 10} ${y - 7} h 7 l 2 2 h 11 v 11 h -20 z`
}

function hexPoints(node: TopologyLayoutNode): string {
  const points: string[] = []
  for (let index = 0; index < 6; index += 1) {
    const angle = Math.PI / 6 + (Math.PI * 2 * index) / 6
    points.push(`${String(node.x + Math.cos(angle) * node.radius)},${String(node.y + Math.sin(angle) * node.radius)}`)
  }
  return points.join(' ')
}

function arrowPoints(x1: number, y1: number, x2: number, y2: number, size = 7): string {
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const leftX = x2 - Math.cos(angle - Math.PI / 6) * size
  const leftY = y2 - Math.sin(angle - Math.PI / 6) * size
  const rightX = x2 - Math.cos(angle + Math.PI / 6) * size
  const rightY = y2 - Math.sin(angle + Math.PI / 6) * size
  return `${String(x2)},${String(y2)} ${String(leftX)},${String(leftY)} ${String(rightX)},${String(rightY)}`
}

function geometryFor(source: TopologyLayoutNode, target: TopologyLayoutNode): {
  readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number
  readonly labelX: number; readonly labelY: number; readonly arrowPoints: string
} | undefined {
  const dx = target.x - source.x
  const dy = target.y - source.y
  const distance = Math.hypot(dx, dy)
  if (distance < 2) return undefined
  const ux = dx / distance
  const uy = dy / distance
  const sourcePad = topologyNodeEdgePadding(source)
  const targetPad = topologyNodeEdgePadding(target) + 3
  const x1 = source.x + ux * sourcePad
  const y1 = source.y + uy * sourcePad
  const x2 = target.x - ux * targetPad
  const y2 = target.y - uy * targetPad
  const midX = (x1 + x2) / 2
  const midY = (y1 + y2) / 2
  return {
    x1,
    y1,
    x2,
    y2,
    labelX: midX - uy * 10,
    labelY: midY + ux * 10 - 2,
    arrowPoints: arrowPoints(x1, y1, x2, y2),
  }
}

function baseEdgeLabel(edge: SharedTopologyEdgeView, ownerAgentId?: string, recipientAgentId?: string): string {
  if (edge.kind === 'personal-folder-owner') return `owner ${edge.mode}`
  if (edge.kind === 'team-star') return edge.mode
  if (edge.kind === 'cross-team-coordinator') {
    const owner = ownerAgentId === undefined ? '?' : agentName(ownerAgentId)
    const target = recipientAgentId === undefined ? '?' : agentName(recipientAgentId)
    return `跨Team·${edge.mode} · ${truncateLabel(owner, 9)}→${truncateLabel(target, 9)}`
  }
  return edge.mode
}

function baseEdgeColor(edge: SharedTopologyEdgeView, target: TopologyLayoutNode): string {
  if (edge.kind === 'personal-folder-owner') return '#64748b'
  if (edge.kind === 'team-star') return teamColor(edge.teamId)
  if (edge.kind === 'cross-team-coordinator') return '#f472b6'
  if (target.kind === 'workspace') return workspaceColor(target.id)
  return workspaceColor(edge.target.id)
}

function findContractingDraft(edge: SharedTopologyEdgeView): DraftChange | undefined {
  for (const item of draft.value) {
    const operation = item.operation
    if (operation.kind === 'workspace-unbind'
      && edge.kind === 'workspace-mount'
      && edge.source.kind === 'agent'
      && edge.source.id === operation.agentId
      && edge.target.id === operation.resourceId) {
      return item
    }
    if (operation.kind === 'cross-team-revoke'
      && edge.kind === 'cross-team-coordinator'
      && edge.source.kind === 'agent'
      && edge.target.kind === 'personal-folder') {
      const owner = folderOwnerByResourceId.value.get(edge.target.id)
      if (owner === operation.sourceAgentId && edge.source.id === operation.targetAgentId) return item
    }
  }
  return undefined
}

const visualEdges = computed<readonly VisualEdge[]>(() => {
  const current = topology.value
  if (current === null) return []
  const result: VisualEdge[] = []
  for (const edge of current.edges) {
    let sourceKey = topologyNodeKey(edge.source.kind, edge.source.id)
    let targetKey = topologyNodeKey(edge.target.kind, edge.target.id)
    let ownerAgentId: string | undefined
    let recipientAgentId: string | undefined
    if (edge.kind === 'cross-team-coordinator') {
      ownerAgentId = edge.target.kind === 'personal-folder'
        ? folderOwnerByResourceId.value.get(edge.target.id)
        : undefined
      recipientAgentId = edge.source.kind === 'agent' ? edge.source.id : undefined
      if (ownerAgentId === undefined || recipientAgentId === undefined) continue
      // Cross-Team permission is between two Coordinator Agents; draw the
      // long-dashed arrow in the real read direction (owner -> recipient).
      sourceKey = topologyNodeKey('agent', ownerAgentId)
      targetKey = topologyNodeKey('agent', recipientAgentId)
    }
    const source = nodeByKey.value.get(sourceKey)
    const target = nodeByKey.value.get(targetKey)
    if (source === undefined || target === undefined) continue
    const geometry = geometryFor(source, target)
    if (geometry === undefined) continue
    const removal = findContractingDraft(edge)
    const drift = edge.status === 'drift'
    let status: VisualEdge['status'] = drift ? 'drift' : 'applied'
    let color = baseEdgeColor(edge, target)
    let width = edge.kind === 'workspace-mount' && edge.mode === 'rw' ? 3 : 2
    let dash = edge.kind === 'workspace-mount' && edge.mode === 'ro'
      ? '2 5'
      : edge.kind === 'cross-team-coordinator'
        ? '10 6'
        : ''
    let label = baseEdgeLabel(edge, ownerAgentId, recipientAgentId)
    if (drift) {
      status = 'drift'
      color = '#fb923c'
      dash = '4 4'
      label = `${label} · drift`
    }
    if (removal !== undefined) {
      status = 'draft-remove'
      color = '#f87171'
      dash = '4 4'
      width = Math.max(2, width)
      label = `${label} · 待解除`
    }
    result.push({
      id: edge.edgeId,
      kind: edge.kind,
      sourceKey,
      targetKey,
      sourceLabel: source.label,
      targetLabel: target.label,
      mode: edge.mode,
      status,
      ...(edge.statusReason === undefined ? {} : { statusReason: edge.statusReason }),
      label,
      color,
      width,
      dash,
      x1: geometry.x1,
      y1: geometry.y1,
      x2: geometry.x2,
      y2: geometry.y2,
      labelX: geometry.labelX,
      labelY: geometry.labelY,
      arrowPoints: geometry.arrowPoints,
    })
  }

  // Draft additions are drawn on top of the server projection until applied.
  for (const item of draft.value) {
    const operation = item.operation
    if (operation.kind === 'workspace-bind') {
      const source = nodeByKey.value.get(topologyNodeKey('agent', operation.agentId))
      const targetNodeKey = workspaceById.value.has(operation.resourceId)
        ? topologyNodeKey('workspace', operation.resourceId)
        : topologyNodeKey('personal-folder', operation.resourceId)
      const target = nodeByKey.value.get(targetNodeKey)
      if (source === undefined || target === undefined) continue
      const geometry = geometryFor(source, target)
      if (geometry === undefined) continue
      result.push({
        id: item.id,
        kind: 'workspace-mount',
        sourceKey: source.key,
        targetKey: target.key,
        sourceLabel: source.label,
        targetLabel: target.label,
        mode: operation.mode,
        status: 'draft-add',
        label: `${operation.mode} · 待保存`,
        color: '#38bdf8',
        width: 2.5,
        dash: '5 4',
        ...geometry,
      })
    } else if (operation.kind === 'cross-team-share') {
      const source = nodeByKey.value.get(topologyNodeKey('agent', operation.sourceAgentId))
      const target = nodeByKey.value.get(topologyNodeKey('agent', operation.targetAgentId))
      if (source === undefined || target === undefined) continue
      const geometry = geometryFor(source, target)
      if (geometry === undefined) continue
      result.push({
        id: item.id,
        kind: 'cross-team-coordinator',
        sourceKey: source.key,
        targetKey: target.key,
        sourceLabel: source.label,
        targetLabel: target.label,
        mode: 'ro',
        status: 'draft-add',
        label: `跨Team·ro · 待保存`,
        color: '#38bdf8',
        width: 2.5,
        dash: '10 6',
        ...geometry,
      })
    }
  }
  return result
})
const selectedEdge = computed(() => visualEdges.value.find(edge => edge.id === selectedEdgeId.value))
const viewBoxString = computed(() =>
  `${String(viewBox.value.x)} ${String(viewBox.value.y)} ${String(viewBox.value.width)} ${String(viewBox.value.height)}`)

function fitView(): void {
  viewBox.value = {
    x: 0,
    y: 0,
    width: Math.max(320, layout.value.width),
    height: Math.max(260, layout.value.height),
  }
}

function zoomBy(factor: number): void {
  const current = viewBox.value
  const maxWidth = Math.max(2_400, layout.value.width * 2.4)
  const nextWidth = Math.max(280, Math.min(maxWidth, current.width * factor))
  const scale = nextWidth / current.width
  const centerX = current.x + current.width / 2
  const centerY = current.y + current.height / 2
  const nextHeight = current.height * scale
  viewBox.value = {
    x: centerX - nextWidth / 2,
    y: centerY - nextHeight / 2,
    width: nextWidth,
    height: nextHeight,
  }
}

function onWheel(event: WheelEvent): void {
  zoomBy(event.deltaY > 0 ? 1.12 : 0.89)
}

function focusNode(node: TopologyLayoutNode): void {
  const current = viewBox.value
  const ratio = current.height / Math.max(1, current.width)
  const nextWidth = Math.min(current.width, 560)
  const nextHeight = nextWidth * ratio
  viewBox.value = {
    x: node.x - nextWidth / 2,
    y: node.y - nextHeight / 2,
    width: nextWidth,
    height: nextHeight,
  }
}

function focusFirstSearchMatch(): void {
  const first = searchMatches.value[0]
  if (first !== undefined) focusNode(first)
}

function startPan(event: PointerEvent): void {
  if (event.button !== 0 || svgRef.value === null) return
  const rect = svgRef.value.getBoundingClientRect()
  const current = viewBox.value
  panState = {
    startX: event.clientX,
    startY: event.clientY,
    originX: current.x,
    originY: current.y,
    scaleX: current.width / Math.max(1, rect.width),
    scaleY: current.height / Math.max(1, rect.height),
    moved: false,
  }
  suppressCanvasClick = false
  window.addEventListener('pointermove', onPanMove)
  window.addEventListener('pointerup', onPanEnd)
}

function onPanMove(event: PointerEvent): void {
  if (panState === null) return
  const dx = event.clientX - panState.startX
  const dy = event.clientY - panState.startY
  if (Math.hypot(dx, dy) > 3) {
    panState.moved = true
    suppressCanvasClick = true
  }
  const current = viewBox.value
  viewBox.value = {
    ...current,
    x: panState.originX - dx * panState.scaleX,
    y: panState.originY - dy * panState.scaleY,
  }
}

function onPanEnd(): void {
  panState = null
  window.removeEventListener('pointermove', onPanMove)
  window.removeEventListener('pointerup', onPanEnd)
}

function onCanvasClick(): void {
  if (suppressCanvasClick) {
    suppressCanvasClick = false
    return
  }
  selectedNodeKey.value = ''
  selectedTeamId.value = ''
  selectedEdgeId.value = ''
  pendingAction.value = null
  derivedHint.value = null
}

function selectTeam(teamId: string): void {
  selectedTeamId.value = teamId
  selectedNodeKey.value = ''
  selectedEdgeId.value = ''
  pendingAction.value = null
  derivedHint.value = null
}

function selectEdge(edge: VisualEdge): void {
  selectedEdgeId.value = edge.id
  selectedNodeKey.value = ''
  selectedTeamId.value = ''
  pendingAction.value = null
  derivedHint.value = null
}

function onNodeClick(node: TopologyLayoutNode): void {
  selectedEdgeId.value = ''
  selectedTeamId.value = ''
  derivedHint.value = null
  if (pendingAction.value !== null) {
    pendingAction.value = null
    selectedNodeKey.value = node.key
    return
  }
  if (selectedNodeKey.value === '') {
    selectedNodeKey.value = node.key
    return
  }
  if (selectedNodeKey.value === node.key) {
    selectedNodeKey.value = ''
    return
  }
  const first = nodeByKey.value.get(selectedNodeKey.value)
  if (first === undefined) {
    selectedNodeKey.value = node.key
    return
  }
  processPair(first, node)
}

function shiftDraftId(operation: SharedTopologyApplyOperation): string {
  switch (operation.kind) {
    case 'team-sync':
      return `team-sync:${operation.teamGroupId}`
    case 'workspace-bind':
      return `workspace-bind:${operation.resourceId}:${operation.agentId}:${operation.mode}`
    case 'workspace-unbind':
      return `workspace-unbind:${operation.resourceId}:${operation.agentId}`
    case 'cross-team-share':
      return `cross-team-share:${operation.sourceAgentId}:${operation.targetAgentId}`
    case 'cross-team-revoke':
      return `cross-team-revoke:${operation.sourceAgentId}:${operation.targetAgentId}`
  }
}

function toggleDraft(change: Omit<DraftChange, 'status'>): void {
  const existing = draft.value.find(item => item.id === change.id)
  if (existing !== undefined) {
    draft.value = draft.value.filter(item => item.id !== change.id)
    notice.value = `已取消草稿变更：${change.label}`
    return
  }
  draft.value = [...draft.value, { ...change, status: 'pending' }]
  notice.value = `已加入草稿：${change.label}`
  error.value = ''
}

function enqueueDraft(change: Omit<DraftChange, 'status'>): void {
  const operation = change.operation
  const filtered = draft.value.filter(item => {
    if (item.id === change.id) return false
    const existing = item.operation
    if (operation.kind === 'workspace-bind' && existing.kind === 'workspace-bind'
      && operation.resourceId === existing.resourceId && operation.agentId === existing.agentId) return false
    if (operation.kind === 'workspace-unbind' && existing.kind === 'workspace-unbind'
      && operation.resourceId === existing.resourceId && operation.agentId === existing.agentId) return false
    if (operation.kind === 'cross-team-share' && existing.kind === 'cross-team-share'
      && operation.sourceAgentId === existing.sourceAgentId && operation.targetAgentId === existing.targetAgentId) return false
    if (operation.kind === 'cross-team-revoke' && existing.kind === 'cross-team-revoke'
      && operation.sourceAgentId === existing.sourceAgentId && operation.targetAgentId === existing.targetAgentId) return false
    return true
  })
  draft.value = [...filtered, { ...change, status: 'pending' }]
  notice.value = `已加入草稿：${change.label}`
  error.value = ''
  pendingAction.value = null
  selectedNodeKey.value = ''
  selectedTeamId.value = ''
  derivedHint.value = null
}

function teamIdsForAgent(agentId: string): readonly string[] {
  return (topology.value?.teams ?? [])
    .filter(team => team.memberAgentIds.includes(agentId) || team.coordinatorAgentId === agentId)
    .map(team => team.teamId)
}

function coordinatorTeamsForAgent(agentId: string): readonly string[] {
  return (topology.value?.teams ?? [])
    .filter(team => team.coordinatorAgentId === agentId)
    .map(team => team.teamId)
}

function sharedTeamIds(firstAgentId: string, secondAgentId: string): readonly string[] {
  const secondTeams = new Set(teamIdsForAgent(secondAgentId))
  return teamIdsForAgent(firstAgentId).filter(teamId => secondTeams.has(teamId))
}

function showDerivedTeamHint(teamId: string): void {
  const team = teamById.value.get(teamId)
  derivedHint.value = {
    teamId,
    ...(team === undefined ? {} : { teamName: team.name }),
    message: `该连线由 Team ${team?.name ?? teamId} 的成员关系自动生成（Coordinator ↔ Worker 星型共享），不能单独删除。请同步 Team 或先在 Team 管理中调整成员/Coordinator。`,
  }
  selectedNodeKey.value = ''
  pendingAction.value = null
}

function processPair(first: TopologyLayoutNode, second: TopologyLayoutNode): void {
  if (first.kind === 'agent' && second.kind === 'agent') {
    handleAgentAgent(first, second)
    return
  }
  if (first.kind === 'workspace' && second.kind === 'agent') {
    handleAgentWorkspace(second, first)
    return
  }
  if (first.kind === 'agent' && second.kind === 'workspace') {
    handleAgentWorkspace(first, second)
    return
  }
  if (first.kind === 'personal-folder' && second.kind === 'agent') {
    handleAgentFolder(second, first)
    return
  }
  if (first.kind === 'agent' && second.kind === 'personal-folder') {
    handleAgentFolder(first, second)
    return
  }
  if (first.kind === 'personal-folder' && second.kind === 'personal-folder') {
    error.value = '个人共享文件夹之间不能直接连线；请通过 Workspace 或 Agent 关系共享。'
  } else if (first.kind === 'workspace' && second.kind === 'workspace') {
    error.value = 'Workspace 之间不能直接连线；请把两个 Workspace 绑定到同一 Agent。'
  } else {
    error.value = `不支持连接 ${first.label} 与 ${second.label}。`
  }
  selectedNodeKey.value = ''
}

function handleAgentAgent(first: TopologyLayoutNode, second: TopologyLayoutNode): void {
  const firstId = first.id
  const secondId = second.id
  const commonTeams = sharedTeamIds(firstId, secondId)
  for (const teamId of commonTeams) {
    const team = teamById.value.get(teamId)
    if (team?.coordinatorAgentId === firstId || team?.coordinatorAgentId === secondId) {
      showDerivedTeamHint(teamId)
      return
    }
  }
  if (commonTeams.length > 0) {
    error.value = '同一 Team 的 Worker 之间不允许互挂；共享内容请经 Coordinator 中转。'
    selectedNodeKey.value = ''
    return
  }

  const existingShares = existingCrossTeamSharesBetween(firstId, secondId)
  if (existingShares.length === 1) {
    const share = existingShares[0]!
    toggleDraft({
      id: shiftDraftId({
        kind: 'cross-team-revoke',
        sourceAgentId: share.sourceAgentId,
        targetAgentId: share.targetAgentId,
      }),
      label: `撤销 ${agentName(share.sourceAgentId)} → ${agentName(share.targetAgentId)} 跨 Team 只读共享`,
      operation: {
        kind: 'cross-team-revoke',
        sourceAgentId: share.sourceAgentId,
        targetAgentId: share.targetAgentId,
      },
    })
    selectedNodeKey.value = ''
    return
  }
  if (existingShares.length > 1) {
    error.value = '两个 Coordinator 之间已存在双向共享；请点击对应边或从草稿列表逐项撤销。'
    selectedNodeKey.value = ''
    return
  }

  const firstCoordinatorTeams = coordinatorTeamsForAgent(firstId)
  const secondCoordinatorTeams = coordinatorTeamsForAgent(secondId)
  const pairs: Array<{ readonly firstTeamId: string; readonly secondTeamId: string }> = []
  for (const firstTeamId of firstCoordinatorTeams) {
    for (const secondTeamId of secondCoordinatorTeams) {
      if (firstTeamId !== secondTeamId) pairs.push({ firstTeamId, secondTeamId })
    }
  }
  if (pairs.length === 0) {
    error.value = '跨 Team 仅允许两个不同 Team 的当前 Coordinator 之间建立只读共享；Worker 或普通 Agent 不能跨 Team 直连。'
    selectedNodeKey.value = ''
    return
  }
  if (pairs.length > 1) {
    error.value = '双方同时担任多个 Team 的 Coordinator，无法自动判定共享方向；请先通过 Team 管理明确 Coordinator。'
    selectedNodeKey.value = ''
    return
  }
  const pair = pairs[0]!
  pendingAction.value = {
    kind: 'cross-team',
    firstAgentId: firstId,
    secondAgentId: secondId,
    firstTeamId: pair.firstTeamId,
    secondTeamId: pair.secondTeamId,
  }
  pendingMode.value = 'ro'
}

function existingCrossTeamSharesBetween(firstAgentId: string, secondAgentId: string): readonly {
  readonly sourceAgentId: string
  readonly targetAgentId: string
}[] {
  const result: Array<{ readonly sourceAgentId: string; readonly targetAgentId: string }> = []
  for (const edge of topology.value?.edges ?? []) {
    if (edge.kind !== 'cross-team-coordinator') continue
    if (edge.source.kind !== 'agent' || edge.target.kind !== 'personal-folder') continue
    const owner = folderOwnerByResourceId.value.get(edge.target.id)
    if (owner === undefined) continue
    const recipient = edge.source.id
    if ((owner === firstAgentId && recipient === secondAgentId)
      || (owner === secondAgentId && recipient === firstAgentId)) {
      if (!result.some(item => item.sourceAgentId === owner && item.targetAgentId === recipient)) {
        result.push({ sourceAgentId: owner, targetAgentId: recipient })
      }
    }
  }
  return result
}

function handleAgentWorkspace(agentNode: TopologyLayoutNode, workspaceNode: TopologyLayoutNode): void {
  const agent = agentById.value.get(agentNode.id)
  const workspace = workspaceById.value.get(workspaceNode.id)
  if (agent === undefined || workspace === undefined) return
  if (!agent.enabled) {
    error.value = `Agent ${agent.displayName} 已停用，不能挂载共享区。`
    selectedNodeKey.value = ''
    return
  }
  if (agent.sandboxName === undefined || agent.sandboxName.trim() === '') {
    error.value = `Agent ${agent.displayName} 没有 sandbox，无法挂载共享区；请先创建或恢复 sandbox。`
    selectedNodeKey.value = ''
    return
  }
  const binding = workspace.bindings.find(item => item.agentId === agent.agentId)
  if (binding !== undefined) {
    toggleDraft({
      id: shiftDraftId({
        kind: 'workspace-unbind',
        resourceId: workspace.resourceId,
        agentId: agent.agentId,
      }),
      label: `解除 ${agent.displayName} 对 ${workspace.name} 的 ${binding.mode} 挂载`,
      operation: {
        kind: 'workspace-unbind',
        resourceId: workspace.resourceId,
        agentId: agent.agentId,
      },
    })
    selectedNodeKey.value = ''
    return
  }
  const pendingBind = draft.value.find(item =>
    item.operation.kind === 'workspace-bind'
    && item.operation.resourceId === workspace.resourceId
    && item.operation.agentId === agent.agentId)
  if (pendingBind !== undefined) {
    toggleDraft({
      id: pendingBind.id,
      label: pendingBind.label,
      operation: pendingBind.operation,
    })
    selectedNodeKey.value = ''
    return
  }
  const otherWriter = workspace.bindings.find(item => item.agentId !== agent.agentId && item.mode === 'rw')
  const ownerMismatch = workspace.ownerAgentId !== undefined && workspace.ownerAgentId !== agent.agentId
  const rwBlocked = otherWriter !== undefined || ownerMismatch
  const rwBlockedReason = ownerMismatch
    ? `Workspace 归 ${agentName(workspace.ownerAgentId!)} 所有，其他 Agent 只能 ro 挂载。`
    : otherWriter === undefined
      ? undefined
      : `${agentName(otherWriter.agentId)} 已持有该 Workspace 的唯一 rw 挂载；其他 Agent 只能 ro。`
  pendingAction.value = {
    kind: 'workspace-bind',
    agentId: agent.agentId,
    workspaceId: workspace.resourceId,
    workspaceName: workspace.name,
    rwBlocked,
    ...(rwBlockedReason === undefined ? {} : { rwBlockedReason }),
  }
  pendingMode.value = 'ro'
  selectedNodeKey.value = workspaceNode.key
}

function handleAgentFolder(agentNode: TopologyLayoutNode, folderNode: TopologyLayoutNode): void {
  const agent = agentById.value.get(agentNode.id)
  const ownerAgentId = folderOwnerByResourceId.value.get(folderNode.id)
  if (agent === undefined || ownerAgentId === undefined) return
  const owner = agentById.value.get(ownerAgentId)
  if (agent.agentId === ownerAgentId) {
    derivedHint.value = {
      message: `${owner?.displayName ?? ownerAgentId} 对自己 automatic personal folder 的 rw 挂载是系统必需的，不能通过图谱解除。`,
    }
    selectedNodeKey.value = ''
    return
  }
  const commonTeams = sharedTeamIds(agent.agentId, ownerAgentId)
  for (const teamId of commonTeams) {
    const team = teamById.value.get(teamId)
    if (team?.coordinatorAgentId === agent.agentId || team?.coordinatorAgentId === ownerAgentId) {
      showDerivedTeamHint(teamId)
      return
    }
  }
  if (agent.sandboxName === undefined || agent.sandboxName.trim() === '') {
    error.value = `Agent ${agent.displayName} 没有 sandbox，无法挂载共享目录。`
    selectedNodeKey.value = ''
    return
  }
  const existingCrossTeam = existingCrossTeamSharesBetween(ownerAgentId, agent.agentId)
  const matchingCrossTeam = existingCrossTeam.find(item =>
    item.sourceAgentId === ownerAgentId && item.targetAgentId === agent.agentId)
  if (matchingCrossTeam !== undefined) {
    toggleDraft({
      id: shiftDraftId({
        kind: 'cross-team-revoke',
        sourceAgentId: ownerAgentId,
        targetAgentId: agent.agentId,
      }),
      label: `撤销 ${owner?.displayName ?? ownerAgentId} → ${agent.displayName} 跨 Team 只读共享`,
      operation: {
        kind: 'cross-team-revoke',
        sourceAgentId: ownerAgentId,
        targetAgentId: agent.agentId,
      },
    })
    selectedNodeKey.value = ''
    return
  }
  const existingShare2x = (topology.value?.edges ?? []).some(edge =>
    edge.kind === 'workspace-mount'
    && edge.source.kind === 'agent'
    && edge.source.id === agent.agentId
    && edge.target.kind === 'personal-folder'
    && edge.target.id === folderNode.id)
  if (existingShare2x) {
    toggleDraft({
      id: shiftDraftId({
        kind: 'workspace-unbind',
        resourceId: folderNode.id,
        agentId: agent.agentId,
      }),
      label: `解除 ${agent.displayName} 对 ${owner?.displayName ?? ownerAgentId} 个人目录的只读共享`,
      operation: {
        kind: 'workspace-unbind',
        resourceId: folderNode.id,
        agentId: agent.agentId,
      },
    })
    selectedNodeKey.value = ''
    return
  }
  const ownerCoordinatorTeams = coordinatorTeamsForAgent(ownerAgentId)
  const agentCoordinatorTeams = coordinatorTeamsForAgent(agent.agentId)
  if (ownerCoordinatorTeams.some(a => agentCoordinatorTeams.some(b => a !== b))) {
    pendingAction.value = {
      kind: 'cross-team',
      firstAgentId: ownerAgentId,
      secondAgentId: agent.agentId,
    }
    pendingMode.value = 'ro'
    selectedNodeKey.value = folderNode.key
    return
  }
  pendingAction.value = {
    kind: 'folder-share',
    agentId: agent.agentId,
    ownerAgentId,
    resourceId: folderNode.id,
    resourceName: folderNode.label,
  }
  pendingMode.value = 'ro'
  selectedNodeKey.value = folderNode.key
}

function confirmWorkspaceBind(): void {
  const action = pendingAction.value
  if (action?.kind !== 'workspace-bind') return
  if (pendingMode.value === 'rw' && action.rwBlocked) {
    error.value = action.rwBlockedReason ?? '该 Workspace 当前不允许第二个 rw 挂载。'
    return
  }
  const operation: SharedTopologyApplyOperation = {
    kind: 'workspace-bind',
    resourceId: action.workspaceId,
    agentId: action.agentId,
    mode: pendingMode.value,
  }
  enqueueDraft({
    id: shiftDraftId(operation),
    label: `${agentName(action.agentId)} 挂载 ${action.workspaceName} · ${pendingMode.value}`,
    operation,
  })
}

function confirmFolderShare(): void {
  const action = pendingAction.value
  if (action?.kind !== 'folder-share') return
  const operation: SharedTopologyApplyOperation = {
    kind: 'workspace-bind',
    resourceId: action.resourceId,
    agentId: action.agentId,
    mode: 'ro',
  }
  enqueueDraft({
    id: shiftDraftId(operation),
    label: `${agentName(action.ownerAgentId)} 个人目录以 ro 共享给 ${agentName(action.agentId)}`,
    operation,
  })
}

function confirmCrossTeam(direction: 'first-to-second' | 'second-to-first' | 'both'): void {
  const action = pendingAction.value
  if (action?.kind !== 'cross-team') return
  const directions: Array<{
    readonly sourceAgentId: string
    readonly targetAgentId: string
    readonly sourceTeamId?: string
    readonly targetTeamId?: string
  }> = []
  if (direction === 'first-to-second' || direction === 'both') {
    directions.push({
      sourceAgentId: action.firstAgentId,
      targetAgentId: action.secondAgentId,
      ...(action.firstTeamId === undefined ? {} : { sourceTeamId: action.firstTeamId }),
      ...(action.secondTeamId === undefined ? {} : { targetTeamId: action.secondTeamId }),
    })
  }
  if (direction === 'second-to-first' || direction === 'both') {
    directions.push({
      sourceAgentId: action.secondAgentId,
      targetAgentId: action.firstAgentId,
      ...(action.secondTeamId === undefined ? {} : { sourceTeamId: action.secondTeamId }),
      ...(action.firstTeamId === undefined ? {} : { targetTeamId: action.firstTeamId }),
    })
  }
  let next = [...draft.value]
  for (const directionItem of directions) {
    const operation: SharedTopologyApplyOperation = {
      kind: 'cross-team-share',
      sourceAgentId: directionItem.sourceAgentId,
      targetAgentId: directionItem.targetAgentId,
      ...(directionItem.sourceTeamId === undefined ? {} : { sourceTeamId: directionItem.sourceTeamId }),
      ...(directionItem.targetTeamId === undefined ? {} : { targetTeamId: directionItem.targetTeamId }),
    }
    const id = shiftDraftId(operation)
    next = next.filter(item => !(item.operation.kind === 'cross-team-share'
      && item.operation.sourceAgentId === operation.sourceAgentId
      && item.operation.targetAgentId === operation.targetAgentId))
    next.push({
      id,
      label: `${agentName(directionItem.sourceAgentId)} 只读共享给 ${agentName(directionItem.targetAgentId)}（跨 Team）`,
      operation,
      status: 'pending',
    })
  }
  draft.value = next
  notice.value = direction === 'both'
    ? '已加入双向跨 Team 只读共享草稿。'
    : '已加入跨 Team 只读共享草稿。'
  error.value = ''
  pendingAction.value = null
  selectedNodeKey.value = ''
  derivedHint.value = null
}

function cancelPending(): void {
  pendingAction.value = null
  selectedNodeKey.value = ''
  selectedTeamId.value = ''
}

function addTeamSyncDraft(teamId: string): void {
  const team = teamById.value.get(teamId)
  const id = `team-sync:${teamId}`
  if (draft.value.some(item => item.id === id)) {
    notice.value = `Team ${team?.name ?? teamId} 同步已在草稿中。`
    return
  }
  const operation: SharedTopologyApplyOperation = { kind: 'team-sync', teamGroupId: teamId }
  draft.value = [...draft.value, {
    id,
    label: `同步 Team ${team?.name ?? teamId} 星型共享挂载`,
    operation,
    status: 'pending',
  }]
  notice.value = `已加入草稿：同步 Team ${team?.name ?? teamId}。`
  error.value = ''
}

function removeDraft(id: string): void {
  draft.value = draft.value.filter(item => item.id !== id)
}

function discardDraft(): void {
  if (draft.value.length === 0) return
  if (!window.confirm(`放弃 ${String(draft.value.length)} 项未保存的拓扑变更？`)) return
  draft.value = []
  applySummary.value = []
  notice.value = '已放弃全部拓扑草稿。'
  error.value = ''
}

function withRebind(operation: SharedTopologyApplyOperation): SharedTopologyApplyOperation {
  switch (operation.kind) {
    case 'team-sync':
      return { ...operation, rebind: rebindRunning.value }
    case 'workspace-bind':
      return { ...operation, rebind: rebindRunning.value }
    case 'workspace-unbind':
      return { ...operation, rebind: rebindRunning.value }
    case 'cross-team-share':
    case 'cross-team-revoke':
      return operation
  }
}

async function saveAndApply(): Promise<void> {
  if (applying.value || draft.value.length === 0) return
  if (draft.value.length > 50) {
    error.value = `单次最多应用 50 项拓扑操作；当前有 ${String(draft.value.length)} 项，请分批。`
    return
  }
  const pending = [...draft.value]
  applying.value = true
  error.value = ''
  notice.value = ''
  applySummary.value = []
  try {
    const request: SharedTopologyApplyRequest = {
      operations: pending.map(item => withRebind(item.operation)),
    }
    const result = await applySharedTopology(request)
    const failures: DraftChange[] = []
    const summary: ApplySummaryItem[] = []
    result.results.forEach((itemResult: SharedTopologyApplyItemResult, index: number) => {
      const source = pending[itemResult.index] ?? pending[index]
      const label = source?.label ?? `${itemResult.kind} #${String(itemResult.index + 1)}`
      summary.push({
        label,
        status: itemResult.status,
        ...(itemResult.reason === undefined ? {} : { reason: itemResult.reason }),
      })
      if (itemResult.status === 'failed' && source !== undefined) {
        failures.push({
          ...source,
          status: 'failed',
          ...(itemResult.reason === undefined ? {} : { reason: itemResult.reason }),
        })
      }
    })
    applySummary.value = summary
    draft.value = failures
    notice.value = result.failed === 0
      ? `保存并应用完成：${String(result.applied)} 项生效。`
      : `部分应用完成：${String(result.applied)} 项生效，${String(result.failed)} 项失败并保留为草稿。`
    pendingAction.value = null
    derivedHint.value = null
    selectedNodeKey.value = ''
    selectedEdgeId.value = ''
    await refreshTopology(false, false)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    applying.value = false
  }
}

async function refreshTopology(forceCacheInvalidate = true, confirmDraft = true): Promise<void> {
  if (loading.value) return
  if (confirmDraft && draft.value.length > 0
    && !window.confirm('刷新将以服务端最新投影重建图谱；未保存草稿仍会保留在列表。继续刷新？')) return
  loading.value = true
  error.value = ''
  if (forceCacheInvalidate) invalidateQueries()
  activeLoad?.abort()
  const controller = new AbortController()
  activeLoad = controller
  try {
    const next = await loadSharedTopology(controller.signal)
    topology.value = next
    pendingAction.value = null
    derivedHint.value = null
    selectedEdgeId.value = ''
    selectedNodeKey.value = ''
    await nextTick()
    fitView()
  } catch (cause) {
    if (controller.signal.aborted) return
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (activeLoad === controller) activeLoad = null
    loading.value = false
  }
}

function isAgentVisible(agentId: string): boolean {
  return visibleAgentIds.value.has(agentId)
}

function setAgentVisible(agentId: string, visible: boolean): void {
  const hidden = new Set(hiddenAgentIds.value)
  const added = new Set(addedAgentIds.value)
  if (visible) {
    hidden.delete(agentId)
    if (!relevantAgentIds.value.has(agentId)) added.add(agentId)
  } else {
    hidden.add(agentId)
    added.delete(agentId)
  }
  hiddenAgentIds.value = hidden
  addedAgentIds.value = added
  if (!visible && selectedNodeKey.value === topologyNodeKey('agent', agentId)) {
    selectedNodeKey.value = ''
  }
}

function toggleAgentFromPicker(agentId: string, event: Event): void {
  setAgentVisible(agentId, (event.target as HTMLInputElement).checked)
}

function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (draft.value.length === 0) return
  event.preventDefault()
  event.returnValue = ''
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  pendingAction.value = null
  selectedNodeKey.value = ''
  selectedTeamId.value = ''
  selectedEdgeId.value = ''
  derivedHint.value = null
  showAgentPicker.value = false
}

watch(showAgentPicker, open => {
  if (!open) agentPickerQuery.value = ''
})

onMounted(() => {
  window.addEventListener('beforeunload', onBeforeUnload)
  window.addEventListener('keydown', onKeydown)
  void refreshTopology(true)
})

onBeforeUnmount(() => {
  activeLoad?.abort()
  onPanEnd()
  window.removeEventListener('beforeunload', onBeforeUnload)
  window.removeEventListener('keydown', onKeydown)
})

</script>

<template>
  <div class="card topology-card">
    <div class="section-head">
      <div>
        <p class="eyebrow">SHARED FOLDER TOPOLOGY</p>
        <h2>共享文件夹图谱 · Save &amp; Apply</h2>
        <p class="muted">
          图谱是后端共享拓扑的只读投影与草稿编辑入口，不是第二事实源。
          点击两个节点创建或取消连线，所有修改先进入草稿，点击“保存并应用”后才真正改变挂载。
        </p>
      </div>
      <div class="topology-head-actions">
        <button class="secondary small" :disabled="loading" @click="refreshTopology(true)">
          {{ loading ? '刷新中…' : '刷新图谱' }}
        </button>
      </div>
    </div>

    <div class="topology-stats">
      <span class="pill">{{ topology?.teams.length ?? 0 }} teams</span>
      <span class="pill">{{ topology?.agents.length ?? 0 }} agents</span>
      <span class="pill">{{ topology?.workspaces.length ?? 0 }} workspaces</span>
      <span class="pill">{{ topology?.edges.length ?? 0 }} edges</span>
      <span class="pill">{{ topology?.warnings.length ?? 0 }} warnings</span>
      <span class="pill" :class="draftCount > 0 ? 'running' : ''">{{ draftCount }} 未保存变更</span>
    </div>

    <p v-if="error" class="error-text">{{ error }}</p>
    <p v-if="notice" class="success-text">{{ notice }}</p>

    <div class="topology-toolbar">
      <label class="topology-search">
        <span>搜索节点</span>
        <input
          v-model="searchQuery"
          placeholder="Agent / Workspace 名称或 ID；回车定位"
          @keydown.enter.prevent="focusFirstSearchMatch"
        />
      </label>
      <div class="topology-toolbar-buttons">
        <button class="secondary small" @click="showAgentPicker = !showAgentPicker">
          {{ showAgentPicker ? '收起 Agent 管理' : '＋ 管理画布 Agent' }}
        </button>
        <button class="secondary small" @click="zoomBy(0.85)">放大</button>
        <button class="secondary small" @click="zoomBy(1.18)">缩小</button>
        <button class="secondary small" @click="fitView">适配画布</button>
        <button class="secondary small" :disabled="selectedNodeKey === ''" @click="selectedNodeKey = ''">清除选择</button>
      </div>
      <div v-if="searchMatches.length > 0" class="topology-search-matches">
        <button
          v-for="match in searchMatches.slice(0, 8)"
          :key="match.key"
          class="secondary small"
          @click="focusNode(match)"
        >{{ truncateLabel(match.label, 18) }}</button>
      </div>
    </div>

    <div class="topology-legend">
      <span><i class="legend-dot coordinator"></i>Coordinator 空心圆</span>
      <span><i class="legend-dot worker"></i>Worker 实心圆</span>
      <span><i class="legend-folder"></i>个人目录（系统自动）</span>
      <span><i class="legend-hex"></i>手动 Workspace</span>
      <span><i class="legend-line ro"></i>ro 挂载</span>
      <span><i class="legend-line rw"></i>rw 挂载</span>
      <span><i class="legend-line cross"></i>跨 Team · ro</span>
      <span><i class="legend-line drift"></i>drift / 待解除</span>
    </div>

    <div class="topology-workspace">
      <div class="topology-canvas-shell">
        <svg
          ref="svgRef"
          class="topology-svg"
          :viewBox="viewBoxString"
          role="img"
          aria-label="共享文件夹拓扑图"
          @wheel.prevent="onWheel"
        >
          <rect
            class="topology-bg"
            x="-20000"
            y="-20000"
            width="40000"
            height="40000"
            @pointerdown="startPan"
            @click="onCanvasClick"
          />

          <g
            v-for="island in layout.islands"
            :key="island.teamId"
            class="topology-island"
            @click.stop="selectTeam(island.teamId)"
          >
            <rect
              :x="island.x"
              :y="island.y"
              :width="island.width"
              :height="island.height"
              rx="22"
              :fill="teamBackground(island.teamId)"
              :stroke="teamColor(island.teamId)"
              stroke-width="1.5"
              :class="{ selected: selectedTeamId === island.teamId }"
            />
            <text :x="island.x + 16" :y="island.y + 24" class="island-title">
              {{ island.name }} · {{ island.memberCount }} members
            </text>
            <text
              v-if="island.coordinatorAgentId !== undefined"
              :x="island.x + 16"
              :y="island.y + 42"
              class="island-subtitle"
            >Coordinator: {{ truncateLabel(agentName(island.coordinatorAgentId), 18) }}</text>
            <text
              v-if="draftTeamIds.has(island.teamId)"
              :x="island.x + island.width - 16"
              :y="island.y + 24"
              text-anchor="end"
              class="island-draft"
            >待同步</text>
          </g>

          <g
            v-for="edge in visualEdges"
            :key="edge.id"
            class="topology-edge"
            @click.stop="selectEdge(edge)"
          >
            <line
              class="topology-edge-hit"
              :x1="edge.x1"
              :y1="edge.y1"
              :x2="edge.x2"
              :y2="edge.y2"
              stroke="transparent"
              stroke-width="14"
            />
            <line
              :x1="edge.x1"
              :y1="edge.y1"
              :x2="edge.x2"
              :y2="edge.y2"
              :stroke="edge.color"
              :stroke-width="selectedEdgeId === edge.id ? edge.width + 1.5 : edge.width"
              :stroke-dasharray="edge.dash === '' ? undefined : edge.dash"
              stroke-linecap="round"
              :class="{ selected: selectedEdgeId === edge.id, drift: edge.status === 'drift' }"
            />
            <polygon :points="edge.arrowPoints" :fill="edge.color" />
            <text
              :x="edge.labelX"
              :y="edge.labelY"
              text-anchor="middle"
              class="edge-label"
              :fill="edge.color"
            >{{ edge.label }}</text>
          </g>

          <g
            v-for="node in layout.nodes"
            :key="node.key"
            class="topology-node"
            :class="{
              selected: selectedNodeKey === node.key,
              match: searchMatchKeys.has(node.key),
              agent: node.kind === 'agent',
              folder: node.kind === 'personal-folder',
              workspace: node.kind === 'workspace',
            }"
            @click.stop="onNodeClick(node)"
          >
            <title>{{ nodeTitle(node) }}</title>
            <circle
              v-if="selectedNodeKey === node.key"
              :cx="node.x"
              :cy="node.y"
              :r="node.radius + 7"
              fill="none"
              stroke="#38bdf8"
              stroke-width="2"
              stroke-dasharray="5 3"
            />
            <circle
              v-else-if="searchMatchKeys.has(node.key)"
              :cx="node.x"
              :cy="node.y"
              :r="node.radius + 6"
              fill="none"
              stroke="#fde68a"
              stroke-width="2"
              stroke-dasharray="3 3"
            />

            <template v-if="node.kind === 'agent'">
              <circle
                :cx="node.x"
                :cy="node.y"
                :r="node.radius"
                :fill="node.role === 'coordinator' ? '#0f172a' : workerColor(node.id)"
                :stroke="teamColor(node.teamId)"
                :stroke-width="node.role === 'coordinator' ? 3 : 2"
              />
              <text
                :x="node.x"
                :y="node.y + 4"
                text-anchor="middle"
                class="agent-role"
                :fill="node.role === 'coordinator' ? teamColor(node.teamId) : '#f8fafc'"
              >{{ node.role === 'coordinator' ? 'C' : 'W' }}</text>
              <text
                v-if="agentById.get(node.id)?.health === 'unhealthy'"
                :x="node.x + 18"
                :y="node.y - 16"
                class="health-dot"
                fill="#f87171"
              >●</text>
              <text :x="node.x" :y="node.y + node.radius + 16" text-anchor="middle" class="node-label">
                {{ truncateLabel(node.label, 14) }}
              </text>
            </template>

            <template v-else-if="node.kind === 'personal-folder'">
              <rect
                :x="node.x - node.radius"
                :y="node.y - node.radius + 3"
                :width="node.radius * 2"
                :height="node.radius * 2 - 6"
                rx="6"
                fill="#0f172a"
                stroke="#94a3b8"
                stroke-width="1.5"
              />
              <path :d="folderIconPath(node.x, node.y)" fill="#38bdf8" fill-opacity="0.2" stroke="#7dd3fc" stroke-width="1.2" />
              <text :x="node.x" :y="node.y + node.radius + 12" text-anchor="middle" class="node-label small-label">
                {{ truncateLabel(node.label, 13) }}
              </text>
            </template>

            <template v-else>
              <polygon
                :points="hexPoints(node)"
                fill="#0f172a"
                :stroke="workspaceColor(node.id)"
                stroke-width="3"
              />
              <path :d="folderIconPath(node.x, node.y)" fill="none" stroke="currentColor" :style="{ color: workspaceColor(node.id) }" stroke-width="1.5" />
              <text :x="node.x" :y="node.y + node.radius + 16" text-anchor="middle" class="node-label">
                {{ truncateLabel(node.label, 14) }}
              </text>
            </template>
          </g>
        </svg>

        <div v-if="showAgentPicker" class="topology-agent-picker">
          <div class="topology-picker-head">
            <strong>画布 Agent</strong>
            <button class="secondary small" @click="showAgentPicker = false">关闭</button>
          </div>
          <p class="muted small-note">
            添加只改变当前画布显示，不修改 Team 成员关系；隐藏节点也不会删除后端挂载。
          </p>
          <input v-model="agentPickerQuery" placeholder="搜索 Agent 名称或 ID" />
          <div class="topology-picker-list">
            <label v-for="agent in pickerAgents" :key="agent.agentId" class="topology-picker-row">
              <input
                type="checkbox"
                :checked="isAgentVisible(agent.agentId)"
                @change="toggleAgentFromPicker(agent.agentId, $event)"
              />
              <span>
                <strong>{{ agent.displayName }}</strong>
                <small>{{ agent.agentId }} · {{ agent.sandboxName ?? '无 sandbox' }} · {{ agent.health }}</small>
              </span>
            </label>
          </div>
        </div>
      </div>

      <aside class="topology-side">
        <section v-if="pendingAction !== null" class="topology-panel decision-panel">
          <h3>确认连线</h3>
          <template v-if="pendingAction.kind === 'workspace-bind'">
            <p class="muted small-note">
              将 <strong>{{ agentName(pendingAction.agentId) }}</strong> 挂载到
              <strong>{{ pendingAction.workspaceName }}</strong>（{{ pendingAction.workspaceId }}）。
            </p>
            <label>
              权限
              <select v-model="pendingMode">
                <option value="ro">ro（只读）</option>
                <option value="rw" :disabled="pendingAction.rwBlocked">rw（读写，仅一个 Agent）</option>
              </select>
            </label>
            <p v-if="pendingAction.rwBlocked" class="warn-text small-note">{{ pendingAction.rwBlockedReason }}</p>
            <div class="topology-actions">
              <button class="primary small" @click="confirmWorkspaceBind">加入草稿</button>
              <button class="secondary small" @click="cancelPending">取消</button>
            </div>
          </template>

          <template v-else-if="pendingAction.kind === 'folder-share'">
            <p class="muted small-note">
              将 <strong>{{ agentName(pendingAction.ownerAgentId) }}</strong> 的个人共享目录
              <code>{{ pendingAction.resourceName }}</code> 以 <strong>ro</strong> 共享给
              <strong>{{ agentName(pendingAction.agentId) }}</strong>。
            </p>
            <div class="topology-actions">
              <button class="primary small" @click="confirmFolderShare">加入草稿</button>
              <button class="secondary small" @click="cancelPending">取消</button>
            </div>
          </template>

          <template v-else>
            <p class="muted small-note">
              <strong>{{ agentName(pendingAction.firstAgentId) }}</strong> 与
              <strong>{{ agentName(pendingAction.secondAgentId) }}</strong> 均为不同 Team 的当前 Coordinator。
              跨 Team 共享只能是有向只读：源 Coordinator 的个人目录以 ro 挂载到目标 Coordinator。
            </p>
            <div class="topology-actions vertical">
              <button class="primary small" @click="confirmCrossTeam('first-to-second')">
                {{ agentName(pendingAction.firstAgentId) }} → {{ agentName(pendingAction.secondAgentId) }}（只读）
              </button>
              <button class="primary small" @click="confirmCrossTeam('second-to-first')">
                {{ agentName(pendingAction.secondAgentId) }} → {{ agentName(pendingAction.firstAgentId) }}（只读）
              </button>
              <button class="secondary small" @click="confirmCrossTeam('both')">双向只读</button>
              <button class="secondary small" @click="cancelPending">取消</button>
            </div>
          </template>
        </section>

        <section v-if="derivedHint !== null" class="topology-panel decision-panel">
          <h3>派生边不可直接删除</h3>
          <p class="muted small-note">{{ derivedHint.message }}</p>
          <div class="topology-actions">
            <button
              v-if="derivedHint.teamId !== undefined"
              class="primary small"
              @click="addTeamSyncDraft(derivedHint.teamId)"
            >加入草稿：同步此 Team</button>
            <button class="secondary small" @click="derivedHint = null">关闭</button>
          </div>
        </section>

        <section v-if="selectedEdge !== undefined" class="topology-panel">
          <h3>边详情</h3>
          <dl class="topology-kv">
            <dt>类型</dt><dd><code>{{ selectedEdge.kind }}</code></dd>
            <dt>方向</dt><dd>{{ truncateLabel(selectedEdge.sourceLabel, 18) }} → {{ truncateLabel(selectedEdge.targetLabel, 18) }}</dd>
            <dt>权限</dt><dd><span class="pill">{{ selectedEdge.mode }}</span></dd>
            <dt>状态</dt>
            <dd>
              <span :class="['pill', selectedEdge.status === 'drift' ? 'fail' : 'ok']">{{ selectedEdge.status }}</span>
            </dd>
            <dt v-if="selectedEdge.statusReason !== undefined">原因</dt>
            <dd v-if="selectedEdge.statusReason !== undefined">{{ selectedEdge.statusReason }}</dd>
          </dl>
          <p class="muted small-note">
            Team 星型边和个人目录 owner 边为派生边；删除派生边必须回到 Team 成员关系或换 Coordinator。
          </p>
        </section>

        <section v-else-if="selectedTeam !== undefined" class="topology-panel">
          <h3>Team 岛</h3>
          <p><strong>{{ selectedTeam.name }}</strong></p>
          <p class="muted small-note">Team ID: <code>{{ selectedTeam.teamId }}</code></p>
          <p class="muted small-note">
            Coordinator:
            <strong>{{ selectedTeam.coordinatorAgentId === undefined ? '未设置' : agentName(selectedTeam.coordinatorAgentId) }}</strong>
            · 成员 {{ selectedTeam.memberAgentIds.length }}
          </p>
          <div class="topology-actions">
            <button class="primary small" @click="addTeamSyncDraft(selectedTeam.teamId)">加入草稿：同步此 Team</button>
          </div>
        </section>

        <section v-else-if="selectedNode !== undefined" class="topology-panel">
          <h3>节点详情</h3>
          <template v-if="selectedAgent !== undefined">
            <p><strong>{{ selectedAgent.displayName }}</strong> <span class="pill">{{ selectedAgent.enabled ? 'enabled' : 'disabled' }}</span></p>
            <p class="muted small-note"><code>{{ selectedAgent.agentId }}</code></p>
            <dl class="topology-kv">
              <dt>Sandbox</dt><dd>{{ selectedAgent.sandboxName ?? '无' }}</dd>
              <dt>健康</dt><dd>{{ selectedAgent.health }}</dd>
              <dt>Team 角色</dt>
              <dd>
                <template v-if="selectedAgent.rolesByTeam.length === 0">未加入 Team</template>
                <template v-else>
                  <span v-for="role in selectedAgent.rolesByTeam" :key="role.teamId" class="pill role-pill">
                    {{ teamById.get(role.teamId)?.name ?? role.teamId }} · {{ role.role }}
                  </span>
                </template>
              </dd>
              <dt>个人目录</dt>
              <dd>{{ selectedAgent.personalFolder?.resourceId ?? '未创建' }}</dd>
            </dl>
          </template>
          <template v-else-if="selectedPersonalFolder !== undefined">
            <p><strong>{{ selectedPersonalFolder.name }}</strong></p>
            <p class="muted small-note"><code>{{ selectedPersonalFolder.resourceId }}</code> · 系统自动</p>
            <dl class="topology-kv">
              <dt>Owner</dt><dd>{{ selectedPersonalFolder.ownerName }}</dd>
              <dt>挂载路径</dt><dd><code>{{ selectedPersonalFolder.mountPath }}</code></dd>
              <dt>Owner rw</dt><dd>{{ selectedPersonalFolder.mounted ? '已挂载' : '未挂载（drift）' }}</dd>
            </dl>
          </template>
          <template v-else-if="selectedWorkspace !== undefined">
            <p><strong>{{ selectedWorkspace.name }}</strong></p>
            <p class="muted small-note"><code>{{ selectedWorkspace.resourceId }}</code> · 手动 Workspace</p>
            <dl class="topology-kv">
              <dt>挂载路径</dt><dd><code>{{ selectedWorkspace.mountPath }}</code></dd>
              <dt>Owner</dt><dd>{{ selectedWorkspace.ownerAgentId === undefined ? '未指定' : agentName(selectedWorkspace.ownerAgentId) }}</dd>
              <dt>Bindings</dt>
              <dd>
                <span v-if="selectedWorkspace.bindings.length === 0" class="muted">暂无</span>
                <span v-for="binding in selectedWorkspace.bindings" :key="binding.agentId" class="pill role-pill">
                  {{ agentName(binding.agentId) }} · {{ binding.mode }} · {{ binding.sandboxStatus }}
                  <template v-if="binding.pendingRecreate"> · pendingRecreate</template>
                </span>
              </dd>
            </dl>
          </template>
        </section>

        <section v-else class="topology-panel">
          <h3>操作提示</h3>
          <ul class="topology-help">
            <li>点击第一个节点高亮，再点击第二个节点验证并创建连线草稿。</li>
            <li>已有手动边再次点击同一对节点即可切换为待解除（再点一次撤销）。</li>
            <li>Team 星型边由成员关系派生；点击后只能通过“同步 Team”或修改成员/Coordinator 处理。</li>
            <li>跨 Team 必须两端均为当前 Coordinator；Worker 跨 Team 会被拒绝。</li>
            <li>同一 Workspace 最多一个 rw；已有 rw 时其他连线只能选 ro。</li>
            <li>点击空白或按 Esc 取消当前选择与待确认操作。</li>
            <li>“按协作强度微调间距”只使用宿主统计的 task 交互与产出文件规模作次级引力，不改变权限边，也不会绕过拓扑约束。</li>
          </ul>
        </section>

        <section v-if="(topology?.warnings.length ?? 0) > 0" class="topology-panel warn-panel">
          <h3>拓扑诊断</h3>
          <ul class="topology-warnings">
            <li v-for="warning in topology?.warnings ?? []" :key="warning">{{ warning }}</li>
          </ul>
        </section>

        <section class="topology-panel">
          <h3>草稿与逐项结果</h3>
          <p v-if="draft.length === 0 && applySummary.length === 0" class="muted small-note">当前没有未保存变更。</p>
          <ul v-if="draft.length > 0" class="topology-draft-list">
            <li v-for="item in draft" :key="item.id">
              <span>
                <strong>{{ item.label }}</strong>
                <small v-if="item.status === 'failed'" class="error-text">失败：{{ item.reason ?? '未知错误' }}</small>
              </span>
              <span :class="['pill', item.status === 'failed' ? 'fail' : 'running']">{{ item.status === 'failed' ? '失败 · 待重试' : '待应用' }}</span>
              <button class="secondary small" @click="removeDraft(item.id)">移除</button>
            </li>
          </ul>
          <ul v-if="applySummary.length > 0" class="topology-apply-list">
            <li v-for="(item, index) in applySummary" :key="`${item.label}:${String(index)}`">
              <span :class="['pill', item.status === 'applied' ? 'ok' : 'fail']">{{ item.status }}</span>
              <span>{{ item.label }}<small v-if="item.reason !== undefined"> · {{ item.reason }}</small></span>
            </li>
          </ul>
        </section>
      </aside>
    </div>

    <div class="topology-savebar">
      <div class="topology-save-options">
        <label class="inline-check">
          <input v-model="rebindRunning" type="checkbox" :disabled="applying" />
          允许停止并重建空闲的运行中 sandbox（rebind）
        </label>
        <label class="inline-check" title="只作为次级间距信号，不改变权限边，位移上限受控">
          <input v-model="collaborationLayoutEnabled" type="checkbox" :disabled="applying" />
          按宿主协作强度微调间距（{{ topology?.collaboration?.length ?? 0 }} 组信号）
        </label>
      </div>
      <span class="muted small-note">
        保存按钮调用 <code>POST /v1/shared-topology/apply</code>；部分失败会逐项显示并保留失败草稿，不会把失败项误标为生效。
      </span>
      <div class="topology-actions">
        <button class="secondary" :disabled="draft.length === 0 || applying" @click="discardDraft">放弃更改</button>
        <button class="primary" :disabled="draft.length === 0 || applying" @click="saveAndApply">
          {{ applying ? '应用中…' : `保存并应用 (${String(draft.length)})` }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.topology-card { display: grid; gap: 14px; }
.topology-head-actions, .topology-toolbar-buttons, .topology-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.topology-actions.vertical { flex-direction: column; align-items: stretch; }
.topology-stats, .topology-legend { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.topology-toolbar { display: grid; grid-template-columns: minmax(220px, 1fr) auto; gap: 10px; align-items: end; }
.topology-search { display: grid; gap: 5px; color: #94a3b8; font-size: 12px; }
.topology-search-matches { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 6px; }
.topology-legend { color: #94a3b8; font-size: 11px; padding: 8px 10px; border: 1px solid #1e293b; border-radius: 10px; background: #02061766; }
.topology-legend span { display: inline-flex; gap: 6px; align-items: center; }
.legend-dot { width: 11px; height: 11px; border-radius: 999px; display: inline-block; }
.legend-dot.coordinator { border: 2px solid #22d3ee; background: transparent; }
.legend-dot.worker { background: #0e7490; border: 2px solid #a78bfa; }
.legend-folder { width: 14px; height: 10px; border-radius: 3px; border: 1px solid #94a3b8; background: #0f172a; display: inline-block; }
.legend-hex { width: 13px; height: 13px; background: #0f172a; border: 2px solid #38bdf8; clip-path: polygon(25% 5%, 75% 5%, 100% 50%, 75% 95%, 25% 95%, 0 50%); display: inline-block; }
.legend-line { width: 22px; height: 0; display: inline-block; border-top: 2px solid #94a3b8; }
.legend-line.ro { border-top-style: dotted; }
.legend-line.rw { border-top-width: 3px; border-color: #38bdf8; }
.legend-line.cross { border-top-style: dashed; border-color: #f472b6; }
.legend-line.drift { border-top-style: dashed; border-color: #fb923c; }

.topology-workspace { display: grid; grid-template-columns: minmax(0, 1fr) 330px; gap: 14px; align-items: start; }
.topology-canvas-shell { position: relative; min-width: 0; border: 1px solid #1e293b; border-radius: 14px; background: radial-gradient(circle at 50% 20%, #0c4a6e33, transparent 55%), #020617; overflow: hidden; }
.topology-svg { display: block; width: 100%; height: 640px; min-height: 460px; touch-action: none; user-select: none; }
.topology-bg { fill: transparent; cursor: grab; }
.topology-bg:active { cursor: grabbing; }
.topology-island rect { cursor: pointer; }
.topology-island rect.selected { stroke-width: 2.5; }
.island-title { fill: #e2e8f0; font-size: 13px; font-weight: 700; pointer-events: none; }
.island-subtitle { fill: #94a3b8; font-size: 10px; pointer-events: none; }
.island-draft { fill: #38bdf8; font-size: 11px; font-weight: 700; pointer-events: none; }
.topology-edge { cursor: pointer; }
.topology-edge line.selected { filter: drop-shadow(0 0 4px #38bdf8aa); }
.edge-label { font-size: 9px; font-weight: 600; paint-order: stroke; stroke: #020617; stroke-width: 3px; stroke-linejoin: round; pointer-events: none; }
.topology-node { cursor: pointer; }
.topology-node text { pointer-events: none; user-select: none; }
.node-label { fill: #cbd5e1; font-size: 11px; font-weight: 600; paint-order: stroke; stroke: #020617; stroke-width: 3px; }
.small-label { fill: #94a3b8; font-size: 9px; font-weight: 500; }
.agent-role { font-size: 13px; font-weight: 800; }
.health-dot { font-size: 11px; }
.topology-node.match .node-label { fill: #fde68a; }

.topology-side { display: grid; gap: 10px; min-width: 0; }
.topology-panel { border: 1px solid #1e293b; border-radius: 12px; padding: 12px; background: #02061788; min-width: 0; }
.topology-panel h3 { margin: 0 0 8px; font-size: 14px; }
.topology-panel p { margin: 6px 0; }
.topology-panel label { display: grid; gap: 6px; color: #94a3b8; font-size: 12px; margin-top: 8px; }
.decision-panel { border-color: #0ea5e9; background: #082f4966; }
.warn-panel { border-color: #854d0e; background: #42200655; }
.topology-kv { display: grid; grid-template-columns: 82px minmax(0, 1fr); gap: 6px 8px; margin: 8px 0; font-size: 12px; }
.topology-kv dt { color: #64748b; }
.topology-kv dd { margin: 0; color: #cbd5e1; overflow-wrap: anywhere; }
.role-pill { margin: 0 4px 4px 0; }
.topology-help, .topology-warnings, .topology-draft-list, .topology-apply-list { margin: 0; padding-left: 18px; display: grid; gap: 6px; font-size: 12px; color: #94a3b8; }
.topology-warnings { color: #fcd34d; }
.topology-draft-list { list-style: none; padding-left: 0; }
.topology-draft-list li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 8px; align-items: center; padding: 7px 8px; border: 1px solid #1e293b; border-radius: 8px; }
.topology-draft-list li > span:first-child { display: grid; gap: 2px; min-width: 0; }
.topology-draft-list small { color: #fca5a5; }
.topology-apply-list { list-style: none; padding-left: 0; }
.topology-apply-list li { display: flex; gap: 6px; align-items: flex-start; }
.topology-savebar { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; padding: 12px; border: 1px solid #1e293b; border-radius: 12px; background: #02061788; }
.topology-save-options { display: grid; gap: 6px; }
.topology-savebar .inline-check { display: inline-flex; gap: 6px; align-items: center; font-size: 12px; color: #cbd5e1; }
.topology-agent-picker { position: absolute; top: 12px; right: 12px; width: min(360px, calc(100% - 24px)); max-height: calc(100% - 24px); overflow: auto; display: grid; gap: 8px; padding: 12px; border: 1px solid #334155; border-radius: 12px; background: #0f172a; box-shadow: 0 18px 40px #00000088; }
.topology-picker-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.topology-picker-list { display: grid; gap: 4px; }
.topology-picker-row { display: flex; gap: 8px; align-items: flex-start; padding: 6px; border-radius: 8px; }
.topology-picker-row:hover { background: #1e293b; }
.topology-picker-row span { display: grid; gap: 2px; min-width: 0; }
.topology-picker-row small { color: #64748b; overflow-wrap: anywhere; }
.small { padding: 5px 9px; font-size: 12px; }
.success-text { color: #86efac; }

@media (max-width: 1080px) {
  .topology-workspace { grid-template-columns: 1fr; }
  .topology-svg { height: 560px; }
}
@media (max-width: 720px) {
  .topology-toolbar { grid-template-columns: 1fr; }
  .topology-svg { height: 480px; }
  .topology-draft-list li { grid-template-columns: 1fr auto; }
  .topology-draft-list li button { grid-column: 1 / -1; }
}
</style>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import AgentCapabilityMatrix from '../components/AgentCapabilityMatrix.vue'
import TeamAuthorizationPanel from '../components/TeamAuthorizationPanel.vue'
import TeamMessageTimeline from '../components/TeamMessageTimeline.vue'
import TeamAgentCreatePanel from '../components/TeamAgentCreatePanel.vue'
import type {
  AgentGroupAuditEventView,
  AgentGroupMemberView,
  AgentGroupView,
  AgentInstanceView,
  AgentModelCatalogView,
  CommunicationMessageView,
  CommunicationMetricsView,
  CoordinationKindView,
  DeferredCommunicationStatusView,
  GatewayTaskSnapshot,
  TeamFederationLinkView,
  TopicSummaryView,
} from '@she/protocol'
import { isAgentCoordinatorCapable } from '@she/protocol'
import { agentOptionLabel, agentReferenceForId } from '../agent-identity'
import {
  addAgentGroupMember,
  archiveAgentGroup,
  clearAgentGroupCoordinator,
  createAgentGroup,
  createTeamFederationLink,
  loadAgentGroupAuditPage,
  loadAgentGroupMembers,
  loadAgentGroups,
  loadAgentRegistry,
  loadCommunicationMetrics,
  loadCommunicationPage,
  loadDeferredCommunicationStatus,
  loadTasks,
  loadTeamFederationLinks,
  loadGroupAgentModels,
  loadTopics,
  removeAgentGroupMember,
  restoreAgentGroup,
  revokeTeamFederationLink,
  sendCoordination,
  setAgentGroupCoordinator,
  setGroupAgentModels,
  updateAgentGroup,
} from '../api'

type TeamRole = 'secretary' | 'worker'
type TeamTab = 'overview' | 'members' | 'capabilities' | 'authorizations' | 'tasks' | 'messages' | 'audit'
const teamTab = ref<TeamTab>('overview')
const teams = ref<readonly AgentGroupView[]>([])
const agents = ref<readonly AgentInstanceView[]>([])
const topics = ref<readonly TopicSummaryView[]>([])
const members = ref<readonly AgentGroupMemberView[]>([])
const messages = ref<readonly CommunicationMessageView[]>([])
const audit = ref<readonly AgentGroupAuditEventView[]>([])
const teamTasks = ref<readonly GatewayTaskSnapshot[]>([])
const federationLinks = ref<readonly TeamFederationLinkView[]>([])
const groupModelCatalogs = ref<readonly AgentModelCatalogView[]>([])
const groupModelSelection = ref('')
const groupModelBusy = ref('')
const deferredStatus = ref<DeferredCommunicationStatusView | undefined>()
const communicationMetrics = ref<CommunicationMetricsView | undefined>()
const federationTargetId = ref('')
const federationBusy = ref('')
const leadBusy = ref('')
const messageStateFilter = ref('')
const selectedId = ref('')
const loading = ref(false)
const memberBusy = ref('')
const sendBusy = ref(false)
const error = ref('')
const notice = ref('')
const teamName = ref('')
const teamDescription = ref('')
const teamScope = ref<'owner' | 'tenant'>('owner')
const teamTenantId = ref('')
const memberAgentId = ref('')
const makeCoordinatorOnAdd = ref(false)
const senderAgentId = ref('')
const targetKind = ref<'group' | 'agent'>('group')
const targetAgentId = ref('')
const coordinationKind = ref<CoordinationKindView>('coordination.notice')
const coordinationText = ref('')
const priority = ref<'normal' | 'high' | 'urgent'>('normal')
const archiveReason = ref('')
const lifecycleBusy = ref(false)
const teamTopicId = ref('')
const editTopicId = ref('')
const topicBusy = ref(false)

const TEAM_MESSAGES_PAGE_SIZE = 50
const TEAM_AUDIT_PAGE_SIZE = 50
const TEAM_TASKS_PAGE_SIZE = 50
const messagesHasMore = ref(false)
const messagesNextOffset = ref<number | null>(null)
const messagesLoadingMore = ref(false)
const auditHasMore = ref(false)
const auditNextCursor = ref<string | null>(null)
const auditLoadingMore = ref(false)
const teamTasksHasMore = ref(false)
const teamTasksNextOffset = ref<number | null>(null)
const teamTasksLoadingMore = ref(false)
let teamSelectionVersion = 0
let teamDataGeneration = 0
/** Team whose rows are currently rendered; used to avoid leaking old rows across selections. */
let loadedTeamId = ''
let messagesLoadMoreVersion = 0
let auditLoadMoreVersion = 0
let teamTasksLoadMoreVersion = 0

const selectedTeam = computed(() => teams.value.find(team => team.id === selectedId.value))
const teamActive = computed(() => selectedTeam.value?.enabled === true && selectedTeam.value?.archivedAt === undefined)
const activeTopics = computed(() => topics.value.filter(topic => topic.status !== 'archived'))
const federationTargetTeams = computed(() => teams.value.filter(team => team.id !== selectedId.value))
const selectedFederationLinks = computed(() => federationLinks.value
  .filter(link => link.sourceGroupId === selectedId.value || link.targetGroupId === selectedId.value)
  .sort((left, right) => right.updatedAt - left.updatedAt))
watch(selectedTeam, team => {
  editTopicId.value = team?.topicId ?? ''
  teamTab.value = 'overview'
}, { immediate: true })
const memberAgentIds = computed(() => new Set(members.value.map(member => member.agentId)))
const groupModelOptions = computed(() => {
  const seen = new Set<string>()
  return groupModelCatalogs.value.flatMap(catalog => catalog.models)
    .filter(model => {
      const key = `${model.routeId ?? ''}/${model.providerId}/${model.modelId}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .map(model => ({
      key: `${model.routeId ?? ''}/${model.providerId}/${model.modelId}`,
      label: `${model.providerId}/${model.modelId}`,
      model,
    }))
})
const memberAgents = computed(() => members.value
  .map(member => agents.value.find(agent => agent.id === member.agentId))
  .filter((agent): agent is AgentInstanceView => agent !== undefined))
const availableAgents = computed(() => agents.value.filter(agent =>
  agent.enabled && !memberAgentIds.value.has(agent.id),
))
const selectedAvailableAgent = computed(() => availableAgents.value.find(agent => agent.id === memberAgentId.value))
const canMakeCoordinatorOnAdd = computed(() =>
  selectedAvailableAgent.value !== undefined && isAgentCoordinatorCapable(selectedAvailableAgent.value))
const activeCoordinatorId = computed(() => selectedTeam.value?.kind === 'team'
  ? selectedTeam.value.coordinatorAgentId
  : undefined)
const senderIsCoordinator = computed(() => activeCoordinatorId.value === senderAgentId.value)
const coordinatorIssue = computed(() => {
  if (selectedTeam.value === undefined || selectedTeam.value.kind !== 'team') return ''
  if (selectedTeam.value.archivedAt !== undefined || !selectedTeam.value.enabled) {
    return 'Team 当前已归档或停用，不能继续协作或委派任务。'
  }
  if (activeCoordinatorId.value === undefined) {
    return 'Team 尚无 active Coordinator。请创建首个 Coordinator-capable Agent，或把现有具备协调能力的成员设为 Coordinator。'
  }
  const coordinator = agents.value.find(agent => agent.id === activeCoordinatorId.value)
  if (coordinator === undefined) return `当前 Coordinator ${activeCoordinatorId.value} 未出现在 Agent Registry 中。`
  if (!coordinator.enabled || coordinator.health !== 'healthy') {
    return `当前 Coordinator ${coordinator.displayName} 当前不可用（${coordinator.health}），团队协作会保持 fail-closed。`
  }
  if (!isAgentCoordinatorCapable(coordinator)) {
    return `当前 Coordinator ${coordinator.displayName} 的能力已不满足 canCoordinate + teamTools=full，请切换或撤销。`
  }
  return ''
})
function coordinatorEligible(agent: AgentInstanceView): boolean {
  return isAgentCoordinatorCapable(agent)
}
const coordinatorEligibleIds = computed(() => new Set(memberAgents.value.filter(coordinatorEligible).map(agent => agent.id)))
const targetAgents = computed(() => memberAgents.value.filter(agent => {
  if (agent.id === senderAgentId.value) return false
  return senderIsCoordinator.value || agent.id === activeCoordinatorId.value
}))
const canSend = computed(() =>
  selectedId.value !== ''
  && teamActive.value
  && senderAgentId.value !== ''
  && coordinationText.value.trim() !== ''
  && (targetKind.value === 'group' || targetAgentId.value !== ''),
)

watch(members, rows => {
  if (!rows.some(row => row.agentId === senderAgentId.value)) senderAgentId.value = rows[0]?.agentId ?? ''
  if (!rows.some(row => row.agentId === targetAgentId.value)) targetAgentId.value = ''
  if (!rows.some(row => row.agentId === memberAgentId.value)) { memberAgentId.value = ''; makeCoordinatorOnAdd.value = false }
})

function agentLabel(agentId: string | undefined): string {
  if (agentId === undefined || agentId === '') return 'unknown'
  const agent = agents.value.find(item => item.id === agentId)
  return agent?.displayName ?? agentId
}

function agentReference(agentId: string | undefined): string {
  return agentReferenceForId(agentId, agents.value)
}

function agentFor(agentId: string): AgentInstanceView | undefined {
  return agents.value.find(item => item.id === agentId)
}

function roleLabel(agentId: string): string {
  if (activeCoordinatorId.value === agentId) return 'Coordinator'
  const agent = agents.value.find(item => item.id === agentId)
  return agent !== undefined && coordinatorEligible(agent) ? 'Worker（可晋升）' : 'Worker-only'
}

function topicLabel(topicId: string | undefined): string {
  if (topicId === undefined || topicId === '') return '未关联 Topic'
  const topic = topics.value.find(item => item.id === topicId)
  return topic === undefined ? topicId : `${topic.title} · ${topic.id}`
}

function federationPeerId(link: TeamFederationLinkView): string {
  return link.sourceGroupId === selectedId.value ? link.targetGroupId : link.sourceGroupId
}

function federationPeerName(link: TeamFederationLinkView): string {
  const peerId = federationPeerId(link)
  return teams.value.find(team => team.id === peerId)?.name ?? peerId
}

function federationDirection(link: TeamFederationLinkView): 'outbound' | 'inbound' {
  return link.sourceGroupId === selectedId.value ? 'outbound' : 'inbound'
}

function formatTime(value: number): string {
  return new Date(value).toLocaleString()
}

function handleMessageRetried(): void {
  notice.value = '消息已重新入队，等待 CommunicationDeliveryWorker 投递。'
  void refreshSelected()
}

function auditLabel(event: AgentGroupAuditEventView): string {
  if (event.type === 'team_tool.invoked') return `MCP tool 调用：${event.toolName ?? 'unknown'}`
  if (event.type === 'team_tool.failed') return `MCP tool 失败：${event.toolName ?? 'unknown'}`
  if (event.type === 'agent_group.member_added') return `成员加入：${agentLabel(event.agentId)}`
  if (event.type === 'agent_group.member_removed') return `成员移出：${agentLabel(event.agentId)}`
  if (event.type === 'agent_group.shared_folders_pending_rebind') {
    const pending = (event.pending ?? []).map(item =>
      `${agentLabel(item.agentId)} (${item.status}${item.reason === undefined ? '' : `: ${item.reason}`})`).join('，')
    return `shared folder 待重绑${pending === '' ? '' : `：${pending}`}`
  }
  if (event.type === 'agent_group.shared_folders_sync_failed') {
    return `shared folder 同步失败${event.error === undefined ? '' : `：${event.error}`}`
  }
  const fields = event.changedFields?.join(', ') ?? ''
  if (event.changedFields?.includes('coordinatorAgentId')) return 'Team Coordinator 已变更'
  if (event.changedFields?.includes('archived')) return `TeamGroup 已归档${event.reason ? `：${event.reason}` : ''}`
  if (event.changedFields?.includes('restored')) return 'TeamGroup 已恢复'
  if (event.changedFields?.includes('created')) return 'TeamGroup 已创建'
  return `TeamGroup 配置变更${fields === '' ? '' : `：${fields}`}`
}

async function refreshTeams(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [groupRows, agentRows, topicRows, linkRows, deferred, metrics] = await Promise.all([
      loadAgentGroups(), loadAgentRegistry(), loadTopics(), loadTeamFederationLinks(), loadDeferredCommunicationStatus(), loadCommunicationMetrics(5),
    ])
    teams.value = groupRows.filter(group => group.kind === 'team')
    agents.value = agentRows
    topics.value = topicRows
    federationLinks.value = linkRows
    deferredStatus.value = deferred
    communicationMetrics.value = metrics
    if (selectedId.value === '' || !teams.value.some(team => team.id === selectedId.value)) {
      selectedId.value = teams.value[0]?.id ?? ''
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

async function selectTeam(teamId: string): Promise<void> {
  selectedId.value = teamId
  await refreshSelected()
}

interface TeamPaginationSnapshot {
  readonly messagesHasMore: boolean
  readonly messagesNextOffset: number | null
  readonly auditHasMore: boolean
  readonly auditNextCursor: string | null
  readonly teamTasksHasMore: boolean
  readonly teamTasksNextOffset: number | null
}

function captureTeamPagination(): TeamPaginationSnapshot {
  return {
    messagesHasMore: messagesHasMore.value,
    messagesNextOffset: messagesNextOffset.value,
    auditHasMore: auditHasMore.value,
    auditNextCursor: auditNextCursor.value,
    teamTasksHasMore: teamTasksHasMore.value,
    teamTasksNextOffset: teamTasksNextOffset.value,
  }
}

function restoreTeamPagination(snapshot: TeamPaginationSnapshot): void {
  messagesHasMore.value = snapshot.messagesHasMore
  messagesNextOffset.value = snapshot.messagesNextOffset
  auditHasMore.value = snapshot.auditHasMore
  auditNextCursor.value = snapshot.auditNextCursor
  teamTasksHasMore.value = snapshot.teamTasksHasMore
  teamTasksNextOffset.value = snapshot.teamTasksNextOffset
}

function clearSelectedTeamData(): void {
  members.value = []
  messages.value = []
  audit.value = []
  teamTasks.value = []
  groupModelCatalogs.value = []
  groupModelSelection.value = ''
}

function resetTeamPagination(): void {
  // Invalidate any in-flight load-more request from the previous Team or
  // filter so it cannot mutate the new list or clear the new request's busy
  // flag when it eventually settles.
  messagesLoadMoreVersion += 1
  auditLoadMoreVersion += 1
  teamTasksLoadMoreVersion += 1
  messagesLoadingMore.value = false
  auditLoadingMore.value = false
  teamTasksLoadingMore.value = false
  messagesHasMore.value = false
  messagesNextOffset.value = null
  auditHasMore.value = false
  auditNextCursor.value = null
  teamTasksHasMore.value = false
  teamTasksNextOffset.value = null
}

function messageQuery(offset: number) {
  return {
    recipientGroupId: selectedId.value,
    limit: TEAM_MESSAGES_PAGE_SIZE,
    offset,
    ...(messageStateFilter.value === '' ? {} : { state: messageStateFilter.value }),
  }
}

async function refreshSelected(): Promise<void> {
  const requestVersion = ++teamSelectionVersion
  const generation = ++teamDataGeneration
  const teamId = selectedId.value
  const teamChanged = teamId !== loadedTeamId
  const previousPagination = captureTeamPagination()
  resetTeamPagination()
  error.value = ''
  if (teamId === '') {
    loadedTeamId = ''
    clearSelectedTeamData()
    loading.value = false
    return
  }
  if (teamChanged) clearSelectedTeamData()
  loading.value = true
  try {
    const [memberRows, messagePage, auditPage, taskRows, modelRows] = await Promise.all([
      loadAgentGroupMembers(teamId),
      loadCommunicationPage(messageQuery(0)),
      loadAgentGroupAuditPage(teamId, { limit: TEAM_AUDIT_PAGE_SIZE }),
      // Server-side teamGroupId filtering avoids scanning an unrelated Topic's
      // task history; the extra row detects whether another page exists.
      loadTasks({ teamGroupId: teamId, limit: TEAM_TASKS_PAGE_SIZE + 1, offset: 0 }),
      loadGroupAgentModels(teamId),
    ])
    if (requestVersion !== teamSelectionVersion || generation !== teamDataGeneration || selectedId.value !== teamId) return
    loadedTeamId = teamId
    members.value = memberRows
    groupModelCatalogs.value = modelRows
    if (!groupModelOptions.value.some(option => option.key === groupModelSelection.value)) {
      groupModelSelection.value = groupModelOptions.value[0]?.key ?? ''
    }
    messages.value = messagePage.messages
    messagesHasMore.value = messagePage.hasMore
    messagesNextOffset.value = messagePage.nextOffset
    audit.value = auditPage.events
    auditHasMore.value = auditPage.hasMore
    auditNextCursor.value = auditPage.nextCursor
    const ownTasks = taskRows.filter(task => task.teamGroupId === teamId)
    teamTasks.value = ownTasks.slice(0, TEAM_TASKS_PAGE_SIZE)
    teamTasksHasMore.value = ownTasks.length > TEAM_TASKS_PAGE_SIZE
    teamTasksNextOffset.value = teamTasksHasMore.value ? TEAM_TASKS_PAGE_SIZE : null
  } catch (cause) {
    if (requestVersion !== teamSelectionVersion || selectedId.value !== teamId) return
    // On a failed refresh of the same Team keep the previous rows and their
    // pagination bounds usable; on a Team switch stale rows were already
    // cleared so a failed load cannot masquerade as the new Team's data.
    if (!teamChanged) restoreTeamPagination(previousPagination)
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (requestVersion === teamSelectionVersion) loading.value = false
  }
}

async function loadMoreMessages(): Promise<void> {
  if (selectedId.value === '' || messagesLoadingMore.value || loading.value || !messagesHasMore.value) return
  const teamId = selectedId.value
  const generation = teamDataGeneration
  const loadVersion = ++messagesLoadMoreVersion
  const offset = messagesNextOffset.value ?? messages.value.length
  messagesLoadingMore.value = true
  error.value = ''
  try {
    const page = await loadCommunicationPage(messageQuery(offset))
    if (loadVersion !== messagesLoadMoreVersion || selectedId.value !== teamId || generation !== teamDataGeneration) return
    const seen = new Set(messages.value.map(message => message.id))
    const older = page.messages.filter(message => !seen.has(message.id))
    messages.value = [...messages.value, ...older].sort((left, right) => right.createdAt - left.createdAt)
    messagesHasMore.value = page.hasMore
    messagesNextOffset.value = page.nextOffset
  } catch (cause) {
    if (loadVersion === messagesLoadMoreVersion && selectedId.value === teamId && generation === teamDataGeneration) {
      error.value = cause instanceof Error ? cause.message : String(cause)
    }
  } finally {
    if (loadVersion === messagesLoadMoreVersion) messagesLoadingMore.value = false
  }
}

async function loadMoreAudit(): Promise<void> {
  if (selectedId.value === '' || auditLoadingMore.value || loading.value || !auditHasMore.value) return
  const teamId = selectedId.value
  const generation = teamDataGeneration
  const loadVersion = ++auditLoadMoreVersion
  auditLoadingMore.value = true
  error.value = ''
  try {
    const page = await loadAgentGroupAuditPage(teamId, {
      limit: TEAM_AUDIT_PAGE_SIZE,
      ...(auditNextCursor.value === null ? {} : { cursor: auditNextCursor.value }),
    })
    if (loadVersion !== auditLoadMoreVersion || selectedId.value !== teamId || generation !== teamDataGeneration) return
    const seen = new Set(audit.value.map(event => event.eventId))
    audit.value = [...audit.value, ...page.events.filter(event => !seen.has(event.eventId))]
    auditHasMore.value = page.hasMore
    auditNextCursor.value = page.nextCursor
  } catch (cause) {
    if (loadVersion === auditLoadMoreVersion && selectedId.value === teamId && generation === teamDataGeneration) {
      error.value = cause instanceof Error ? cause.message : String(cause)
    }
  } finally {
    if (loadVersion === auditLoadMoreVersion) auditLoadingMore.value = false
  }
}

async function loadMoreTeamTasks(): Promise<void> {
  if (selectedId.value === '' || teamTasksLoadingMore.value || loading.value || !teamTasksHasMore.value) return
  const teamId = selectedId.value
  const generation = teamDataGeneration
  const loadVersion = ++teamTasksLoadMoreVersion
  const offset = teamTasksNextOffset.value ?? teamTasks.value.length
  teamTasksLoadingMore.value = true
  error.value = ''
  try {
    const rows = await loadTasks({ teamGroupId: teamId, limit: TEAM_TASKS_PAGE_SIZE + 1, offset })
    if (loadVersion !== teamTasksLoadMoreVersion || selectedId.value !== teamId || generation !== teamDataGeneration) return
    const ownRows = rows.filter(task => task.teamGroupId === teamId)
    const pageRows = ownRows.slice(0, TEAM_TASKS_PAGE_SIZE)
    const seen = new Set(teamTasks.value.map(task => task.taskId))
    teamTasks.value = [...teamTasks.value, ...pageRows.filter(task => !seen.has(task.taskId))]
      .sort((left, right) => right.createdAt - left.createdAt)
    teamTasksHasMore.value = ownRows.length > TEAM_TASKS_PAGE_SIZE
    teamTasksNextOffset.value = teamTasksHasMore.value ? offset + pageRows.length : null
  } catch (cause) {
    if (loadVersion === teamTasksLoadMoreVersion && selectedId.value === teamId && generation === teamDataGeneration) {
      error.value = cause instanceof Error ? cause.message : String(cause)
    }
  } finally {
    if (loadVersion === teamTasksLoadMoreVersion) teamTasksLoadingMore.value = false
  }
}

async function createTeam(): Promise<void> {
  if (teamName.value.trim() === '') return
  error.value = ''
  notice.value = ''
  try {
    const group = await createAgentGroup({
      name: teamName.value.trim(),
      ...(teamDescription.value.trim() === '' ? {} : { description: teamDescription.value.trim() }),
      kind: 'team',
      scope: teamScope.value === 'tenant'
        ? { kind: 'tenant', tenantId: teamTenantId.value.trim() }
        : { kind: 'owner' },
      visibility: 'private',
      capabilities: ['coordination.notice', 'coordination.request', 'coordination.response'],
      ...(teamTopicId.value === '' ? {} : { topicId: teamTopicId.value }),
    })
    teamName.value = ''
    teamDescription.value = ''
    teamTenantId.value = ''
    teamTopicId.value = ''
    await refreshTeams()
    await selectTeam(group.id)
    notice.value = `TeamGroup ${group.name} 已创建。`
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function setCoordinator(agentId: string): Promise<void> {
  if (leadBusy.value !== '' || selectedId.value === '') return
  leadBusy.value = `set-${agentId}`
  error.value = ''
  notice.value = ''
  try {
    await setAgentGroupCoordinator(selectedId.value, { agentId })
    notice.value = `${agentLabel(agentId)} 已成为当前 TeamGroup Coordinator。`
    await refreshTeams()
    await refreshSelected()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    leadBusy.value = ''
  }
}

async function clearCoordinator(): Promise<void> {
  if (activeCoordinatorId.value === undefined || leadBusy.value !== '') return
  leadBusy.value = 'clear'
  error.value = ''
  notice.value = ''
  try {
    await clearAgentGroupCoordinator(selectedId.value)
    notice.value = 'TeamGroup Coordinator 已撤销。'
    await refreshTeams()
    await refreshSelected()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    leadBusy.value = ''
  }
}

function catalogForAgent(agentId: string): AgentModelCatalogView | undefined {
  return groupModelCatalogs.value.find(catalog => catalog.agentId === agentId)
}

function modelKey(model: { readonly routeId?: string; readonly providerId: string; readonly modelId: string }): string {
  return `${model.routeId ?? ''}/${model.providerId}/${model.modelId}`
}

function selectedModelFromKey(key: string) {
  const option = groupModelOptions.value.find(item => item.key === key)
  return option?.model
}

function agentModelKey(agentId: string): string {
  const current = catalogForAgent(agentId)?.current
  return current === undefined ? '' : modelKey(current)
}

async function applyAgentModel(agentId: string, key: string): Promise<void> {
  const model = selectedModelFromKey(key)
  if (model === undefined || groupModelBusy.value !== '') return
  groupModelBusy.value = `agent-${agentId}`
  error.value = ''
  notice.value = ''
  try {
    const result = await setGroupAgentModels(selectedId.value, {
      items: [{ agentId, model }],
    })
    const failure = result.results.find(item => !item.ok)
    if (failure !== undefined) throw new Error(failure.error?.message ?? `模型更新失败：${failure.agentId}`)
    notice.value = `${agentLabel(agentId)} 的模型已更新。`
    groupModelCatalogs.value = await loadGroupAgentModels(selectedId.value)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    groupModelBusy.value = ''
  }
}

async function applyModelToGroup(): Promise<void> {
  const model = selectedModelFromKey(groupModelSelection.value)
  if (model === undefined || groupModelBusy.value !== '') return
  groupModelBusy.value = 'group'
  error.value = ''
  notice.value = ''
  try {
    const items = groupModelCatalogs.value
      .filter(catalog => catalog.models.some(option => modelKey(option) === groupModelSelection.value))
      .map(catalog => ({ agentId: catalog.agentId, model }))
    if (items.length === 0) throw new Error('没有 Agent 支持所选模型。')
    const result = await setGroupAgentModels(selectedId.value, { items })
    const success = result.results.filter(item => item.ok).length
    const failed = result.results.filter(item => !item.ok)
    notice.value = `已应用模型到 ${success} 个 Agent${failed.length === 0 ? '' : `；${failed.length} 个失败：${failed.map(item => item.agentId).join(', ')}`}。`
    groupModelCatalogs.value = await loadGroupAgentModels(selectedId.value)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    groupModelBusy.value = ''
  }
}

async function addMember(): Promise<void> {
  if (selectedId.value === '' || memberAgentId.value === '') return
  memberBusy.value = 'add'
  error.value = ''
  notice.value = ''
  try {
    const makeCoordinator = makeCoordinatorOnAdd.value && canMakeCoordinatorOnAdd.value
    await addAgentGroupMember(selectedId.value, {
      agentId: memberAgentId.value,
      ...(makeCoordinator ? { makeCoordinator: true } : {}),
    })
    memberAgentId.value = ''
    makeCoordinatorOnAdd.value = false
    await refreshTeams()
    await refreshSelected()
    notice.value = makeCoordinator
      ? '成员已加入 TeamGroup 并设为 Coordinator。'
      : '成员已加入 TeamGroup。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    memberBusy.value = ''
  }
}

async function removeMember(agentId: string): Promise<void> {
  if (selectedId.value === '') return
  memberBusy.value = `remove-${agentId}`
  error.value = ''
  notice.value = ''
  try {
    await removeAgentGroupMember(selectedId.value, agentId)
    await refreshSelected()
    notice.value = '成员已移出 TeamGroup。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    memberBusy.value = ''
  }
}

async function handleTeamAgentCreated(payload: { readonly agentId: string; readonly coordinatorAgentId?: string }): Promise<void> {
  await refreshTeams()
  await refreshSelected()
  teamTab.value = 'members'
  notice.value = payload.coordinatorAgentId === undefined
    ? `Agent ${agentLabel(payload.agentId)} 已创建并加入 Team；当前 Team 尚无 Coordinator。`
    : `Agent ${agentLabel(payload.agentId)} 已创建并设为当前 Team Coordinator。`
}

async function createFederation(): Promise<void> {
  if (selectedId.value === '' || federationTargetId.value === '') return
  federationBusy.value = 'create'
  error.value = ''
  notice.value = ''
  try {
    await createTeamFederationLink({
      sourceGroupId: selectedId.value,
      targetGroupId: federationTargetId.value,
      allowedKinds: ['coordination.request', 'coordination.response', 'coordination.notice'],
    })
    federationTargetId.value = ''
    await refreshTeams()
    notice.value = 'Team federation link 已创建。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    federationBusy.value = ''
  }
}

async function revokeFederation(linkId: string): Promise<void> {
  federationBusy.value = linkId
  error.value = ''
  notice.value = ''
  try {
    await revokeTeamFederationLink(linkId)
    await refreshTeams()
    notice.value = 'Team federation link 已撤销。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    federationBusy.value = ''
  }
}

async function archiveTeam(): Promise<void> {
  if (selectedId.value === '' || !teamActive.value) return
  if (!window.confirm('归档后 TeamGroup 将停用并停止接收 coordination，确认继续？')) return
  lifecycleBusy.value = true
  error.value = ''
  notice.value = ''
  try {
    const group = await archiveAgentGroup(selectedId.value, {
      ...(archiveReason.value.trim() === '' ? {} : { reason: archiveReason.value.trim() }),
    })
    archiveReason.value = ''
    teams.value = teams.value.map(item => item.id === group.id ? group : item)
    await refreshSelected()
    notice.value = 'TeamGroup 已归档并停用。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    lifecycleBusy.value = false
  }
}

async function restoreTeam(): Promise<void> {
  if (selectedId.value === '') return
  lifecycleBusy.value = true
  error.value = ''
  notice.value = ''
  try {
    const group = await restoreAgentGroup(selectedId.value)
    teams.value = teams.value.map(item => item.id === group.id ? group : item)
    await refreshSelected()
    notice.value = 'TeamGroup 已恢复。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    lifecycleBusy.value = false
  }
}

async function updateTeamTopic(): Promise<void> {
  if (selectedId.value === '' || !teamActive.value) return
  topicBusy.value = true
  error.value = ''
  notice.value = ''
  try {
    const group = await updateAgentGroup(selectedId.value, {
      topicId: editTopicId.value === '' ? null : editTopicId.value,
    })
    teams.value = teams.value.map(item => item.id === group.id ? group : item)
    notice.value = group.topicId === undefined ? '已清除 TeamGroup Topic 关联。' : 'TeamGroup Topic 关联已更新。'
    await refreshSelected()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    topicBusy.value = false
  }
}

async function send(): Promise<void> {
  if (!canSend.value || selectedId.value === '') return
  sendBusy.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await sendCoordination({
      requestId: crypto.randomUUID(),
      senderAgentId: senderAgentId.value,
      groupId: selectedId.value,
      target: targetKind.value === 'group'
        ? { kind: 'group', groupId: selectedId.value }
        : { kind: 'agent', agentId: targetAgentId.value },
      kind: coordinationKind.value,
      text: coordinationText.value.trim(),
      priority: priority.value,
      ...(selectedTeam.value?.topicId === undefined ? {} : { topicId: selectedTeam.value.topicId }),
    })
    coordinationText.value = ''
    const skipped = result.skipped.length === 0
      ? ''
      : `；跳过 ${String(result.skipped.length)} 个无 session 成员`
    notice.value = `已投递 ${String(result.messages.length)} 条协调消息${skipped}。`
    await refreshSelected()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sendBusy.value = false
  }
}

onMounted(async () => {
  await refreshTeams()
  await refreshSelected()
})
</script>

<template>
  <section class="teams-page">
    <div class="team-shell">
      <aside class="card team-list">
        <div class="team-list-head">
          <div>
            <h2>TeamGroups</h2>
            <p class="muted small-note">同一 Group 内 Secretary / Worker 协作通信</p>
          </div>
          <button class="secondary" :disabled="loading" @click="refreshTeams">刷新</button>
        </div>
        <button
          v-for="team in teams"
          :key="team.id"
          :class="['team-list-item', { active: team.id === selectedId }]"
          @click="selectTeam(team.id)"
        >
          <strong>{{ team.name }}</strong>
          <span>
            {{ team.scope.kind === 'tenant' ? `tenant: ${team.scope.tenantId}` : 'owner' }}
            · {{ team.capabilities.length }} capabilities
            <template v-if="team.archivedAt !== undefined"> · archived</template>
            <template v-else-if="!team.enabled"> · disabled</template>
          </span>
        </button>
        <p v-if="teams.length === 0" class="muted">还没有 TeamGroup。</p>

        <form class="team-create" @submit.prevent="createTeam">
          <h3>新建 TeamGroup</h3>
          <input v-model="teamName" placeholder="例如 Project Alpha" />
          <input v-model="teamDescription" placeholder="描述（可选）" />
          <select v-model="teamScope">
            <option value="owner">Owner scope</option>
            <option value="tenant">Tenant scope</option>
          </select>
          <input v-if="teamScope === 'tenant'" v-model="teamTenantId" placeholder="tenantId" />
          <select v-model="teamTopicId">
            <option value="">不关联 Topic</option>
            <option v-for="topic in activeTopics" :key="topic.id" :value="topic.id">
              {{ topic.title }} · {{ topic.id }}
            </option>
          </select>
          <button class="primary" :disabled="teamName.trim() === ''">创建 TeamGroup</button>
        </form>
      </aside>

      <div class="team-body">
        <p v-if="error" class="error-text">{{ error }}</p>
        <p v-if="notice" class="success-text">{{ notice }}</p>

        <div v-if="deferredStatus" class="deferred-status">
          <strong>Deferred delivery</strong>
          <span class="pill pill-muted">{{ deferredStatus.state }}</span>
          <span class="muted small-note">
            waiting {{ deferredStatus.waitingCount }}
            · activated {{ deferredStatus.activatedTotal }}
            · expired {{ deferredStatus.expiredTotal }}
            <template v-if="deferredStatus.lastError"> · error: {{ deferredStatus.lastError }}</template>
          </span>
          <button class="secondary small" :disabled="loading" @click="refreshTeams">刷新状态</button>
        </div>

        <div v-if="communicationMetrics" class="deferred-status">
          <strong>通信 / token 观测</strong>
          <span class="pill pill-muted">{{ communicationMetrics.scannedMessages }} messages</span>
          <span class="muted small-note">
            {{ communicationMetrics.totals.totalTokens }} tokens
            · batches {{ communicationMetrics.delivery?.batchesDelivered ?? 0 }}
            · turns {{ communicationMetrics.delivery?.mailboxTurns ?? 0 }}
            · passive {{ communicationMetrics.delivery?.passiveMessagesStored ?? 0 }}
            · dup suppressed {{ communicationMetrics.delivery?.duplicateReportsSuppressed ?? 0 }}
            · control {{ communicationMetrics.delivery?.controlMessagesDelivered ?? 0 }}
            · waits {{ communicationMetrics.waits?.active ?? 0 }} active / {{ communicationMetrics.waits?.resolved ?? 0 }} resolved
            <template v-if="communicationMetrics.waits?.expired"> · expired {{ communicationMetrics.waits.expired }}</template>
            <template v-if="communicationMetrics.totals.taskReports"> · reports {{ communicationMetrics.totals.taskReports }}</template>
          </span>
          <span v-if="communicationMetrics.topTasks[0]" class="muted small-note">
            top task: {{ communicationMetrics.topTasks[0].taskId }} ({{ communicationMetrics.topTasks[0].messages }} msgs / {{ communicationMetrics.topTasks[0].totalTokens }} tok)
          </span>
          <span v-if="communicationMetrics.topThreads[0]" class="muted small-note">
            top thread: {{ communicationMetrics.topThreads[0].threadId }} ({{ communicationMetrics.topThreads[0].messages }} msgs)
          </span>
          <button class="secondary small" :disabled="loading" @click="refreshTeams">刷新观测</button>
        </div>

        <template v-if="selectedTeam">
          <nav class="team-tabs" aria-label="Team workspace sections">
            <button :class="teamTab === 'overview' ? 'primary' : 'secondary'" @click="teamTab = 'overview'">概览</button>
            <button :class="teamTab === 'members' ? 'primary' : 'secondary'" @click="teamTab = 'members'">成员</button>
            <button :class="teamTab === 'capabilities' ? 'primary' : 'secondary'" @click="teamTab = 'capabilities'">能力</button>
            <button :class="teamTab === 'authorizations' ? 'primary' : 'secondary'" @click="teamTab = 'authorizations'">授权</button>
            <button :class="teamTab === 'tasks' ? 'primary' : 'secondary'" @click="teamTab = 'tasks'">任务</button>
            <button :class="teamTab === 'messages' ? 'primary' : 'secondary'" @click="teamTab = 'messages'">消息</button>
            <button :class="teamTab === 'audit' ? 'primary' : 'secondary'" @click="teamTab = 'audit'">审计</button>
          </nav>

          <article v-if="teamTab === 'overview'" class="card">
            <div class="team-head">
              <div>
                <h2>{{ selectedTeam.name }}</h2>
                <p class="muted">{{ selectedTeam.description || '无描述' }}</p>
              </div>
              <span :class="['pill', teamActive ? 'succeeded' : 'pill-muted']">
                {{ selectedTeam.archivedAt !== undefined ? 'archived' : selectedTeam.enabled ? 'active' : 'disabled' }}
              </span>
            </div>

            <div v-if="coordinatorIssue" class="coordinator-warning">
              <div>
                <strong>Team 尚未就绪</strong>
                <p>{{ coordinatorIssue }}</p>
              </div>
              <button class="primary" @click="teamTab = 'members'">
                {{ activeCoordinatorId === undefined ? '创建 / 指定 Coordinator' : '检查 Coordinator 成员' }}
              </button>
            </div>

            <div class="team-lifecycle">
              <template v-if="selectedTeam.archivedAt !== undefined || !selectedTeam.enabled">
                <span class="muted small-note">
                  <template v-if="selectedTeam.archivedAt !== undefined">
                    归档于 {{ formatTime(selectedTeam.archivedAt) }}<template v-if="selectedTeam.archiveReason">：{{ selectedTeam.archiveReason }}</template>
                  </template>
                  <template v-else>TeamGroup 当前已停用。</template>
                </span>
                <button class="secondary" :disabled="lifecycleBusy" @click="restoreTeam">
                  {{ selectedTeam.archivedAt !== undefined ? '恢复 TeamGroup' : '启用 TeamGroup' }}
                </button>
              </template>
              <template v-else>
                <input v-model="archiveReason" placeholder="归档原因（可选）" />
                <button class="danger" :disabled="lifecycleBusy || !teamActive" @click="archiveTeam">归档并停用</button>
              </template>
            </div>

            <div class="topic-link">
              <label>
                关联 Topic
                <select v-model="editTopicId" :disabled="!teamActive || topicBusy" @change="updateTeamTopic">
                  <option value="">不关联 Topic</option>
                  <option v-for="topic in activeTopics" :key="topic.id" :value="topic.id">
                    {{ topic.title }} · {{ topic.id }}
                  </option>
                </select>
              </label>
              <span class="muted small-note">
                当前：{{ topicLabel(selectedTeam.topicId) }}。关联后 coordination 默认使用该 Topic 的 Agent session。
              </span>
            </div>

            <div class="federation-panel">
              <div class="team-head">
                <div>
                  <h3>跨 Team 联邦</h3>
                  <p class="muted small-note">仅允许 Secretary↔Secretary；不开放 Worker 跨 Team，也不自动转发 Task。</p>
                </div>
              </div>
              <div class="inline-form">
                <select v-model="federationTargetId" :disabled="!teamActive || federationBusy !== ''">
                  <option value="">选择目标 TeamGroup</option>
                  <option v-for="team in federationTargetTeams" :key="team.id" :value="team.id">{{ team.name }}</option>
                </select>
                <button class="secondary" :disabled="!teamActive || federationTargetId === '' || federationBusy !== ''" @click="createFederation">
                  创建有向 federation link
                </button>
              </div>
              <div v-if="selectedFederationLinks.length === 0" class="muted small-note">暂无 federation link。</div>
              <ul v-else class="federation-list">
                <li v-for="link in selectedFederationLinks" :key="link.id">
                  <div>
                    <strong>{{ federationDirection(link) === 'outbound' ? '→' : '←' }} {{ federationPeerName(link) }}</strong>
                    <span class="muted small-note"> · {{ federationDirection(link) }} · {{ link.enabled ? 'enabled' : 'disabled' }}</span>
                  </div>
                  <small class="muted">{{ link.allowedKinds.join(', ') }}</small>
                  <button v-if="link.enabled" class="secondary small" :disabled="federationBusy !== ''" @click="revokeFederation(link.id)">
                    撤销
                  </button>
                </li>
              </ul>
            </div>

            <div class="team-overview-grid">
              <div><span>状态</span><b>{{ teamActive ? 'active' : 'disabled/archived' }}</b></div>
              <div><span>成员</span><b>{{ members.length }}</b></div>
              <div><span>Coordinator</span><b>{{ activeCoordinatorId === undefined ? '未设置（未就绪）' : agentReference(activeCoordinatorId) }}</b></div>
              <div><span>Topic</span><b>{{ selectedTeam.topicId ?? '未关联' }}</b></div>
              <div><span>Federation</span><b>{{ selectedFederationLinks.length }}</b></div>
              <div><span>Team Tasks</span><b>{{ teamTasks.length }}{{ teamTasksHasMore ? '+' : '' }}</b></div>
            </div>
          </article>

          <article v-if="teamTab === 'members'" class="card">
            <div class="team-head">
              <div>
                <h3>Agents（{{ members.length }}）</h3>
                <p class="muted small-note">
                  Team Coordinator 是团队级唯一授权，只决定谁可以协调团队成员；它不等同于某个 Gateway Connector 的消息入口 Agent。
                  切换后会立即更新权限并标记旧 Team 协作会话失效，下一次任务或消息投递自动开启新会话；存在活跃任务或 turn 时阻止切换。
                </p>
              </div>
              <span :class="['pill', activeCoordinatorId !== undefined && !coordinatorIssue ? 'succeeded' : 'warn']">
                {{ activeCoordinatorId === undefined ? '缺少 Coordinator' : coordinatorIssue ? 'Coordinator 异常' : 'Coordinator 就绪' }}
              </span>
            </div>
            <div v-if="coordinatorIssue" class="coordinator-warning">
              <div>
                <strong>需要处理 Coordinator</strong>
                <p>{{ coordinatorIssue }}</p>
              </div>
            </div>
            <p v-if="members.length === 0" class="muted">
              这个 Team 还没有 Agent。使用下方“快速创建 Sandbox Agent”创建首个成员；若选择 Coordinator-capable，它会默认成为当前 Coordinator。
            </p>

            <TeamAgentCreatePanel
              :key="selectedId"
              :group-id="selectedId"
              :is-first-agent="members.length === 0"
              :has-coordinator="activeCoordinatorId !== undefined"
              @created="handleTeamAgentCreated"
            />

            <div class="member-grid">
              <div v-for="member in members" :key="member.agentId" class="member-card">
                <div>
                  <strong>{{ agentLabel(member.agentId) }}</strong>
                  <span class="pill pill-muted">{{ roleLabel(member.agentId) }}</span>
                  <span :class="['pill', agentFor(member.agentId)?.health === 'healthy' ? 'succeeded' : 'failed']">
                    {{ agentFor(member.agentId)?.health ?? 'missing' }}
                  </span>
                </div>
                <small class="muted">Agent ID <code>{{ member.agentId }}</code></small>
                <small v-if="agentFor(member.agentId)?.sandboxName" class="muted">sandbox {{ agentFor(member.agentId)?.sandboxName }}</small>
                <button
                  class="secondary small"
                  :disabled="memberBusy !== '' || leadBusy !== '' || activeCoordinatorId === member.agentId || !coordinatorEligibleIds.has(member.agentId)"
                  @click="setCoordinator(member.agentId)"
                >
                  {{ activeCoordinatorId === member.agentId ? '当前 Coordinator' : coordinatorEligibleIds.has(member.agentId) ? '设为 Coordinator' : '无协调能力' }}
                </button>
                <button class="secondary small" :disabled="memberBusy !== ''" @click="removeMember(member.agentId)">移出</button>
              </div>
            </div>

            <div class="existing-agent-add">
              <h4>添加已有 Agent（高级）</h4>
              <p class="muted small-note">
                从 Agents 注册表选择已存在的 Agent。一个 Agent 最多属于一个 TeamGroup；如需完全自定义 sandbox，请到 Sandboxes 页面创建后再回到这里添加。
              </p>
              <div class="inline-form">
                <select v-model="memberAgentId" :disabled="memberBusy !== ''">
                  <option value="">选择 Agent</option>
                  <option v-for="agent in availableAgents" :key="agent.id" :value="agent.id">
                    {{ agentOptionLabel(agent) }} · {{ agent.runtime }} · {{ agent.health }}
                  </option>
                </select>
                <label v-if="activeCoordinatorId === undefined" class="check-row">
                  <input v-model="makeCoordinatorOnAdd" type="checkbox" :disabled="!canMakeCoordinatorOnAdd || memberBusy !== ''" />
                  加入后设为 Coordinator
                </label>
                <button class="secondary" :disabled="memberAgentId === '' || memberBusy !== ''" @click="addMember">
                  加入 TeamGroup
                </button>
                <button v-if="activeCoordinatorId" class="secondary danger" :disabled="leadBusy !== ''" @click="clearCoordinator">
                  撤销 Coordinator
                </button>
              </div>
            </div>

            <h3>Agent 模型 / Provider</h3>
            <p class="muted small-note">
              Group owner 可批量设置组内 Agent 的默认模型。模型列表来自各 Agent runtime；不支持该模型的 Agent 会逐项失败并保留原值。
            </p>
            <div class="inline-form">
              <select v-model="groupModelSelection">
                <option value="">选择模型</option>
                <option v-for="option in groupModelOptions" :key="option.key" :value="option.key">{{ option.label }}</option>
              </select>
              <button class="secondary" :disabled="groupModelSelection === '' || groupModelBusy !== ''" @click="applyModelToGroup">
                应用到支持该模型的全部 Agent
              </button>
            </div>
            <div class="support-table-wrap">
              <table class="support-table">
                <thead><tr><th>Agent</th><th>当前模型</th><th>设置</th></tr></thead>
                <tbody>
                  <tr v-for="catalog in groupModelCatalogs" :key="catalog.agentId">
                    <td>{{ agentLabel(catalog.agentId) }}<br /><code>{{ catalog.agentId }}</code></td>
                    <td><code>{{ catalog.current ? `${catalog.current.providerId}/${catalog.current.modelId}` : 'runtime default' }}</code></td>
                    <td>
                      <select :value="agentModelKey(catalog.agentId)" @change="applyAgentModel(catalog.agentId, ($event.target as HTMLSelectElement).value)">
                        <option value="">runtime default</option>
                        <option v-for="model in catalog.models" :key="modelKey(model)" :value="modelKey(model)">
                          {{ model.providerId }}/{{ model.modelId }}
                        </option>
                      </select>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </article>

          <TeamAuthorizationPanel v-if="teamTab === 'authorizations'" :team="selectedTeam" :members="members" :agents="agents" />

          <article v-if="teamTab === 'capabilities'" class="card">
            <div class="team-head">
              <div>
                <h3>Team 能力矩阵</h3>
                <p class="muted small-note">能力来自 runtime 探测，只读展示。没有 host-mediated Team MCP 的 runtime 不能成为 team coordinator。</p>
              </div>
              <button class="secondary" :disabled="loading" @click="refreshSelected">刷新能力</button>
            </div>
            <div class="capability-grid">
              <div v-for="agent in memberAgents" :key="agent.id" class="capability-card">
                <div class="team-head">
                  <div>
                    <strong>{{ agent.displayName }}</strong>
                    <small class="muted">{{ agent.id }} · {{ agent.capabilityProfile?.teamTools ?? 'no-profile' }} · {{ coordinatorEligible(agent) ? 'coordinator-capable' : 'worker-only' }}</small>
                  </div>
                  <span :class="['pill', agent.health === 'healthy' ? 'succeeded' : 'failed']">{{ agent.health }}</span>
                </div>
                <AgentCapabilityMatrix :profile="agent.capabilityProfile" />
              </div>
            </div>
          </article>

          <article v-if="teamTab === 'tasks'" class="card">
            <div class="team-head">
              <div>
                <h3>委派任务</h3>
                <p class="muted small-note">
                  按 teamGroupId 分页读取当前 TeamGroup 的 Task；delegation depth 第一版限制为 1。
                  已加载 {{ teamTasks.length }} 条。
                </p>
              </div>
              <button class="secondary" :disabled="loading" @click="refreshSelected">刷新任务</button>
            </div>
            <div v-if="teamTasks.length === 0" class="muted">暂无 TeamGroup 委派任务。</div>
            <ol v-else class="task-list">
              <li v-for="task in teamTasks" :key="task.taskId">
                <div class="message-head">
                  <strong>{{ task.excerpt }}</strong>
                  <span :class="['pill', task.status === 'failed' || task.status === 'cancelled' ? 'failed' : 'pill-muted']">{{ task.status }}</span>
                  <span class="muted small-note">{{ formatTime(task.createdAt) }}</span>
                </div>
                <small class="muted">
                  task {{ task.taskId }} · worker {{ agentReference(task.agentId) }}
                  · depth {{ task.delegationDepth ?? 0 }}
                  <template v-if="task.parentTaskId"> · parent {{ task.parentTaskId }}</template>
                </small>
              </li>
            </ol>
            <div v-if="teamTasksHasMore" class="job-actions">
              <button class="secondary" :disabled="teamTasksLoadingMore || loading" @click="loadMoreTeamTasks">
                {{ teamTasksLoadingMore ? '加载中…' : '加载更多任务' }}
              </button>
            </div>
          </article>

          <article v-if="teamTab === 'messages'" class="card">
            <h3>发送协作消息</h3>
            <p class="muted small-note">
              消息会落入接收 Agent 的持久 mailbox；接收方需要活跃 session，否则会被 skipped。
              同一 TeamGroup 不允许 Worker→Worker。
            </p>
            <div class="coordination-form">
              <label>
                Sender
                <select v-model="senderAgentId">
                  <option v-for="agent in memberAgents" :key="agent.id" :value="agent.id">
                    {{ agentOptionLabel(agent) }} · {{ roleLabel(agent.id) }}
                  </option>
                </select>
              </label>
              <label>
                Target
                <select v-model="targetKind">
                  <option value="group">整个 TeamGroup</option>
                  <option value="agent">指定 Agent</option>
                </select>
              </label>
              <label v-if="targetKind === 'agent'">
                Recipient
                <select v-model="targetAgentId">
                  <option value="">选择成员</option>
                  <option v-for="agent in targetAgents" :key="agent.id" :value="agent.id">
                    {{ agentOptionLabel(agent) }} · {{ roleLabel(agent.id) }}
                  </option>
                </select>
              </label>
              <label>
                Kind
                <select v-model="coordinationKind">
                  <option value="coordination.notice">coordination.notice</option>
                  <option value="coordination.request">coordination.request</option>
                  <option value="coordination.response">coordination.response</option>
                </select>
              </label>
              <label>
                Priority
                <select v-model="priority">
                  <option value="normal">normal</option>
                  <option value="high">high</option>
                  <option value="urgent">urgent</option>
                </select>
              </label>
              <textarea v-model="coordinationText" rows="4" placeholder="输入协作消息。任务分派和任务报告仍应走 Task/Report 流程。" />
              <button class="primary" :disabled="!canSend || sendBusy" @click="send">
                {{ sendBusy ? '发送中…' : '发送 coordination' }}
              </button>
            </div>
          </article>

          <TeamMessageTimeline
            v-model:state-filter="messageStateFilter"
            :messages="messages"
            :agents="agents"
            :loading="loading"
            :has-more="messagesHasMore"
            :loading-more="messagesLoadingMore"
            @refresh="refreshSelected"
            @load-more="loadMoreMessages"
            @retried="handleMessageRetried"
          />

          <article v-if="teamTab === 'audit'" class="card">
            <div class="team-head">
              <div>
                <h3>Group 审计</h3>
                <p class="muted small-note">
                  创建、成员变化、归档/恢复与配置变更按游标从新到旧分页读取；已加载 {{ audit.length }} 条。
                </p>
              </div>
              <button class="secondary" :disabled="loading" @click="refreshSelected">刷新审计</button>
            </div>
            <div v-if="audit.length === 0" class="muted">暂无审计事件。</div>
            <ol v-else class="audit-list">
              <li v-for="event in audit" :key="event.eventId">
                <div class="message-head">
                  <strong>{{ auditLabel(event) }}</strong>
                  <span class="muted small-note">{{ formatTime(event.occurredAt) }}</span>
                </div>
                <small class="muted">
                  {{ event.type }}<template v-if="event.actorId"> · by {{ event.actorId }}</template>
                  <template v-if="event.toolName"> · tool {{ event.toolName }}</template>
                  <template v-if="event.messageIds?.length"> · {{ event.messageIds.length }} message(s)</template>
                  <template v-if="event.taskIds?.length"> · {{ event.taskIds.length }} task(s)</template>
                </small>
                <p v-if="event.error" class="error-text small-note">{{ event.error }}</p>
              </li>
            </ol>
            <div v-if="auditHasMore" class="job-actions">
              <button class="secondary" :disabled="auditLoadingMore || loading" @click="loadMoreAudit">
                {{ auditLoadingMore ? '加载中…' : '加载更早审计' }}
              </button>
            </div>
          </article>
        </template>
        <article v-else class="card">
          <h2>选择或创建一个 TeamGroup</h2>
          <p class="muted">TeamGroup 用于同组 Secretary/Worker 协作；Task 调度仍使用 WorkerGroup 或指定 Agent。</p>
        </article>
      </div>
    </div>
  </section>
</template>

<style scoped>
.teams-page { display: block; }
.team-shell { display: grid; grid-template-columns: minmax(260px, 340px) minmax(0, 1fr); gap: 16px; align-items: start; }
.team-list { display: flex; flex-direction: column; gap: 10px; }
.team-list-head, .team-head, .inline-form, .message-head { display: flex; gap: 10px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
.team-list-item { display: flex; flex-direction: column; gap: 4px; text-align: left; padding: 12px; border: 1px solid #334155; border-radius: 10px; background: #0f172a; color: inherit; cursor: pointer; }
.team-list-item.active { border-color: #38bdf8; background: #0b2535; }
.team-list-item span { color: #94a3b8; font-size: 12px; }
.team-create { display: flex; flex-direction: column; gap: 8px; padding-top: 12px; border-top: 1px solid #334155; }
.team-body { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.team-tabs { display: flex; gap: 8px; flex-wrap: wrap; padding: 8px; border: 1px solid #334155; border-radius: 12px; background: #0f172a; position: sticky; top: 8px; z-index: 2; }
.team-overview-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-top: 12px; }
.team-overview-grid > div { display: flex; flex-direction: column; gap: 4px; padding: 10px; border: 1px solid #334155; border-radius: 10px; background: #0b1220; }
.team-overview-grid span { color: #94a3b8; font-size: 12px; }
.capability-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 12px; margin-top: 12px; }
.capability-card { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid #334155; border-radius: 12px; background: #0b1220; }
.deferred-status { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; padding: 10px 12px; border: 1px solid #334155; border-radius: 10px; background: #0f172a; }
.member-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; margin: 10px 0; }
.member-card { display: flex; flex-direction: column; gap: 6px; padding: 10px; border: 1px solid #334155; border-radius: 10px; }
.member-card > div { display: flex; gap: 8px; align-items: center; justify-content: space-between; }
.member-card code { overflow-wrap: anywhere; color: #94a3b8; font-size: 12px; }
.member-card .small { align-self: flex-start; }
.inline-form { justify-content: flex-start; margin-top: 10px; }
.coordination-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.coordination-form label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: #cbd5e1; }
.coordination-form textarea { grid-column: 1 / -1; width: 100%; min-width: 0; box-sizing: border-box; }
.coordination-form button { grid-column: 1 / -1; justify-self: start; }
.team-lifecycle { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 12px; padding: 10px; border: 1px solid #334155; border-radius: 10px; }
.team-lifecycle input { flex: 1 1 220px; min-width: 0; }
.topic-link { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 10px; padding: 10px; border: 1px solid #334155; border-radius: 10px; }
.topic-link label { display: flex; gap: 8px; align-items: center; }
.topic-link select { min-width: 0; width: 100%; }
.federation-panel { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; padding: 10px; border: 1px solid #334155; border-radius: 10px; }
.federation-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.federation-list li { display: flex; gap: 10px; align-items: center; justify-content: space-between; flex-wrap: wrap; padding: 8px; border: 1px solid #334155; border-radius: 8px; background: #0f172a; }
.task-list, .audit-list { list-style: none; padding: 0; margin: 12px 0 0; display: flex; flex-direction: column; gap: 10px; }
.task-list li, .audit-list li { padding: 10px; border: 1px solid #334155; border-radius: 10px; background: #0f172a; }
.coordinator-warning { display: flex; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; margin: 12px 0; padding: 12px; border: 1px solid #92400e; border-radius: 10px; background: #451a0333; }
.coordinator-warning p { margin: 4px 0 0; color: #fcd34d; font-size: 13px; }
.existing-agent-add { margin-top: 14px; padding-top: 12px; border-top: 1px dashed #334155; }
.existing-agent-add h4 { margin: 0 0 4px; }
@media (max-width: 1000px) {
  .team-shell { grid-template-columns: minmax(0, 1fr); }
  .coordination-form { grid-template-columns: minmax(0, 1fr); }
  .coordination-form textarea, .coordination-form button { grid-column: auto; }
}
</style>

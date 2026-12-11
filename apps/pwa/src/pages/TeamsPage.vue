<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { groupMessageThreads } from '../team-thread'
import type {
  AgentGroupAuditEventView,
  AgentGroupMemberView,
  AgentGroupView,
  AgentInstanceView,
  AgentModelCatalogView,
  CommunicationMessageDetailView,
  CommunicationMessageView,
  CoordinationKindView,
  DeferredCommunicationStatusView,
  GatewayTaskSnapshot,
  TeamFederationLinkView,
  TeamLeadGrantView,
  TopicSummaryView,
} from '@she/protocol'
import {
  addAgentGroupMember,
  archiveAgentGroup,
  createAgentGroup,
  createTeamFederationLink,
  createTeamLeadGrant,
  loadAgentGroupAudit,
  loadAgentGroupMembers,
  loadAgentGroups,
  loadAgentRegistry,
  loadCommunication,
  loadCommunications,
  loadDeferredCommunicationStatus,
  loadTasks,
  loadTeamFederationLinks,
  loadGroupAgentModels,
  loadTeamLeadGrants,
  loadTopics,
  removeAgentGroupMember,
  restoreAgentGroup,
  retryCommunication,
  revokeTeamFederationLink,
  revokeTeamLeadGrant,
  sendCoordination,
  setGroupAgentModels,
  updateAgentGroup,
} from '../api'

const teams = ref<readonly AgentGroupView[]>([])
const agents = ref<readonly AgentInstanceView[]>([])
const topics = ref<readonly TopicSummaryView[]>([])
const members = ref<readonly AgentGroupMemberView[]>([])
const messages = ref<readonly CommunicationMessageView[]>([])
const audit = ref<readonly AgentGroupAuditEventView[]>([])
const teamTasks = ref<readonly GatewayTaskSnapshot[]>([])
const federationLinks = ref<readonly TeamFederationLinkView[]>([])
const teamLeadGrants = ref<readonly TeamLeadGrantView[]>([])
const groupModelCatalogs = ref<readonly AgentModelCatalogView[]>([])
const groupModelSelection = ref('')
const groupModelBusy = ref('')
const deferredStatus = ref<DeferredCommunicationStatusView | undefined>()
const federationTargetId = ref('')
const federationBusy = ref('')
const leadBusy = ref('')
const messageStateFilter = ref('')
const detailMessage = ref<CommunicationMessageDetailView | undefined>()
const detailBusy = ref('')
const retryBusy = ref('')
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

const selectedTeam = computed(() => teams.value.find(team => team.id === selectedId.value))
const teamActive = computed(() => selectedTeam.value?.enabled === true && selectedTeam.value?.archivedAt === undefined)
const activeTopics = computed(() => topics.value.filter(topic => topic.status !== 'archived'))
const federationTargetTeams = computed(() => teams.value.filter(team => team.id !== selectedId.value))
const selectedFederationLinks = computed(() => federationLinks.value
  .filter(link => link.sourceGroupId === selectedId.value || link.targetGroupId === selectedId.value)
  .sort((left, right) => right.updatedAt - left.updatedAt))
watch(selectedTeam, team => {
  editTopicId.value = team?.topicId ?? ''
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
const activeTeamLead = computed(() => teamLeadGrants.value.find(grant =>
  grant.scope.kind === 'team'
  && grant.scope.teamGroupId === selectedId.value
  && grant.revokedAt === undefined
  && (grant.expiresAt === undefined || grant.expiresAt > Date.now()),
))
const senderIsCoordinator = computed(() => activeTeamLead.value?.leaderAgentId === senderAgentId.value)
const targetAgents = computed(() => memberAgents.value.filter(agent => {
  if (agent.id === senderAgentId.value) return false
  return senderIsCoordinator.value || agent.id === activeTeamLead.value?.leaderAgentId
}))
const canSend = computed(() =>
  selectedId.value !== ''
  && teamActive.value
  && senderAgentId.value !== ''
  && coordinationText.value.trim() !== ''
  && (targetKind.value === 'group' || targetAgentId.value !== ''),
)

const messageThreads = computed(() => groupMessageThreads(messages.value))

watch(members, rows => {
  if (!rows.some(row => row.agentId === senderAgentId.value)) senderAgentId.value = rows[0]?.agentId ?? ''
  if (!rows.some(row => row.agentId === targetAgentId.value)) targetAgentId.value = ''
})

function agentLabel(agentId: string | undefined): string {
  if (agentId === undefined || agentId === '') return 'unknown'
  const agent = agents.value.find(item => item.id === agentId)
  return agent?.displayName ?? agentId
}

function roleLabel(agentId: string): string {
  return activeTeamLead.value?.leaderAgentId === agentId ? 'Coordinator' : 'Member'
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

function messageSummary(message: CommunicationMessageView): string {
  return message.summary ?? message.kind
}

function messagePayloadText(message: CommunicationMessageDetailView): string {
  if (message.payload.type === 'text') return message.payload.text
  if (message.payload.type === 'task-report') return message.payload.summary
  return JSON.stringify(message.payload.json, null, 2)
}

async function toggleMessageDetail(messageId: string): Promise<void> {
  if (detailMessage.value?.id === messageId) {
    detailMessage.value = undefined
    return
  }
  detailBusy.value = messageId
  error.value = ''
  try {
    detailMessage.value = await loadCommunication(messageId)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    detailBusy.value = ''
  }
}

async function retryMessage(messageId: string): Promise<void> {
  retryBusy.value = messageId
  error.value = ''
  notice.value = ''
  try {
    await retryCommunication(messageId)
    detailMessage.value = undefined
    await refreshSelected()
    notice.value = '消息已重新入队，等待 CommunicationDeliveryWorker 投递。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    retryBusy.value = ''
  }
}

function auditLabel(event: AgentGroupAuditEventView): string {
  if (event.type === 'team_tool.invoked') return `MCP tool 调用：${event.toolName ?? 'unknown'}`
  if (event.type === 'team_tool.failed') return `MCP tool 失败：${event.toolName ?? 'unknown'}`
  if (event.type === 'agent_group.member_added') return `成员加入：${agentLabel(event.agentId)}`
  if (event.type === 'agent_group.member_removed') return `成员移出：${agentLabel(event.agentId)}`
  const fields = event.changedFields?.join(', ') ?? ''
  if (event.changedFields?.includes('archived')) return `TeamGroup 已归档${event.reason ? `：${event.reason}` : ''}`
  if (event.changedFields?.includes('restored')) return 'TeamGroup 已恢复'
  if (event.changedFields?.includes('created')) return 'TeamGroup 已创建'
  return `TeamGroup 配置变更${fields === '' ? '' : `：${fields}`}`
}

async function refreshTeams(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [groupRows, agentRows, topicRows, linkRows, deferred] = await Promise.all([
      loadAgentGroups(), loadAgentRegistry(), loadTopics(), loadTeamFederationLinks(), loadDeferredCommunicationStatus(),
    ])
    teams.value = groupRows.filter(group => group.kind === 'team')
    agents.value = agentRows
    topics.value = topicRows
    federationLinks.value = linkRows
    deferredStatus.value = deferred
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

async function refreshSelected(): Promise<void> {
  if (selectedId.value === '') {
    members.value = []
    messages.value = []
    audit.value = []
    teamTasks.value = []
    teamLeadGrants.value = []
    groupModelCatalogs.value = []
    return
  }
  loading.value = true
  error.value = ''
  detailMessage.value = undefined
  try {
    const team = teams.value.find(item => item.id === selectedId.value)
    const [memberRows, messageRows, auditRows, taskRows, leadRows, modelRows] = await Promise.all([
      loadAgentGroupMembers(selectedId.value),
      loadCommunications({
        recipientGroupId: selectedId.value,
        limit: 100,
        ...(messageStateFilter.value === '' ? {} : { state: messageStateFilter.value }),
      }),
      loadAgentGroupAudit(selectedId.value, 100),
      team?.topicId === undefined ? Promise.resolve([]) : loadTasks({ topicId: team.topicId, limit: 200 }),
      loadTeamLeadGrants({ teamGroupId: selectedId.value }),
      loadGroupAgentModels(selectedId.value),
    ])
    members.value = memberRows
    teamLeadGrants.value = leadRows
    groupModelCatalogs.value = modelRows
    if (groupModelSelection.value === '' && groupModelOptions.value.length > 0) {
      groupModelSelection.value = groupModelOptions.value[0]!.key
    }
    messages.value = [...messageRows].sort((left, right) => right.createdAt - left.createdAt)
    audit.value = auditRows
    teamTasks.value = taskRows
      .filter(task => task.teamGroupId === selectedId.value)
      .sort((left, right) => right.createdAt - left.createdAt)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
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
    const existing = activeTeamLead.value
    if (existing !== undefined) await revokeTeamLeadGrant(existing.id, { reason: 'replace coordinator' })
    await createTeamLeadGrant({
      scope: { kind: 'team', teamGroupId: selectedId.value },
      leaderAgentId: agentId,
      permissions: ['team.delegate_task', 'team.cancel_child_task', 'team.message_workers', 'team.send_federated_message'],
    })
    notice.value = `${agentLabel(agentId)} 已成为当前 TeamGroup Coordinator。`
    await refreshSelected()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    leadBusy.value = ''
  }
}

async function clearCoordinator(): Promise<void> {
  const existing = activeTeamLead.value
  if (existing === undefined || leadBusy.value !== '') return
  leadBusy.value = `revoke-${existing.id}`
  error.value = ''
  notice.value = ''
  try {
    await revokeTeamLeadGrant(existing.id, { reason: 'cleared from Teams page' })
    notice.value = 'TeamGroup Coordinator 已撤销。'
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
    await addAgentGroupMember(selectedId.value, { agentId: memberAgentId.value })
    memberAgentId.value = ''
    await refreshSelected()
    notice.value = '成员已加入 TeamGroup。'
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

        <template v-if="selectedTeam">
          <article class="card">
            <div class="team-head">
              <div>
                <h2>{{ selectedTeam.name }}</h2>
                <p class="muted">{{ selectedTeam.description || '无描述' }}</p>
              </div>
              <span :class="['pill', teamActive ? 'succeeded' : 'pill-muted']">
                {{ selectedTeam.archivedAt !== undefined ? 'archived' : selectedTeam.enabled ? 'active' : 'disabled' }}
              </span>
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

            <h3>成员</h3>
            <div class="member-grid">
              <div v-for="member in members" :key="member.agentId" class="member-card">
                <div>
                  <strong>{{ agentLabel(member.agentId) }}</strong>
                  <span class="pill pill-muted">{{ roleLabel(member.agentId) }}</span>
                </div>
                <code>{{ member.agentId }}</code>
                <button
                  class="secondary small"
                  :disabled="memberBusy !== '' || leadBusy !== '' || activeTeamLead?.leaderAgentId === member.agentId"
                  @click="setCoordinator(member.agentId)"
                >
                  {{ activeTeamLead?.leaderAgentId === member.agentId ? '当前 Coordinator' : '设为 Coordinator' }}
                </button>
                <button class="secondary small" :disabled="memberBusy !== ''" @click="removeMember(member.agentId)">移出</button>
              </div>
            </div>

            <div class="inline-form">
              <select v-model="memberAgentId">
                <option value="">选择 Agent</option>
                <option v-for="agent in availableAgents" :key="agent.id" :value="agent.id">
                  {{ agent.displayName }}
                </option>
              </select>
              <button class="secondary" :disabled="memberAgentId === '' || memberBusy !== ''" @click="addMember">
                加入 TeamGroup
              </button>
              <button v-if="activeTeamLead" class="secondary danger" :disabled="leadBusy !== ''" @click="clearCoordinator">
                撤销 Coordinator
              </button>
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

          <article class="card">
            <div class="team-head">
              <div>
                <h3>委派任务</h3>
                <p class="muted small-note">显示当前 TeamGroup 关联 Topic 下的 child Task；delegation depth 第一版限制为 1。</p>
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
                  task {{ task.taskId }} · worker {{ agentLabel(task.agentId) }}
                  · depth {{ task.delegationDepth ?? 0 }}
                  <template v-if="task.parentTaskId"> · parent {{ task.parentTaskId }}</template>
                </small>
              </li>
            </ol>
          </article>

          <article class="card">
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
                    {{ agent.displayName }} · {{ roleLabel(agent.id) }}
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
                    {{ agent.displayName }} · {{ roleLabel(agent.id) }}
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

          <article class="card">
            <div class="team-head">
              <div>
                <h3>协作消息时间线</h3>
                <p class="muted small-note">按 recipientGroupId 读取；最多显示最近 100 条。</p>
              </div>
              <div class="message-actions">
                <select v-model="messageStateFilter" @change="refreshSelected">
                  <option value="">全部状态</option>
                  <option value="deferred">deferred</option>
                  <option value="queued">queued</option>
                  <option value="claimed">claimed</option>
                  <option value="delivered">delivered</option>
                  <option value="acked">acked</option>
                  <option value="failed">failed</option>
                  <option value="expired">expired</option>
                  <option value="dead-letter">dead-letter</option>
                </select>
                <button class="secondary" :disabled="loading" @click="refreshSelected">刷新消息</button>
              </div>
            </div>
            <div v-if="messageThreads.length === 0" class="muted">当前筛选下暂无 TeamGroup 协作消息。</div>
            <div v-else class="thread-list">
              <section v-for="thread in messageThreads" :key="thread.id" class="thread-card">
                <div class="message-head">
                  <div>
                    <strong>Thread</strong>
                    <code class="thread-id">{{ thread.id }}</code>
                  </div>
                  <div class="message-actions">
                    <span class="pill pill-muted">{{ thread.messages.length }} messages</span>
                    <span v-for="state in thread.states" :key="state" class="pill pill-muted">{{ state }}</span>
                  </div>
                </div>
                <small class="muted">
                  {{ thread.participants.map(agentLabel).join(' ↔ ') }} · last {{ formatTime(thread.lastAt) }}
                </small>
                <ol class="message-list">
                  <li v-for="message in thread.messages" :key="message.id">
                    <div class="message-head">
                      <strong>{{ message.kind }}</strong>
                      <span :class="['pill', message.state === 'dead-letter' ? 'failed' : 'pill-muted']">{{ message.state }}</span>
                      <span class="muted small-note">{{ formatTime(message.createdAt) }}</span>
                    </div>
                    <p>{{ messageSummary(message) }}</p>
                    <small class="muted">
                      {{ agentLabel(message.senderAgentId) }} → {{ agentLabel(message.recipientAgentId) }}
                      · {{ message.priority }} · attempt {{ message.attempt }}
                      <template v-if="message.parentMessageId"> · reply to {{ message.parentMessageId }}</template>
                    </small>
                    <p v-if="message.lastError" class="error-text small-note">{{ message.lastError }}</p>
                    <div class="message-actions">
                      <button class="secondary small" :disabled="detailBusy !== ''" @click="toggleMessageDetail(message.id)">
                        {{ detailMessage?.id === message.id ? '收起详情' : detailBusy === message.id ? '加载中…' : '详情' }}
                      </button>
                      <button
                        v-if="message.state === 'dead-letter' || message.state === 'failed'"
                        class="danger small"
                        :disabled="retryBusy !== ''"
                        @click="retryMessage(message.id)"
                      >
                        {{ retryBusy === message.id ? '重试中…' : '重新入队' }}
                      </button>
                    </div>
                    <div v-if="detailMessage?.id === message.id" class="message-detail">
                      <div><strong>idempotencyKey</strong><code>{{ detailMessage.idempotencyKey }}</code></div>
                      <div><strong>sender</strong><span>{{ detailMessage.senderAgentId }} / {{ detailMessage.senderRole }}<template v-if="detailMessage.senderGroupId"> / {{ detailMessage.senderGroupId }}</template><template v-if="detailMessage.senderSessionId"> / {{ detailMessage.senderSessionId }}</template></span></div>
                      <div><strong>recipient</strong><span>{{ detailMessage.recipientAgentId }} / {{ detailMessage.recipientRole }}<template v-if="detailMessage.recipientSessionId"> / {{ detailMessage.recipientSessionId }}</template></span></div>
                      <div><strong>thread</strong><span>{{ detailMessage.correlation.threadId || '—' }}</span></div>
                      <div><strong>parent</strong><span>{{ detailMessage.correlation.parentMessageId || '—' }}</span></div>
                      <div><strong>attempt</strong><span>{{ detailMessage.attempt }}</span></div>
                      <div v-if="detailMessage.lastError"><strong>lastError</strong><span class="error-text">{{ detailMessage.lastError }}</span></div>
                      <div><strong>created</strong><span>{{ formatTime(detailMessage.createdAt) }}</span></div>
                      <div v-if="detailMessage.claimedAt"><strong>claimed</strong><span>{{ formatTime(detailMessage.claimedAt) }}</span></div>
                      <div v-if="detailMessage.deliveredAt"><strong>delivered</strong><span>{{ formatTime(detailMessage.deliveredAt) }}</span></div>
                      <div v-if="detailMessage.ackedAt"><strong>acked</strong><span>{{ formatTime(detailMessage.ackedAt) }}</span></div>
                      <pre>{{ messagePayloadText(detailMessage) }}</pre>
                    </div>
                  </li>
                </ol>
              </section>
            </div>
          </article>

          <article class="card">
            <div class="team-head">
              <div>
                <h3>Group 审计</h3>
                <p class="muted small-note">创建、成员变化、归档/恢复与配置变更，最多显示最近 100 条。</p>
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
.message-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.thread-list { display: flex; flex-direction: column; gap: 12px; margin-top: 12px; }
.thread-card { padding: 12px; border: 1px solid #334155; border-radius: 12px; background: #0b1220; }
.thread-id { margin-left: 8px; color: #94a3b8; font-size: 12px; overflow-wrap: anywhere; }
.message-list, .audit-list, .task-list { list-style: none; padding: 0; margin: 12px 0 0; display: flex; flex-direction: column; gap: 10px; }
.task-list li { padding: 10px; border: 1px solid #334155; border-radius: 10px; background: #0f172a; }
.message-list li, .audit-list li { padding: 10px; border: 1px solid #334155; border-radius: 10px; background: #0f172a; }
.message-list p { margin: 6px 0; overflow-wrap: anywhere; }
.message-detail { display: flex; flex-direction: column; gap: 6px; margin-top: 10px; padding: 10px; border-top: 1px solid #334155; background: #020617; border-radius: 8px; }
.message-detail > div { display: grid; grid-template-columns: 120px minmax(0, 1fr); gap: 8px; align-items: start; }
.message-detail code, .message-detail span { overflow-wrap: anywhere; }
.message-detail pre { margin: 6px 0 0; padding: 10px; border-radius: 8px; background: #0f172a; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
@media (max-width: 1000px) {
  .team-shell { grid-template-columns: minmax(0, 1fr); }
  .coordination-form { grid-template-columns: minmax(0, 1fr); }
  .coordination-form textarea, .coordination-form button { grid-column: auto; }
}
</style>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type {
  AgentInstanceView,
  ConversationEntryRouteModeView,
  ConversationEntryRouteView,
} from '@she/protocol'
import { hasEffectiveCoordinatorCapability } from '@she/protocol'
import {
  deleteConversationRoute,
  loadAgentRegistry,
  loadConversationRoutes,
  upsertConversationRoute,
} from '../api'

const props = defineProps<{
  readonly connectorId: string
  readonly connectorLabel?: string
  readonly accessRole?: 'owner' | 'user'
}>()

const routes = ref<readonly ConversationEntryRouteView[]>([])
const agents = ref<readonly AgentInstanceView[]>([])
const loading = ref(false)
const busy = ref('')
const error = ref('')
const notice = ref('')

const platformUserId = ref('')
const conversationId = ref('')
const entryAgentId = ref('')
const mode = ref<ConversationEntryRouteModeView>('direct')

const entryAgents = computed(() => agents.value.filter(agent => {
  if (!agent.enabled || agent.capabilityProfile?.canBeEntry !== true) return false
  if (props.accessRole === 'user') {
    return !hasEffectiveCoordinatorCapability(agent.capabilityProfile)
  }
  return true
}))
const selectedEntryAgent = computed(() => entryAgents.value.find(agent => agent.id === entryAgentId.value))
const canChooseCoordinator = computed(() => props.accessRole !== 'user' && hasEffectiveCoordinatorCapability(selectedEntryAgent.value?.capabilityProfile))

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [routeRows, agentRows] = await Promise.all([
      loadConversationRoutes(props.connectorId),
      loadAgentRegistry(),
    ])
    routes.value = routeRows
    agents.value = agentRows
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

async function save(): Promise<void> {
  busy.value = 'save'
  error.value = ''
  notice.value = ''
  try {
    if (platformUserId.value.trim() === '') throw new Error('platformUserId 不能为空')
    if (conversationId.value.trim() === '') throw new Error('conversationId 不能为空')
    if (entryAgentId.value.trim() === '') throw new Error('请选择 entry Agent')
    const routeMode: ConversationEntryRouteModeView = props.accessRole === 'user' ? 'direct' : mode.value
    if (routeMode === 'team-coordinator' && !canChooseCoordinator.value) {
      throw new Error('该 Agent 不是 coordinator-capable，不能建立 team-coordinator route')
    }
    await upsertConversationRoute({
      connectorId: props.connectorId,
      platformUserId: platformUserId.value.trim(),
      conversationId: conversationId.value.trim(),
      entryAgentId: entryAgentId.value.trim(),
      mode: routeMode,
    })
    notice.value = 'Conversation entry route 已保存。'
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function remove(route: ConversationEntryRouteView): Promise<void> {
  if (!window.confirm(`删除 ${route.platformUserId} / ${route.conversationId} 的 entry route？`)) return
  busy.value = `delete:${route.id}`
  error.value = ''
  try {
    await deleteConversationRoute(route.id)
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}


function agentLabel(agentId: string): string {
  return agents.value.find(agent => agent.id === agentId)?.displayName ?? agentId
}

onMounted(() => { void refresh() })
watch(() => props.connectorId, () => { void refresh() })
</script>

<template>
  <details class="card advanced-routes">
    <summary>高级：会话入口路由（可选）</summary>
    <div class="section-head">
      <div>
        <h2>Conversation Entry Route</h2>
        <p class="muted">
          普通场景不需要填写：Owner Connector 默认使用其 Entry Agent，User Connector 默认使用其 Direct Worker Agent。
          只有需要按“平台用户 + 具体会话”固定入口 Agent 时才使用这里。team-coordinator 模式必须指向 Teams 中当前生效的 Team Coordinator。
        </p>
      </div>
      <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '加载中…' : '刷新' }}</button>
    </div>
    <p v-if="error" class="error-text">{{ error }}</p>
    <p v-if="notice" class="success-text">{{ notice }}</p>

    <div class="route-form">
      <label>
        Connector
        <input :value="props.connectorLabel ?? props.connectorId" disabled />
      </label>
      <label>
        平台用户 ID
        <input v-model="platformUserId" placeholder="入站 event.actor.id，例如 ou_xxx" />
        <small class="muted small-note">不是姓名、邮箱或群 ID。</small>
      </label>
      <label>
        平台会话 ID
        <input v-model="conversationId" placeholder="入站 event.conversation.id，例如 oc_xxx" />
        <small class="muted small-note">可从 Topics 的 Conversation bindings 复制；不是 message_id 或 topic_id。</small>
      </label>
      <label>
        Entry Agent
        <select v-model="entryAgentId">
          <option value="">选择 Agent</option>
          <option v-for="agent in entryAgents" :key="agent.id" :value="agent.id">
            {{ agent.displayName }} ({{ agent.id }}) · {{ agent.capabilityProfile?.canCoordinate ? 'coordinator-capable entry' : 'direct entry' }}
          </option>
        </select>
      </label>
      <label v-if="props.accessRole !== 'user'">
        Mode
        <select v-model="mode">
          <option value="direct">direct</option>
          <option value="team-coordinator" :disabled="!canChooseCoordinator">team-coordinator</option>
        </select>
      </label>
      <label v-else>
        Mode
        <input value="direct（User Connector 固定）" disabled />
      </label>
      <button class="primary" :disabled="busy !== ''" @click="save">
        {{ busy === 'save' ? '保存中…' : '保存 Route' }}
      </button>
    </div>

    <div v-if="routes.length === 0" class="empty-routes">还没有显式 conversation route；所有会话使用 Connector 默认 Entry Agent。</div>
    <div v-else class="route-table-wrap support-table-wrap">
      <table class="support-table">
        <thead><tr><th>User</th><th>Conversation</th><th>Entry Agent</th><th>Mode</th><th>Actions</th></tr></thead>
        <tbody>
          <tr v-for="route in routes" :key="route.id">
            <td><code>{{ route.platformUserId }}</code></td>
            <td><code>{{ route.conversationId }}</code></td>
            <td>{{ agentLabel(route.entryAgentId) }}<br /><small><code>{{ route.entryAgentId }}</code></small></td>
            <td><span class="pill pill-muted">{{ route.mode }}</span></td>
            <td><button class="danger small" :disabled="busy !== ''" @click="remove(route)">删除</button></td>
          </tr>
        </tbody>
      </table>
    </div>
  </details>
</template>

<style scoped>
.route-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; align-items: end; margin: 14px 0; }
.route-form label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; }
.route-table-wrap { overflow-x: auto; }
.empty-routes { padding: 16px; border: 1px dashed #475569; border-radius: 10px; color: #94a3b8; }
.advanced-routes summary { cursor: pointer; font-weight: 600; }
.advanced-routes[open] summary { margin-bottom: 14px; }
.check-field { display: flex !important; flex-direction: row !important; align-items: center; gap: 8px !important; }
.check-field input { width: auto; }
</style>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type {
  AgentInstanceView,
  ConversationEntryRouteModeView,
  ConversationEntryRouteView,
  UserAgentGrantView,
} from '@she/protocol'
import {
  createUserAgentGrant,
  deleteConversationRoute,
  loadAgentRegistry,
  loadConversationRoutes,
  loadUserAgentGrants,
  revokeUserAgentGrant,
  upsertConversationRoute,
} from '../api'

const props = defineProps<{
  readonly connectorId: string
  readonly connectorLabel?: string
}>()

const routes = ref<readonly ConversationEntryRouteView[]>([])
const userGrants = ref<readonly UserAgentGrantView[]>([])
const agents = ref<readonly AgentInstanceView[]>([])
const loading = ref(false)
const busy = ref('')
const error = ref('')
const notice = ref('')

const platformUserId = ref('')
const conversationId = ref('')
const entryAgentId = ref('')
const mode = ref<ConversationEntryRouteModeView>('direct')
const grantPrincipalId = ref('')
const grantAgentId = ref('')
const grantExpiresHours = ref('24')

const entryAgents = computed(() => agents.value.filter(agent =>
  agent.enabled && agent.capabilityProfile?.canBeEntry === true,
))
const selectedEntryAgent = computed(() => entryAgents.value.find(agent => agent.id === entryAgentId.value))
const canChooseCoordinator = computed(() => selectedEntryAgent.value?.capabilityProfile?.canCoordinate === true)

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [routeRows, agentRows, grantRows] = await Promise.all([
      loadConversationRoutes(props.connectorId),
      loadAgentRegistry(),
      loadUserAgentGrants(),
    ])
    routes.value = routeRows
    agents.value = agentRows
    userGrants.value = grantRows.filter(grant => grant.connectorId === undefined || grant.connectorId === props.connectorId)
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
    if (mode.value === 'team-coordinator' && !canChooseCoordinator.value) {
      throw new Error('该 Agent 不是 coordinator-capable，不能建立 team-coordinator route')
    }
    await upsertConversationRoute({
      connectorId: props.connectorId,
      platformUserId: platformUserId.value.trim(),
      conversationId: conversationId.value.trim(),
      entryAgentId: entryAgentId.value.trim(),
      mode: mode.value,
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

async function createGrant(): Promise<void> {
  busy.value = 'create-grant'
  error.value = ''
  notice.value = ''
  try {
    if (grantPrincipalId.value.trim() === '') throw new Error('principalId 不能为空')
    if (grantAgentId.value.trim() === '') throw new Error('请选择授权 Agent')
    const hours = Number(grantExpiresHours.value)
    if (!Number.isFinite(hours) || hours <= 0) throw new Error('有效期必须是正数小时')
    await createUserAgentGrant({
      principalId: grantPrincipalId.value.trim(),
      agentId: grantAgentId.value.trim(),
      connectorId: props.connectorId,
      allowedModes: ['direct'],
      exclusive: true,
      expiresAt: Date.now() + Math.round(hours * 60 * 60_000),
    })
    notice.value = 'UserAgentGrant 已创建。'
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function revokeGrant(grant: UserAgentGrantView): Promise<void> {
  if (!window.confirm(`撤销 ${grant.principalId} → ${grant.agentId} 的访问授权？`)) return
  busy.value = `revoke-grant:${grant.id}`
  error.value = ''
  try {
    await revokeUserAgentGrant(grant.id, { reason: 'PWA conversation route grant revoke' })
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
  <article class="card">
    <div class="section-head">
      <div>
        <h2>SHE Conversation Entry Routes</h2>
        <p class="muted">
          Connector 的默认 Agent 只是 fallback；这里按 connector + platform user + conversation 固定 entry Agent。
          Topic 内不要热切换；需要换 Agent 时新建 conversation 或显式迁移。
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
        Platform user ID
        <input v-model="platformUserId" placeholder="例如飞书 open_id / 钉钉 staff id" />
      </label>
      <label>
        Conversation ID
        <input v-model="conversationId" placeholder="gateway conversation.id" />
      </label>
      <label>
        Entry Agent
        <select v-model="entryAgentId">
          <option value="">选择 Agent</option>
          <option v-for="agent in entryAgents" :key="agent.id" :value="agent.id">
            {{ agent.displayName }} · {{ agent.capabilityProfile?.canCoordinate ? 'coordinator-capable' : 'direct only' }}
          </option>
        </select>
      </label>
      <label>
        Mode
        <select v-model="mode">
          <option value="direct">direct</option>
          <option value="team-coordinator" :disabled="!canChooseCoordinator">team-coordinator</option>
        </select>
      </label>
      <button class="primary" :disabled="busy !== ''" @click="save">
        {{ busy === 'save' ? '保存中…' : '保存 Route' }}
      </button>
    </div>

    <section class="user-grant-section">
      <div class="section-head">
        <div>
          <h3>UserAgentGrant · 用户访问授权</h3>
          <p class="muted small-note">
            显式 ConversationRoute 必须先有覆盖 principal + agent + connector + mode 的有效 grant。
            普通 user 只允许 direct mode；team-coordinator 和任务分发只属于 owner。
          </p>
        </div>
        <span class="pill pill-muted">{{ userGrants.filter(grant => grant.enabled && grant.revokedAt === undefined).length }} active</span>
      </div>
      <div v-if="userGrants.length === 0" class="empty-routes">还没有 UserAgentGrant。</div>
      <div v-else class="route-table-wrap support-table-wrap">
        <table class="support-table">
          <thead><tr><th>Principal</th><th>Agent</th><th>Modes</th><th>Expires</th><th>Actions</th></tr></thead>
          <tbody>
            <tr v-for="grant in userGrants" :key="grant.id">
              <td><code>{{ grant.principalId }}</code></td>
              <td>{{ agentLabel(grant.agentId) }}<br /><small><code>{{ grant.agentId }}</code></small></td>
              <td><span class="pill pill-muted">{{ grant.allowedModes.join(', ') }}</span></td>
              <td>{{ grant.expiresAt === undefined ? '-' : new Date(grant.expiresAt).toLocaleString() }}</td>
              <td>
                <span v-if="!grant.enabled || grant.revokedAt !== undefined" class="pill failed">revoked</span>
                <button v-else class="danger small" :disabled="busy !== ''" @click="revokeGrant(grant)">撤销</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="route-form">
        <label>
          Principal ID
          <input v-model="grantPrincipalId" placeholder="平台用户 ID" />
        </label>
        <label>
          Agent
          <select v-model="grantAgentId">
            <option value="">选择 entry Agent</option>
            <option v-for="agent in entryAgents" :key="agent.id" :value="agent.id">
              {{ agent.displayName }} · {{ agent.capabilityProfile?.canCoordinate ? 'coordinator-capable' : 'direct only' }}
            </option>
          </select>
        </label>
        <label>
          Connector
          <input :value="props.connectorLabel ?? props.connectorId" disabled />
        </label>
        <label>
          有效期（小时）
          <input v-model="grantExpiresHours" inputmode="numeric" />
        </label>
        <button class="primary" :disabled="busy !== ''" @click="createGrant">
          {{ busy === 'create-grant' ? '创建中…' : '创建 UserAgentGrant' }}
        </button>
      </div>
    </section>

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
  </article>
</template>

<style scoped>
.route-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; align-items: end; margin: 14px 0; }
.route-form label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; }
.route-table-wrap { overflow-x: auto; }
.empty-routes { padding: 16px; border: 1px dashed #475569; border-radius: 10px; color: #94a3b8; }
.user-grant-section { display: flex; flex-direction: column; gap: 10px; margin: 16px 0; padding-top: 14px; border-top: 1px solid #334155; }
.check-field { display: flex !important; flex-direction: row !important; align-items: center; gap: 8px !important; }
.check-field input { width: auto; }
</style>

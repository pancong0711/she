<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  createTaskExecutionGrant,
  loadAgentRegistry,
  loadTaskExecutionGrants,
  loadTopics,
  revokeTaskExecutionGrant,
  type AgentInstanceView,
  type TaskExecutionGrantView,
  type TopicSummaryView,
} from '../api'

const topics = ref<readonly TopicSummaryView[]>([])
const agents = ref<readonly AgentInstanceView[]>([])
const grants = ref<readonly TaskExecutionGrantView[]>([])
const topicId = ref('')
const includeRevoked = ref(false)
const loading = ref(false)
const busy = ref('')
const error = ref('')

const granteeAgentId = ref('')
const allowedRisk = ref<'low' | 'medium'>('medium')
const maxBudget = ref('')
const maxChildTasks = ref('')
const maxDelegationDepth = ref('')
const maxUses = ref('')
const expiresAt = ref('')
const reason = ref('')

const selectedTopic = computed(() => topics.value.find(topic => topic.id === topicId.value))

function defaultExpiry(): string {
  const date = new Date(Date.now() + 24 * 60 * 60_000)
  const offset = date.getTimezoneOffset() * 60_000
  return new Date(date.getTime() - offset).toISOString().slice(0, 16)
}

function optionalNumber(value: string): number | undefined {
  const trimmed = value.trim()
  return trimmed === '' ? undefined : Number(trimmed)
}

async function loadReferences(): Promise<void> {
  const [topicRows, agentRows] = await Promise.all([loadTopics(), loadAgentRegistry()])
  topics.value = topicRows
  agents.value = agentRows
  if (topicId.value === '') topicId.value = topicRows[0]?.id ?? ''
  if (granteeAgentId.value === '') granteeAgentId.value = agentRows[0]?.id ?? ''
}

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    grants.value = await loadTaskExecutionGrants({
      ...(topicId.value === '' ? {} : { topicId: topicId.value }),
      includeRevoked: includeRevoked.value,
    })
  } catch (cause) {
    grants.value = []
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

async function createGrant(): Promise<void> {
  if (topicId.value === '' || granteeAgentId.value === '') return
  busy.value = 'create'
  error.value = ''
  try {
    const maxBudgetValue = optionalNumber(maxBudget.value)
    const maxChildTasksValue = optionalNumber(maxChildTasks.value)
    const maxDelegationDepthValue = optionalNumber(maxDelegationDepth.value)
    const maxUsesValue = optionalNumber(maxUses.value)
    await createTaskExecutionGrant({
      granteeAgentId: granteeAgentId.value,
      topicId: topicId.value,
      allowedRisk: allowedRisk.value,
      ...(maxBudgetValue === undefined ? {} : { maxBudget: maxBudgetValue }),
      ...(maxChildTasksValue === undefined ? {} : { maxChildTasks: maxChildTasksValue }),
      ...(maxDelegationDepthValue === undefined ? {} : { maxDelegationDepth: maxDelegationDepthValue }),
      ...(maxUsesValue === undefined ? {} : { maxUses: maxUsesValue }),
      expiresAt: new Date(expiresAt.value).getTime(),
    })
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function revoke(grant: TaskExecutionGrantView): Promise<void> {
  busy.value = grant.grantId
  error.value = ''
  try {
    await revokeTaskExecutionGrant(grant.grantId, {
      ...(reason.value.trim() === '' ? {} : { reason: reason.value.trim() }),
    })
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

function formatTime(value: number): string {
  return new Date(value).toLocaleString()
}

watch([topicId, includeRevoked], () => { void refresh() })
onMounted(async () => {
  expiresAt.value = defaultExpiry()
  try {
    await loadReferences()
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
})
</script>

<template>
  <div class="exec-grants-page">
    <div class="card page-head">
      <div>
        <h2>TaskExecutionGrants</h2>
        <p class="muted">
          用户授予 Leader 在指定 Topic、风险与预算内自动批准 Proposal/计划修订的预授权。
          它不替代 permission 的 ApprovalGrant，也不要求用户已批准的 Proposal 再走 grant。
        </p>
      </div>
      <span class="pill">{{ grants.length }} grants</span>
    </div>

    <p v-if="error" class="error-text">{{ error }}</p>

    <div class="exec-layout">
      <div class="card">
        <h3>新建执行额度</h3>
        <div class="exec-form">
          <label>Topic
            <select v-model="topicId">
              <option value="">选择 Topic</option>
              <option v-for="topic in topics" :key="topic.id" :value="topic.id">{{ topic.title || topic.id }}</option>
            </select>
          </label>
          <label>Leader / Grantee
            <select v-model="granteeAgentId">
              <option value="">选择 Agent</option>
              <option v-for="agent in agents" :key="agent.id" :value="agent.id">{{ agent.displayName }} · {{ agent.id }}</option>
            </select>
          </label>
          <label>最高风险
            <select v-model="allowedRisk">
              <option value="low">low</option>
              <option value="medium">medium</option>
            </select>
          </label>
          <label>最大成本预算（可选）
            <input v-model="maxBudget" type="number" min="1" placeholder="对应 Proposal budget.maxCost" />
          </label>
          <label>最大子任务数（可选）
            <input v-model="maxChildTasks" type="number" min="1" />
          </label>
          <label>最大委派深度（可选）
            <input v-model="maxDelegationDepth" type="number" min="1" />
          </label>
          <label>最大使用次数（可选）
            <input v-model="maxUses" type="number" min="1" />
          </label>
          <label>过期时间
            <input v-model="expiresAt" type="datetime-local" />
          </label>
          <button class="primary" :disabled="busy !== ''" @click="createGrant">
            {{ busy === 'create' ? '创建中…' : '创建 TaskExecutionGrant' }}
          </button>
        </div>
      </div>

      <div class="card grant-list">
        <div class="section-head compact">
          <div>
            <h3>执行额度</h3>
            <p class="muted small-note">{{ selectedTopic?.title ?? '全部 Topic' }}</p>
          </div>
          <label class="inline-check">
            <input v-model="includeRevoked" type="checkbox" />
            显示已撤销
          </label>
        </div>
        <p v-if="loading" class="muted">加载中…</p>
        <p v-else-if="grants.length === 0" class="muted">当前没有 TaskExecutionGrant。</p>
        <article v-for="grant in grants" :key="grant.grantId" :class="['exec-card', grant.revokedAt === undefined ? '' : 'revoked']">
          <div class="exec-head">
            <div>
              <span class="muted small-note">{{ grant.grantId }}</span>
              <h4>{{ grant.granteeAgentId }}</h4>
            </div>
            <span :class="['pill', grant.revokedAt === undefined ? 'running' : 'failed']">
              {{ grant.revokedAt === undefined ? 'active' : 'revoked' }}
            </span>
          </div>
          <div class="exec-meta">
            <span>Topic: {{ grant.topicId }}</span>
            <span>Risk ≤ {{ grant.allowedRisk }}</span>
            <span>Uses: {{ grant.usedCount }}{{ grant.maxUses === undefined ? '' : ` / ${grant.maxUses}` }}</span>
            <span>Expires: {{ formatTime(grant.expiresAt) }}</span>
            <span v-if="grant.maxBudget !== undefined">Max cost: {{ grant.maxBudget }}</span>
            <span v-if="grant.maxChildTasks !== undefined">Child tasks: {{ grant.maxChildTasks }}</span>
            <span v-if="grant.maxDelegationDepth !== undefined">Depth: {{ grant.maxDelegationDepth }}</span>
          </div>
          <p v-if="grant.revokeReason" class="error-text small-note">撤销原因：{{ grant.revokeReason }}</p>
          <div v-if="grant.revokedAt === undefined" class="revoke-row">
            <input v-model="reason" placeholder="撤销原因（可选）" />
            <button class="danger" :disabled="busy !== ''" @click="revoke(grant)">
              {{ busy === grant.grantId ? '撤销中…' : '撤销' }}
            </button>
          </div>
        </article>
      </div>
    </div>
  </div>
</template>

<style scoped>
.exec-grants-page { display: grid; gap: 16px; }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.page-head h2, .page-head p { margin: 0; }
.exec-layout { display: grid; grid-template-columns: minmax(0, .9fr) minmax(0, 1.3fr); gap: 16px; }
.exec-form { display: grid; gap: 12px; }
.exec-form label { display: grid; gap: 6px; font-size: 12px; color: var(--muted); }
.grant-list { display: grid; gap: 10px; align-content: start; }
.exec-card { border: 1px solid var(--border); border-radius: 12px; padding: 12px; display: grid; gap: 8px; }
.exec-card.revoked { opacity: .7; }
.exec-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
.exec-head h4 { margin: 2px 0 0; }
.exec-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; color: var(--muted); }
.revoke-row { display: flex; gap: 8px; }
.revoke-row input { flex: 1; }
@media (max-width: 1000px) { .exec-layout { grid-template-columns: minmax(0, 1fr); } }
</style>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  createApprovalGrant,
  loadAgentGroups,
  loadAgentRegistry,
  loadApprovalGrants,
  revokeApprovalGrant,
  type AgentGroupView,
  type AgentInstanceView,
  type ApprovalGrantView,
} from '../api'

const groups = ref<readonly AgentGroupView[]>([])
const agents = ref<readonly AgentInstanceView[]>([])
const grants = ref<readonly ApprovalGrantView[]>([])
const teamGroupId = ref('')
const includeRevoked = ref(false)
const loading = ref(false)
const busy = ref('')
const error = ref('')

const granteeAgentId = ref('')
const toolKinds = ref('shell, bash')
const maxRisk = ref<'low' | 'medium'>('medium')
const allowedPathPrefixes = ref('')
const allowNetwork = ref(false)
const maxUses = ref('')
const expiresAt = ref('')
const reason = ref('')

const selectedGroup = computed(() => groups.value.find(group => group.id === teamGroupId.value))

function defaultExpiry(): string {
  const date = new Date(Date.now() + 60 * 60_000)
  const offset = date.getTimezoneOffset() * 60_000
  return new Date(date.getTime() - offset).toISOString().slice(0, 16)
}

async function loadReferences(): Promise<void> {
  const [groupRows, agentRows] = await Promise.all([loadAgentGroups(), loadAgentRegistry()])
  groups.value = groupRows
  agents.value = agentRows
  if (teamGroupId.value === '') teamGroupId.value = groupRows[0]?.id ?? ''
  if (granteeAgentId.value === '') granteeAgentId.value = agentRows[0]?.id ?? ''
}

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    grants.value = await loadApprovalGrants({
      ...(teamGroupId.value === '' ? {} : { teamGroupId: teamGroupId.value }),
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
  if (teamGroupId.value === '' || granteeAgentId.value === '') return
  const expiresAtValue = new Date(expiresAt.value).getTime()
  const parsedMaxUses = maxUses.value.trim() === '' ? undefined : Number(maxUses.value)
  const paths = allowedPathPrefixes.value.split(',').map(item => item.trim()).filter(Boolean)
  busy.value = 'create'
  error.value = ''
  try {
    await createApprovalGrant({
      teamGroupId: teamGroupId.value,
      granteeAgentId: granteeAgentId.value,
      scope: {
        toolKinds: toolKinds.value.split(',').map(item => item.trim()).filter(Boolean),
        maxRisk: maxRisk.value,
        ...(paths.length === 0 ? {} : { allowedPathPrefixes: paths }),
        allowNetwork: allowNetwork.value,
      },
      ...(parsedMaxUses === undefined ? {} : { maxUses: parsedMaxUses }),
      expiresAt: expiresAtValue,
    })
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function revoke(grant: ApprovalGrantView): Promise<void> {
  busy.value = grant.grantId
  error.value = ''
  try {
    await revokeApprovalGrant(grant.grantId, {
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

watch([teamGroupId, includeRevoked], () => { void refresh() })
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
  <div class="grants-page">
    <div class="card page-head">
      <div>
        <h2>Leader Approval Grants</h2>
        <p class="muted">
          用户显式授予 Team Leader 代批 medium 以下工具权限的范围。Grant 只影响 permission approval，
          不创建 Task，也不能替代 TaskExecutionGrant。
        </p>
      </div>
      <span class="pill">{{ grants.length }} grants</span>
    </div>

    <p v-if="error" class="error-text">{{ error }}</p>

    <div class="grants-layout">
      <div class="card">
        <h3>新建授权</h3>
        <div class="grant-form">
          <label>Team
            <select v-model="teamGroupId">
              <option value="">选择 TeamGroup</option>
              <option v-for="group in groups" :key="group.id" :value="group.id">
                {{ group.name }} · {{ group.id }}
              </option>
            </select>
          </label>
          <label>Leader / Grantee
            <select v-model="granteeAgentId">
              <option value="">选择 Agent</option>
              <option v-for="agent in agents" :key="agent.id" :value="agent.id">
                {{ agent.displayName }} · {{ agent.id }}
              </option>
            </select>
          </label>
          <label>工具/动作类型（逗号分隔）
            <input v-model="toolKinds" placeholder="shell, bash, read" />
          </label>
          <label>最高风险
            <select v-model="maxRisk">
              <option value="low">low</option>
              <option value="medium">medium</option>
            </select>
          </label>
          <label>允许路径前缀（可选，逗号分隔）
            <input v-model="allowedPathPrefixes" placeholder="/workspace" />
          </label>
          <label>最大使用次数（可选）
            <input v-model="maxUses" type="number" min="1" placeholder="留空不限" />
          </label>
          <label>过期时间
            <input v-model="expiresAt" type="datetime-local" />
          </label>
          <label class="inline-check">
            <input v-model="allowNetwork" type="checkbox" />
            允许网络动作
          </label>
          <button class="primary" :disabled="busy !== ''" @click="createGrant">
            {{ busy === 'create' ? '创建中…' : '创建 Grant' }}
          </button>
        </div>
      </div>

      <div class="card grant-list">
        <div class="section-head compact">
          <div>
            <h3>授权列表</h3>
            <p class="muted small-note">{{ selectedGroup?.name ?? '全部 TeamGroup' }}</p>
          </div>
          <label class="inline-check">
            <input v-model="includeRevoked" type="checkbox" />
            显示已撤销
          </label>
        </div>
        <p v-if="loading" class="muted">加载中…</p>
        <p v-else-if="grants.length === 0" class="muted">当前没有 ApprovalGrant。</p>
        <article v-for="grant in grants" :key="grant.grantId" :class="['grant-card', grant.revokedAt === undefined ? '' : 'revoked']">
          <div class="grant-head">
            <div>
              <span class="muted small-note">{{ grant.grantId }}</span>
              <h4>{{ grant.granteeAgentId }}</h4>
            </div>
            <span :class="['pill', grant.revokedAt === undefined ? 'running' : 'failed']">
              {{ grant.revokedAt === undefined ? 'active' : 'revoked' }}
            </span>
          </div>
          <div class="grant-meta">
            <span>Team: {{ grant.teamGroupId }}</span>
            <span>Risk ≤ {{ grant.scope.maxRisk }}</span>
            <span>Tools: {{ grant.scope.toolKinds.join(', ') }}</span>
            <span>Uses: {{ grant.usedCount }}{{ grant.maxUses === undefined ? '' : ` / ${grant.maxUses}` }}</span>
            <span>Expires: {{ formatTime(grant.expiresAt) }}</span>
          </div>
          <p v-if="grant.scope.allowedPathPrefixes?.length" class="muted small-note">
            Paths: {{ grant.scope.allowedPathPrefixes.join(', ') }}
          </p>
          <p v-if="grant.scope.allowNetwork" class="muted small-note">Network: allowed</p>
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
.grants-page { display: grid; gap: 16px; }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.page-head h2, .page-head p { margin: 0; }
.grants-layout { display: grid; grid-template-columns: minmax(0, .9fr) minmax(0, 1.3fr); gap: 16px; }
.grant-form { display: grid; gap: 12px; }
.grant-form label { display: grid; gap: 6px; font-size: 12px; color: var(--muted); }
.grant-form .inline-check { display: flex; align-items: center; gap: 8px; }
.grant-list { display: grid; gap: 10px; align-content: start; }
.grant-card { border: 1px solid var(--border); border-radius: 12px; padding: 12px; display: grid; gap: 8px; }
.grant-card.revoked { opacity: .7; }
.grant-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
.grant-head h4 { margin: 2px 0 0; }
.grant-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; color: var(--muted); }
.revoke-row { display: flex; gap: 8px; }
.revoke-row input { flex: 1; }
@media (max-width: 1000px) { .grants-layout { grid-template-columns: minmax(0, 1fr); } }
</style>

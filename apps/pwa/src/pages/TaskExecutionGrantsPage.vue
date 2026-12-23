<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  createTaskExecutionGrant,
  loadAgentGroups,
  loadAgentRegistry,
  loadManagedWorkspaces,
  loadTaskExecutionGrants,
  revokeTaskExecutionGrant,
  type AgentGroupView,
  type AgentInstanceView,
  type TaskExecutionGrantView,
  type WorkspaceView,
} from '../api'

const workspaces = ref<readonly WorkspaceView[]>([])
const teams = ref<readonly AgentGroupView[]>([])
const agents = ref<readonly AgentInstanceView[]>([])
const grants = ref<readonly TaskExecutionGrantView[]>([])
const workspaceId = ref('')
const teamGroupId = ref('')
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

const selectedWorkspace = computed(() => workspaces.value.find(workspace => workspace.id === workspaceId.value))
const selectedTeam = computed(() => teams.value.find(team => team.id === teamGroupId.value))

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
  const [workspaceRows, groupRows, agentRows] = await Promise.all([
    loadManagedWorkspaces(),
    loadAgentGroups(),
    loadAgentRegistry(),
  ])
  workspaces.value = workspaceRows
  teams.value = groupRows.filter(group => group.kind === 'team' && group.archivedAt === undefined)
  agents.value = agentRows
  if (workspaceId.value === '') workspaceId.value = workspaceRows[0]?.id ?? ''
  if (granteeAgentId.value === '') granteeAgentId.value = agentRows[0]?.id ?? ''
}

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    grants.value = await loadTaskExecutionGrants({
      ...(workspaceId.value === '' ? {} : { workspaceId: workspaceId.value }),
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
  if (granteeAgentId.value === '') return
  if (workspaceId.value === '' && teamGroupId.value === '') {
    error.value = '请选择 Workspace 或 Team 范围。'
    return
  }
  busy.value = 'create'
  error.value = ''
  try {
    const maxBudgetValue = optionalNumber(maxBudget.value)
    const maxChildTasksValue = optionalNumber(maxChildTasks.value)
    const maxDelegationDepthValue = optionalNumber(maxDelegationDepth.value)
    const maxUsesValue = optionalNumber(maxUses.value)
    await createTaskExecutionGrant({
      granteeAgentId: granteeAgentId.value,
      ...(workspaceId.value === '' ? {} : { workspaceId: workspaceId.value }),
      ...(teamGroupId.value === '' ? {} : { teamGroupId: teamGroupId.value }),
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

function workspaceLabel(id: string | undefined): string {
  if (id === undefined || id === '') return '未绑定 Workspace'
  return workspaces.value.find(workspace => workspace.id === id)?.name ?? id
}

function teamLabel(id: string | undefined): string {
  if (id === undefined || id === '') return '全部 Team'
  return teams.value.find(team => team.id === id)?.name ?? id
}

watch([workspaceId, teamGroupId, includeRevoked], () => { void refresh() })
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
          用户授予 Leader 在指定 Workspace / Team 与预算内自动批准 Proposal/计划修订的预授权。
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
          <label>Workspace
            <select v-model="workspaceId">
              <option value="">不指定（使用 Team 范围）</option>
              <option v-for="workspace in workspaces" :key="workspace.id" :value="workspace.id">{{ workspace.name }} · {{ workspace.id }}</option>
            </select>
          </label>
          <label>Team（可选）
            <select v-model="teamGroupId">
              <option value="">不指定 Team</option>
              <option v-for="team in teams" :key="team.id" :value="team.id">{{ team.name }} · {{ team.id }}</option>
            </select>
          </label>
          <label>Leader / Grantee
            <select v-model="granteeAgentId">
              <option value="">选择 Agent</option>
              <option v-for="agent in agents" :key="agent.id" :value="agent.id">{{ agent.displayName }} ({{ agent.id }})</option>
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
            <p class="muted small-note">
              {{ selectedWorkspace?.name ?? '全部 Workspace' }} · {{ selectedTeam?.name ?? '全部 Team' }}
            </p>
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
            <span>Workspace: {{ workspaceLabel(grant.workspaceId) }}</span>
            <span>Team: {{ teamLabel(grant.teamGroupId) }}</span>
            <span v-if="grant.topicId">标签: {{ grant.topicId }}</span>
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
</style>

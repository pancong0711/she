<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  AgentGroupMemberView,
  AgentGroupView,
  AgentInstanceView,
  ApprovalGrantView,
  TaskExecutionGrantView,
  WorkerGrantView,
} from '@she/protocol'
import { isAgentCoordinatorCapable } from '@she/protocol'
import { agentOptionLabel, agentReferenceForId } from '../agent-identity'
import GrantExpiryBadge from './GrantExpiryBadge.vue'
import GrantGroupSection from './GrantGroupSection.vue'
import GrantSummaryCard from './GrantSummaryCard.vue'
import {
  createApprovalGrant,
  createTaskExecutionGrant,
  createWorkerGrant,
  loadTeamAuthorizationSummary,
  revokeApprovalGrant,
  revokeTaskExecutionGrant,
  revokeWorkerGrant,
} from '../api'

const props = defineProps<{
  readonly team: AgentGroupView
  readonly members: readonly AgentGroupMemberView[]
  readonly agents: readonly AgentInstanceView[]
}>()

const approvalGrants = ref<readonly ApprovalGrantView[]>([])
const executionGrants = ref<readonly TaskExecutionGrantView[]>([])
const workerGrants = ref<readonly WorkerGrantView[]>([])
const relatedWorkerGroups = ref<readonly { readonly id: string; readonly name: string; readonly capabilities: readonly string[] }[]>([])
const loading = ref(false)
const busy = ref('')
const error = ref('')
const notice = ref('')

const approvalGranteeAgentId = ref('')
const approvalToolKinds = ref('shell, bash, edit')
const approvalMaxRisk = ref<'low' | 'medium'>('low')
const approvalExpiresHours = ref('24')
const executionGranteeAgentId = ref('')
const executionRisk = ref<'low' | 'medium'>('low')
const executionExpiresHours = ref('24')
const workerGrantGroupId = ref('')
const workerGrantPrincipalId = ref('')
const workerGrantTenantId = ref('')
const workerGrantCapabilities = ref('')
const workerGrantMaxConcurrent = ref('2')
const workerGrantMaxQueued = ref('10')
const workerGrantPriority = ref<'normal' | 'high'>('normal')
const workerGrantExpiresHours = ref('24')

const memberAgents = computed(() => props.members
  .map(member => props.agents.find(agent => agent.id === member.agentId))
  .filter((agent): agent is AgentInstanceView => agent !== undefined))
const coordinatorCandidates = computed(() => memberAgents.value.filter(agent => isAgentCoordinatorCapable(agent)))
const activeApprovalGrants = computed(() => approvalGrants.value.filter(grant => grant.revokedAt === undefined && grant.expiresAt > Date.now()))
const currentCoordinator = computed(() => memberAgents.value.find(agent => agent.id === props.team.coordinatorAgentId))
const currentCoordinatorApprovalGrants = computed(() => activeApprovalGrants.value.filter(grant => grant.granteeAgentId === props.team.coordinatorAgentId))
const hasTeamWorker = computed(() => memberAgents.value.some(agent => agent.id !== props.team.coordinatorAgentId))
const needsCoordinatorApprovalGrant = computed(() =>
  currentCoordinator.value !== undefined
  && hasTeamWorker.value
  && currentCoordinatorApprovalGrants.value.length === 0)
const activeExecutionGrants = computed(() => executionGrants.value.filter(grant => grant.revokedAt === undefined && grant.expiresAt > Date.now()))
const activeWorkerGrants = computed(() => workerGrants.value.filter(grant => grant.enabled && (grant.expiresAt === undefined || grant.expiresAt > Date.now())))

watch(() => props.team.id, () => {
  approvalGranteeAgentId.value = props.team.coordinatorAgentId ?? ''
  executionGranteeAgentId.value = props.team.coordinatorAgentId ?? ''
  void refresh()
}, { immediate: true })


function agentLabel(agentId: string): string {
  return agentReferenceForId(agentId, props.agents)
}

function futureTimestamp(hoursText: string): number {
  const hours = Number(hoursText)
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('有效期必须是正数小时')
  return Date.now() + Math.round(hours * 60 * 60_000)
}

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const summary = await loadTeamAuthorizationSummary(props.team.id)
    approvalGrants.value = summary.approvalGrants
    executionGrants.value = summary.taskExecutionGrants
    workerGrants.value = summary.workerGrants
    relatedWorkerGroups.value = summary.relatedWorkerGroups.map(group => ({
      id: group.groupId,
      name: group.name,
      capabilities: group.capabilities,
    }))
    if (!relatedWorkerGroups.value.some(group => group.id === workerGrantGroupId.value)) {
      workerGrantGroupId.value = relatedWorkerGroups.value[0]?.id ?? ''
    }
    if (workerGrantTenantId.value === '' && props.team.scope.kind === 'tenant') workerGrantTenantId.value = props.team.scope.tenantId
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

async function createApproval(): Promise<void> {
  busy.value = 'create-approval'
  error.value = ''
  notice.value = ''
  try {
    if (approvalGranteeAgentId.value === '') throw new Error('请选择代批 Agent')
    const toolKinds = approvalToolKinds.value.split(',').map(item => item.trim()).filter(Boolean)
    if (toolKinds.length === 0) throw new Error('至少填写一个工具类型')
    await createApprovalGrant({
      teamGroupId: props.team.id,
      granteeAgentId: approvalGranteeAgentId.value,
      scope: { toolKinds, maxRisk: approvalMaxRisk.value },
      expiresAt: futureTimestamp(approvalExpiresHours.value),
    })
    notice.value = '工具代批授权已创建。'
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function createExecution(): Promise<void> {
  busy.value = 'create-execution'
  error.value = ''
  notice.value = ''
  try {
    if (props.team.topicId === undefined) throw new Error('请先给 TeamGroup 关联 Topic')
    if (executionGranteeAgentId.value === '') throw new Error('请选择任务推进 Agent')
    await createTaskExecutionGrant({
      granteeAgentId: executionGranteeAgentId.value,
      topicId: props.team.topicId,
      allowedRisk: executionRisk.value,
      expiresAt: futureTimestamp(executionExpiresHours.value),
    })
    notice.value = '任务推进授权已创建。'
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function revokeApproval(grant: ApprovalGrantView): Promise<void> {
  if (!window.confirm(`撤销 ${agentLabel(grant.granteeAgentId)} 的工具代批授权？`)) return
  busy.value = `revoke-approval:${grant.grantId}`
  error.value = ''
  try {
    await revokeApprovalGrant(grant.grantId, { reason: 'PWA Team authorization panel revoke' })
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function revokeExecution(grant: TaskExecutionGrantView): Promise<void> {
  if (!window.confirm(`撤销 ${agentLabel(grant.granteeAgentId)} 的任务推进授权？`)) return
  busy.value = `revoke-execution:${grant.grantId}`
  error.value = ''
  try {
    await revokeTaskExecutionGrant(grant.grantId, { reason: 'PWA Team authorization panel revoke' })
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function createWorkerPoolGrant(): Promise<void> {
  busy.value = 'create-worker'
  error.value = ''
  notice.value = ''
  try {
    if (workerGrantGroupId.value === '') throw new Error('请选择关联的 shared worker group')
    if (workerGrantPrincipalId.value.trim() === '') throw new Error('principalId 不能为空')
    if (workerGrantTenantId.value.trim() === '') throw new Error('tenantId 不能为空')
    const maxConcurrentTasks = Number(workerGrantMaxConcurrent.value)
    const maxQueuedTasks = Number(workerGrantMaxQueued.value)
    if (!Number.isInteger(maxConcurrentTasks) || maxConcurrentTasks < 1) throw new Error('并发数必须是正整数')
    if (!Number.isInteger(maxQueuedTasks) || maxQueuedTasks < 0) throw new Error('队列数必须是非负整数')
    await createWorkerGrant({
      groupId: workerGrantGroupId.value,
      principalId: workerGrantPrincipalId.value.trim(),
      tenantId: workerGrantTenantId.value.trim(),
      allowedCapabilities: workerGrantCapabilities.value.split(',').map(item => item.trim()).filter(Boolean),
      maxConcurrentTasks,
      maxQueuedTasks,
      priority: workerGrantPriority.value,
      expiresAt: futureTimestamp(workerGrantExpiresHours.value),
    })
    notice.value = '共享执行池授权已创建。'
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function revokeWorkerPoolGrant(grant: WorkerGrantView): Promise<void> {
  if (!window.confirm(`撤销共享执行池授权 ${grant.id}？`)) return
  busy.value = `revoke-worker:${grant.id}`
  error.value = ''
  try {
    await revokeWorkerGrant(grant.id)
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

</script>

<template>
  <article class="card team-authorization-panel">
    <div class="team-head">
      <div>
        <h3>团队授权</h3>
        <p class="muted small-note">
          只汇总与当前 TeamGroup 关联的授权。底层仍由 ApprovalGrant / TaskExecutionGrant 独立管理；
          WorkerGrant 属于 WorkerGroup，不在这里伪装成 Team 授权。
        </p>
      </div>
      <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '加载中…' : '刷新授权' }}</button>
    </div>
    <p v-if="error" class="error-text">{{ error }}</p>
    <p v-if="notice" class="success-text">{{ notice }}</p>

    <GrantGroupSection
      title="共享执行池授权"
      description="仅显示包含本团队成员的 shared WorkerGroup；WorkerGrant 底层仍属于 WorkerGroup。"
      :count="activeWorkerGrants.length"
      :empty-text="relatedWorkerGroups.length === 0 ? '本团队没有关联的 shared WorkerGroup，因此没有可展示的 WorkerGrant。' : '当前没有有效的共享执行池授权。'"
    >
      <ul class="grant-list">
        <GrantSummaryCard
          v-for="grant in activeWorkerGrants"
          :key="grant.id"
          :title="relatedWorkerGroups.find(group => group.id === grant.groupId)?.name ?? grant.groupId"
          :subtitle="`${grant.principalId} · ${grant.allowedCapabilities.join(', ') || 'all capabilities'}`"
        >
          <template #badges>
            <span class="pill pill-muted">{{ grant.priority }}</span>
            <GrantExpiryBadge :expires-at="grant.expiresAt" :enabled="grant.enabled" />
          </template>
          <span>concurrent {{ grant.maxConcurrentTasks }}</span>
          <span>queue {{ grant.maxQueuedTasks }}</span>
          <span>tenant {{ grant.tenantId }}</span>
          <template #actions>
            <button class="danger small" :disabled="busy !== ''" @click="revokeWorkerPoolGrant(grant)">撤销</button>
          </template>
        </GrantSummaryCard>
      </ul>
      <template #footer>
        <div v-if="relatedWorkerGroups.length > 0" class="grant-create-grid">
          <label>
            WorkerGroup
            <select v-model="workerGrantGroupId">
              <option value="">选择 shared WorkerGroup</option>
              <option v-for="group in relatedWorkerGroups" :key="group.id" :value="group.id">{{ group.name }}</option>
            </select>
          </label>
          <label>
            Principal ID
            <input v-model="workerGrantPrincipalId" placeholder="授权的 principal / 团队负责人" />
          </label>
          <label>
            Tenant ID
            <input v-model="workerGrantTenantId" placeholder="tenant 或 owner" />
          </label>
          <label>
            Capabilities
            <input v-model="workerGrantCapabilities" placeholder="留空表示继承 group capability" />
          </label>
          <label>
            并发
            <input v-model="workerGrantMaxConcurrent" inputmode="numeric" />
          </label>
          <label>
            队列
            <input v-model="workerGrantMaxQueued" inputmode="numeric" />
          </label>
          <label>
            Priority
            <select v-model="workerGrantPriority">
              <option value="normal">normal</option>
              <option value="high">high</option>
            </select>
          </label>
          <label>
            有效期（小时）
            <input v-model="workerGrantExpiresHours" inputmode="numeric" />
          </label>
          <button class="primary" :disabled="busy !== '' || workerGrantGroupId === ''" @click="createWorkerPoolGrant">
            {{ busy === 'create-worker' ? '创建中…' : '创建 WorkerGrant' }}
          </button>
        </div>
      </template>
    </GrantGroupSection>

    <div v-if="needsCoordinatorApprovalGrant" class="card warn-text small-note">
      当前 Coordinator（{{ agentLabel(props.team.coordinatorAgentId ?? '') }}）还没有有效的工具代批授权（ApprovalGrant）。
      Worker 的 Bash / 文件等 permission 请求会直接升级给用户审批。请在下方“工具代批授权”中选择该 Coordinator 作为 Grantee，
      并创建覆盖所需 tool kinds 与 low/medium 风险的授权；之后 Worker→Coordinator 的普通工具审批不再逐次打扰用户。
    </div>

    <GrantGroupSection
      title="工具代批授权"
      description="允许 coordinator 在限定工具/风险范围内代批 worker permission。"
      :count="activeApprovalGrants.length"
      empty-text="当前没有有效的工具代批授权。"
    >
      <ul class="grant-list">
        <GrantSummaryCard
          v-for="grant in activeApprovalGrants"
          :key="grant.grantId"
          :title="agentLabel(grant.granteeAgentId)"
          :subtitle="grant.scope.toolKinds.join(', ')"
        >
          <template #badges>
            <span class="pill pill-muted">risk {{ grant.scope.maxRisk }}</span>
            <GrantExpiryBadge :expires-at="grant.expiresAt" :revoked-at="grant.revokedAt" />
          </template>
          <span>used {{ grant.usedCount }}<template v-if="grant.maxUses !== undefined"> / {{ grant.maxUses }}</template></span>
          <template #actions>
            <button class="danger small" :disabled="busy !== ''" @click="revokeApproval(grant)">撤销</button>
          </template>
        </GrantSummaryCard>
      </ul>
      <template #footer>
        <div class="grant-create-grid">
          <label>
            Grantee
            <select v-model="approvalGranteeAgentId">
              <option value="">选择 Agent</option>
              <option v-for="agent in coordinatorCandidates" :key="agent.id" :value="agent.id">
                {{ agentOptionLabel(agent) }} · {{ agent.capabilityProfile?.teamTools ?? 'legacy' }}
              </option>
            </select>
          </label>
          <label>
            Tool kinds
            <input v-model="approvalToolKinds" placeholder="bash, edit" />
          </label>
          <label>
            Max risk
            <select v-model="approvalMaxRisk">
              <option value="low">low</option>
              <option value="medium">medium</option>
            </select>
          </label>
          <label>
            有效期（小时）
            <input v-model="approvalExpiresHours" inputmode="numeric" />
          </label>
          <button class="primary" :disabled="busy !== '' || approvalGranteeAgentId === ''" @click="createApproval">
            {{ busy === 'create-approval' ? '创建中…' : '创建代批授权' }}
          </button>
        </div>
      </template>
    </GrantGroupSection>

    <GrantGroupSection
      title="任务推进授权"
      description="允许 coordinator 在关联 Topic 中按风险/预算自动推进任务。"
      :count="activeExecutionGrants.length"
      :empty-text="team.topicId === undefined ? '该 TeamGroup 尚未关联 Topic，暂无任务推进授权。' : '当前没有有效的任务推进授权。'"
    >
      <ul class="grant-list">
        <GrantSummaryCard
          v-for="grant in activeExecutionGrants"
          :key="grant.grantId"
          :title="agentLabel(grant.granteeAgentId)"
          :subtitle="`topic ${grant.topicId}`"
        >
          <template #badges>
            <span class="pill pill-muted">risk {{ grant.allowedRisk }}</span>
            <GrantExpiryBadge :expires-at="grant.expiresAt" :revoked-at="grant.revokedAt" />
          </template>
          <span>used {{ grant.usedCount }}<template v-if="grant.maxUses !== undefined"> / {{ grant.maxUses }}</template></span>
          <template #actions>
            <button class="danger small" :disabled="busy !== ''" @click="revokeExecution(grant)">撤销</button>
          </template>
        </GrantSummaryCard>
      </ul>
      <template #footer>
        <div v-if="team.topicId !== undefined" class="grant-create-grid">
          <label>
            Grantee
            <select v-model="executionGranteeAgentId">
              <option value="">选择 Agent</option>
              <option v-for="agent in coordinatorCandidates" :key="agent.id" :value="agent.id">
                {{ agentOptionLabel(agent) }} · {{ agent.capabilityProfile?.teamTools ?? 'legacy' }}
              </option>
            </select>
          </label>
          <label>
            Allowed risk
            <select v-model="executionRisk">
              <option value="low">low</option>
              <option value="medium">medium</option>
            </select>
          </label>
          <label>
            有效期（小时）
            <input v-model="executionExpiresHours" inputmode="numeric" />
          </label>
          <button class="primary" :disabled="busy !== '' || executionGranteeAgentId === ''" @click="createExecution">
            {{ busy === 'create-execution' ? '创建中…' : '创建任务推进授权' }}
          </button>
        </div>
      </template>
    </GrantGroupSection>
  </article>
</template>

<style scoped>
.team-authorization-panel { display: flex; flex-direction: column; gap: 12px; }
.grant-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.grant-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.grant-create-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; align-items: end; }
.grant-create-grid label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
</style>

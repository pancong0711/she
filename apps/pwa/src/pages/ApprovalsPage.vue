<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  cancelApproval,
  loadApprovals,
  loadProposal,
  resolveApproval,
  retryProposalMaterialization,
  subscribeGatewayEvents,
  type AnyApprovalView,
  type ApprovalListQuery,
  type TaskProposalView,
} from '../api'
import { upsertApprovalInbox } from '../approval-inbox'

const emit = defineEmits<{
  openAuthorizations: []
}>()

const kind = ref<'' | 'permission' | 'task_execution'>('')
const status = ref<'' | 'pending' | 'approved' | 'denied' | 'expired' | 'cancelled' | 'reply_failed'>('pending')
const topicId = ref('')
const approvals = ref<readonly AnyApprovalView[]>([])
const selectedId = ref('')
const loading = ref(false)
const actionBusy = ref('')
const error = ref('')
const selectedProposal = ref<TaskProposalView | null>(null)
const proposalLoading = ref(false)
const proposalError = ref('')
const materializationBusy = ref(false)
let eventAbortController: AbortController | undefined
let proposalLoadSequence = 0
let proposalPollTimer: ReturnType<typeof setInterval> | undefined

const selected = computed(() => approvals.value.find(item => item.request.approvalId === selectedId.value) ?? approvals.value[0])
const pending = computed(() => selected.value?.status === 'pending')
const ownerGrantHint = computed(() => {
  const approval = selected.value
  if (approval === undefined || approval.status !== 'pending') return false
  return approval.request.kind === 'permission' && approval.request.routing?.target === 'owner'
})

function query(): ApprovalListQuery {
  return {
    ...(kind.value === '' ? {} : { kind: kind.value }),
    ...(status.value === '' ? {} : { status: status.value }),
    ...(topicId.value.trim() === '' ? {} : { topicId: topicId.value.trim() }),
  }
}

function syncProposalPolling(): void {
  if (proposalPollTimer !== undefined) {
    clearInterval(proposalPollTimer)
    proposalPollTimer = undefined
  }
  const state = selectedProposal.value?.workTaskMaterialization
  if (state === undefined || state.status === 'succeeded') return
  proposalPollTimer = setInterval(() => { void refreshSelectedProposal() }, 5_000)
}

function ensureSelection(): void {
  if (selectedId.value === '' || !approvals.value.some(item => item.request.approvalId === selectedId.value)) {
    selectedId.value = approvals.value[0]?.request.approvalId ?? ''
  }
}

async function refreshSelectedProposal(): Promise<void> {
  const approval = selected.value
  if (approval === undefined || approval.request.kind !== 'task_execution') {
    selectedProposal.value = null
    proposalError.value = ''
    proposalLoading.value = false
    if (proposalPollTimer !== undefined) {
      clearInterval(proposalPollTimer)
      proposalPollTimer = undefined
    }
    return
  }
  const proposalId = approval.request.payload.proposalId
  const sequence = ++proposalLoadSequence
  proposalLoading.value = true
  proposalError.value = ''
  try {
    const proposal = await loadProposal(proposalId)
    if (sequence === proposalLoadSequence) selectedProposal.value = proposal
  } catch (cause) {
    if (sequence === proposalLoadSequence) {
      selectedProposal.value = null
      proposalError.value = cause instanceof Error ? cause.message : String(cause)
    }
  } finally {
    if (sequence === proposalLoadSequence) {
      proposalLoading.value = false
      syncProposalPolling()
    }
  }
}

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    approvals.value = await loadApprovals(query())
    ensureSelection()
    await refreshSelectedProposal()
  } catch (cause) {
    approvals.value = []
    selectedId.value = ''
    selectedProposal.value = null
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

async function resolve(optionId: string, decision: 'approve' | 'reject'): Promise<void> {
  if (selected.value === undefined || !pending.value) return
  actionBusy.value = optionId
  error.value = ''
  try {
    await resolveApproval(selected.value.request.approvalId, { decision, optionId })
    await refresh()
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    // Resolution may have committed before a downstream WorkTask
    // materialization failure. Reload authoritative state, then keep the
    // actionable error visible instead of leaving a stale pending card.
    await refresh()
    error.value = message
  } finally {
    actionBusy.value = ''
  }
}

async function retryMaterialization(): Promise<void> {
  if (selectedProposal.value === null) return
  materializationBusy.value = true
  error.value = ''
  try {
    selectedProposal.value = await retryProposalMaterialization(selectedProposal.value.proposalId)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
    await refreshSelectedProposal()
  } finally {
    materializationBusy.value = false
  }
}

async function cancelSelected(): Promise<void> {
  if (selected.value === undefined || !pending.value) return
  actionBusy.value = 'cancel'
  error.value = ''
  try {
    await cancelApproval(selected.value.request.approvalId, { reason: 'cancelled in PWA approvals inbox' })
    await refresh()
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    await refresh()
    error.value = message
  } finally {
    actionBusy.value = ''
  }
}

function formatTime(value: number): string {
  return new Date(value).toLocaleString()
}

function riskClass(risk: string): string {
  return `risk-${risk}`
}

function statusClass(value: string): string {
  return `approval-status-${value}`
}

function handleApprovalEvent(approval: AnyApprovalView): void {
  approvals.value = upsertApprovalInbox(approvals.value, approval, query())
  ensureSelection()
  if (selected.value?.request.approvalId === approval.request.approvalId) {
    void refreshSelectedProposal()
  }
}

async function approvalEventLoop(signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      for await (const event of subscribeGatewayEvents(signal)) {
        if (event.type === 'approval') handleApprovalEvent(event.event.approval)
      }
    } catch (cause) {
      if (signal.aborted) return
      error.value = cause instanceof Error ? cause.message : String(cause)
      await new Promise(resolvePromise => setTimeout(resolvePromise, 2_000))
    }
  }
}

watch([kind, status], () => { void refresh() })
watch(() => selected.value?.request.approvalId, () => { void refreshSelectedProposal() })
onMounted(() => {
  void refresh()
  eventAbortController = new AbortController()
  void approvalEventLoop(eventAbortController.signal)
})
onBeforeUnmount(() => {
  eventAbortController?.abort()
  if (proposalPollTimer !== undefined) clearInterval(proposalPollTimer)
})
</script>

<template>
  <div class="approvals-page">
    <div class="card approvals-toolbar">
      <label>
        类型
        <select v-model="kind">
          <option value="">全部</option>
          <option value="permission">工具权限</option>
          <option value="task_execution">任务执行</option>
        </select>
      </label>
      <label>
        状态
        <select v-model="status">
          <option value="">全部</option>
          <option value="pending">待审批</option>
          <option value="approved">已批准</option>
          <option value="denied">已拒绝</option>
          <option value="cancelled">已取消</option>
          <option value="expired">已过期</option>
          <option value="reply_failed">回复失败</option>
        </select>
      </label>
      <label>
        Topic
        <input v-model="topicId" placeholder="可选 topicId" @keyup.enter="refresh" />
      </label>
      <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '加载中…' : '刷新' }}</button>
    </div>

    <p v-if="error" class="error-text">{{ error }}</p>

    <div class="approvals-layout">
      <div class="card approval-list">
        <h2>审批列表 · {{ approvals.length }}</h2>
        <p v-if="approvals.length === 0 && !loading" class="muted">当前筛选条件下没有审批。</p>
        <button
          v-for="approval in approvals"
          :key="approval.request.approvalId"
          class="approval-list-item"
          :class="{ active: selected?.request.approvalId === approval.request.approvalId }"
          @click="selectedId = approval.request.approvalId"
        >
          <span class="approval-kind">{{ approval.request.kind === 'permission' ? '工具权限' : '任务执行' }}</span>
          <strong>{{ approval.request.summary }}</strong>
          <span :class="['approval-status', statusClass(approval.status)]">{{ approval.status }}</span>
          <span class="muted">{{ formatTime(approval.request.requestedAt) }}</span>
        </button>
      </div>

      <div v-if="selected" class="card approval-detail">
        <div class="approval-frame">
          <div>
            <span class="approval-kind">{{ selected.request.kind === 'permission' ? 'Permission approval' : 'Task execution approval' }}</span>
            <h2>{{ selected.request.summary }}</h2>
          </div>
          <span :class="['risk-badge', riskClass(selected.request.risk)]">{{ selected.request.risk }}</span>
        </div>

        <div class="approval-fields">
          <div><span>状态</span><strong :class="statusClass(selected.status)">{{ selected.status }}</strong></div>
          <div><span>审批人</span><strong>{{ selected.request.requestedBy.kind }} · {{ selected.request.requestedBy.id }}</strong></div>
          <div><span>请求时间</span><strong>{{ formatTime(selected.request.requestedAt) }}</strong></div>
          <div v-if="selected.request.expiresAt"><span>过期时间</span><strong>{{ formatTime(selected.request.expiresAt) }}</strong></div>
          <div v-if="selected.request.context?.topicId"><span>Topic</span><strong>{{ selected.request.context.topicId }}</strong></div>
          <div v-if="selected.request.context?.taskId"><span>Task</span><strong>{{ selected.request.context.taskId }}</strong></div>
          <div v-if="selected.request.context?.teamGroupId"><span>Team</span><strong>{{ selected.request.context.teamGroupId }}</strong></div>
          <div v-if="selected.request.context?.delegatedByAgentId"><span>委派者</span><strong>{{ selected.request.context.delegatedByAgentId }}</strong></div>
          <div v-if="selected.request.routing"><span>路由</span><strong>{{ selected.request.routing.target }} · {{ selected.request.routing.reason }}</strong></div>
          <div v-if="selected.request.routing?.coordinatorAgentId"><span>Coordinator</span><strong>{{ selected.request.routing.coordinatorAgentId }}</strong></div>
          <div v-if="selected.request.routing?.grantId"><span>Grant</span><strong>{{ selected.request.routing.grantId }}</strong></div>
        </div>
        <p v-if="selected.request.routing?.detail" class="muted small-note">{{ selected.request.routing.detail }}</p>
        <div v-if="ownerGrantHint" class="card owner-grant-hint">
          <p class="small-note">
            该请求由 Owner 处理。若希望 Coordinator 以后在 Team 内代批 Worker 的工具权限，请在 Authorizations 中为当前 Coordinator 配置覆盖对应 tool kind 与风险等级的 ApprovalGrant（仅支持 low / medium）。
            <template v-if="selected.request.routing?.reason === 'risk_not_allowed'">
              当前请求风险为 {{ selected.request.risk }}，超过 ApprovalGrant 的 maxRisk 上限，因此不能由 Coordinator 代批。
            </template>
            <template v-else-if="selected.request.routing?.reason === 'no_approval_grant'">
              当前 Coordinator 没有有效的工具代批授权。
            </template>
          </p>
          <button class="secondary small" @click="emit('openAuthorizations')">打开 Authorizations 配置 Grant</button>
        </div>

        <div v-if="selected.request.kind === 'task_execution' && pending" class="card owner-grant-hint">
          <p class="small-note">
            若希望 Coordinator 在关联 Topic 中自动推进 WorkTask 提案，请在 Authorizations 配置 TaskExecutionGrant。
            TaskExecutionGrant 只影响任务推进，不用于 Bash / 文件等工具权限审批。
          </p>
          <button class="secondary small" @click="emit('openAuthorizations')">打开 Authorizations 配置 Grant</button>
        </div>

        <div v-if="selected.request.kind === 'permission'" class="approval-body">
          <h3>工具权限详情</h3>
          <div class="approval-fields">
            <div><span>工具</span><strong>{{ selected.request.payload.toolName }}</strong></div>
            <div><span>动作类型</span><strong>{{ selected.request.payload.action.kind }}</strong></div>
            <div><span>预览</span><strong><code>{{ selected.request.payload.actionPreview }}</code></strong></div>
            <div><span>Runtime</span><strong>{{ selected.request.payload.runtimeId }}</strong></div>
          </div>
          <p v-if="selected.request.policy" class="muted">
            策略：{{ selected.request.policy.decision }} · {{ selected.request.policy.ruleId }} · {{ selected.request.policy.reason }}
          </p>
        </div>

        <div v-else class="approval-body">
          <h3>任务执行详情</h3>
          <div class="approval-fields">
            <div><span>Proposal</span><strong>{{ selected.request.payload.proposalId }}</strong></div>
            <div v-if="selected.request.payload.goalSummary"><span>目标</span><strong>{{ selected.request.payload.goalSummary }}</strong></div>
            <div v-if="selected.request.payload.scopeSummary"><span>范围</span><strong>{{ selected.request.payload.scopeSummary }}</strong></div>
            <div v-if="selected.request.payload.planVersion"><span>Plan</span><strong>v{{ selected.request.payload.planVersion }}</strong></div>
            <div v-if="selected.request.payload.workTaskIds?.length"><span>WorkTasks</span><strong>{{ selected.request.payload.workTaskIds.join(', ') }}</strong></div>
          </div>
          <div class="materialization-state">
            <h3>WorkTask 物化</h3>
            <p v-if="proposalLoading" class="muted">正在读取 Proposal 物化状态…</p>
            <p v-else-if="proposalError" class="error-text">{{ proposalError }}</p>
            <template v-else-if="selectedProposal?.workTaskMaterialization">
              <div class="approval-fields">
                <div><span>状态</span><strong :class="['approval-status', statusClass(selectedProposal.workTaskMaterialization.status)]">{{ selectedProposal.workTaskMaterialization.status }}</strong></div>
                <div><span>尝试次数</span><strong>{{ selectedProposal.workTaskMaterialization.attempts }}</strong></div>
                <div><span>更新时间</span><strong>{{ formatTime(selectedProposal.workTaskMaterialization.updatedAt) }}</strong></div>
              </div>
              <p v-if="selectedProposal.workTaskMaterialization.lastError" class="error-text">
                {{ selectedProposal.workTaskMaterialization.lastError }}
              </p>
              <button
                v-if="selectedProposal.workTaskMaterialization.status === 'failed'"
                class="secondary"
                :disabled="materializationBusy"
                @click="retryMaterialization"
              >
                {{ materializationBusy ? '重试中…' : '重试创建 WorkTasks' }}
              </button>
            </template>
            <p v-else class="muted">本次审批未请求 WorkTask 物化，或物化尚未开始。</p>
          </div>
        </div>

        <div v-if="selected.resolution" class="approval-resolution">
          <strong>审批结果：{{ selected.resolution.decision }}</strong>
          <span>{{ selected.resolution.resolvedBy.kind }} · {{ selected.resolution.resolvedBy.id }}</span>
          <span>{{ formatTime(selected.resolution.resolvedAt) }}</span>
          <span v-if="selected.resolution.reason">{{ selected.resolution.reason }}</span>
        </div>

        <div v-if="pending" class="approval-actions">
          <button
            v-for="option in selected.request.options.filter(option => option.effect === 'approve' && option.scope === 'once')"
            :key="option.optionId"
            class="primary"
            :disabled="actionBusy !== ''"
            @click="resolve(option.optionId, 'approve')"
          >
            {{ option.label }}
          </button>
          <button
            v-for="option in selected.request.options.filter(option => option.effect === 'reject' && option.scope === 'once')"
            :key="option.optionId"
            class="danger"
            :disabled="actionBusy !== ''"
            @click="resolve(option.optionId, 'reject')"
          >
            {{ option.label }}
          </button>
          <button
            v-if="selected.request.kind === 'task_execution' || selected.request.options.some(option => option.effect === 'reject' || option.effect === 'cancel')"
            class="secondary"
            :disabled="actionBusy !== ''"
            @click="cancelSelected"
          >
            {{ actionBusy === 'cancel' ? '取消中…' : '取消审批' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.approvals-page { display: grid; gap: 16px; }
.approvals-toolbar { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; }
.approvals-toolbar label { display: grid; gap: 6px; font-size: 12px; color: var(--muted); }
.approvals-layout { display: grid; grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.4fr); gap: 16px; }
.approval-list { display: grid; gap: 8px; align-content: start; }
.approval-list-item { display: grid; gap: 3px; text-align: left; border: 1px solid var(--border); background: transparent; border-radius: 10px; padding: 10px; cursor: pointer; }
.approval-list-item.active { border-color: var(--accent); background: var(--surface-2); }
.approval-kind { font-size: 11px; letter-spacing: .04em; text-transform: uppercase; color: var(--muted); }
.approval-status { font-size: 12px; font-weight: 700; }
.approval-status-pending { color: #f5a524; }
.approval-status-approved, .approval-status-succeeded { color: #22c55e; }
.approval-status-denied, .approval-status-failed, .approval-status-reply_failed { color: #ef4444; }
.approval-frame { display: flex; justify-content: space-between; gap: 12px; }
.approval-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin: 12px 0; }
.approval-fields > div { display: grid; gap: 4px; }
.approval-fields span { font-size: 12px; color: var(--muted); }
.risk-badge { height: fit-content; border-radius: 999px; padding: 4px 10px; font-size: 12px; font-weight: 700; text-transform: uppercase; }
.risk-low { background: rgba(34, 197, 94, .15); color: #22c55e; }
.risk-medium { background: rgba(245, 165, 36, .15); color: #f5a524; }
.risk-high, .risk-critical { background: rgba(239, 68, 68, .15); color: #ef4444; }
.approval-body { border-top: 1px solid var(--border); padding-top: 12px; }
.materialization-state { border-top: 1px dashed var(--border); margin-top: 12px; padding-top: 12px; }
.approval-resolution { border-top: 1px solid var(--border); padding-top: 12px; display: flex; gap: 12px; flex-wrap: wrap; }
.approval-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 16px; }
@media (max-width: 1000px) { .approvals-layout { grid-template-columns: minmax(0, 1fr); } }
</style>

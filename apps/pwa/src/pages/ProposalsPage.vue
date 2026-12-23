<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type {
  AgentGroupView,
  ProposalLifecycleStatusView,
  ProposalListItemView,
  TaskProposalView,
  WorkspaceView,
} from '../api'
import {
  loadAgentGroups,
  loadManagedWorkspaces,
  loadProposal,
  loadProposals,
  retryProposalMaterialization,
} from '../api'

const emit = defineEmits<{
  openWorkTasks: []
  openApprovals: []
}>()

const PROPOSAL_STATUSES: readonly ProposalLifecycleStatusView[] = [
  'draft', 'proposed', 'approved', 'executing', 'deferred', 'completed', 'rejected', 'withdrawn', 'merged', 'superseded',
]

const workspaces = ref<readonly WorkspaceView[]>([])
const teams = ref<readonly AgentGroupView[]>([])
const proposals = ref<readonly ProposalListItemView[]>([])
const selectedId = ref('')
const selected = ref<TaskProposalView | null>(null)
const workspaceId = ref('')
const teamGroupId = ref('')
const status = ref<'' | ProposalLifecycleStatusView>('')
const query = ref('')
const loading = ref(false)
const detailLoading = ref(false)
const materializing = ref(false)
const error = ref('')
const detailError = ref('')

const selectedSummary = computed(() => proposals.value.find(item => item.proposalId === selectedId.value))
const materialization = computed(() => selected.value?.workTaskMaterialization)
const acceptanceMet = computed(() =>
  (selected.value?.acceptanceCriteria ?? []).filter(item => item.status === 'met').length)
const canRetryMaterialization = computed(() => {
  if (selected.value === null || materializing.value) return false
  if (materialization.value !== undefined) return materialization.value.status !== 'succeeded'
  return selected.value.latestApproval?.status === 'approved'
})

async function loadReferences(): Promise<void> {
  try {
    const [workspaceRows, groupRows] = await Promise.all([loadManagedWorkspaces(), loadAgentGroups()])
    workspaces.value = workspaceRows
    teams.value = groupRows.filter(group => group.kind === 'team' && group.archivedAt === undefined)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    proposals.value = await loadProposals({
      ...(workspaceId.value === '' ? {} : { workspaceId: workspaceId.value }),
      ...(teamGroupId.value === '' ? {} : { teamGroupId: teamGroupId.value }),
      ...(status.value === '' ? {} : { statuses: [status.value] }),
      ...(query.value.trim() === '' ? {} : { query: query.value.trim() }),
    })
    if (selectedId.value !== '' && !proposals.value.some(item => item.proposalId === selectedId.value)) {
      selectedId.value = ''
      selected.value = null
    }
  } catch (cause) {
    proposals.value = []
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

async function selectProposal(proposalId: string): Promise<void> {
  selectedId.value = proposalId
  detailLoading.value = true
  detailError.value = ''
  try {
    selected.value = await loadProposal(proposalId)
  } catch (cause) {
    selected.value = null
    detailError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    detailLoading.value = false
  }
}

async function retryMaterialization(): Promise<void> {
  if (selected.value === null || materializing.value) return
  materializing.value = true
  detailError.value = ''
  try {
    selected.value = await retryProposalMaterialization(selected.value.proposalId)
    await refresh()
  } catch (cause) {
    detailError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    materializing.value = false
  }
}

function workspaceLabel(id: string | undefined): string {
  if (id === undefined || id === '') return '未绑定 Workspace'
  return workspaces.value.find(item => item.id === id)?.name ?? id
}

function teamLabel(id: string | undefined): string {
  if (id === undefined || id === '') return '无 Team'
  return teams.value.find(item => item.id === id)?.name ?? id
}

function formatTime(value: number | undefined): string {
  return value === undefined ? '-' : new Date(value).toLocaleString()
}

function proposalStatusClass(value: string): string {
  return `proposal-status-${value}`
}

function proposalRiskClass(value: string): string {
  return `proposal-risk-${value}`
}

watch([workspaceId, teamGroupId, status], () => { void refresh() })
onMounted(async () => {
  await loadReferences()
  await refresh()
})
</script>

<template>
  <div class="proposals-page">
    <div class="card proposals-toolbar">
      <div>
        <h2>Proposals</h2>
        <p class="muted">TaskProposal 按 Workspace / Team 硬范围查看；Topic 仅作可选标签，不参与执行或审批边界。</p>
      </div>
      <label>
        Workspace
        <select v-model="workspaceId">
          <option value="">全部 Workspace</option>
          <option v-for="workspace in workspaces" :key="workspace.id" :value="workspace.id">
            {{ workspace.name }} · {{ workspace.id }}
          </option>
        </select>
      </label>
      <label>
        Team
        <select v-model="teamGroupId">
          <option value="">全部 Team</option>
          <option v-for="team in teams" :key="team.id" :value="team.id">{{ team.name }} · {{ team.id }}</option>
        </select>
      </label>
      <label>
        状态
        <select v-model="status">
          <option value="">全部</option>
          <option v-for="item in PROPOSAL_STATUSES" :key="item" :value="item">{{ item }}</option>
        </select>
      </label>
      <label>
        搜索
        <input v-model="query" placeholder="标题 / Proposal ID" @keyup.enter="refresh" />
      </label>
      <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '加载中…' : '刷新' }}</button>
    </div>

    <p v-if="error" class="error-text">{{ error }}</p>
    <p v-else class="muted small-note">
      {{ workspaceId === '' ? '全部 Workspace' : workspaceLabel(workspaceId) }} · {{ teamGroupId === '' ? '全部 Team' : teamLabel(teamGroupId) }} · {{ proposals.length }} 个 Proposal
    </p>

    <div class="proposals-layout">
      <div class="card proposal-list">
        <p v-if="loading" class="muted small-note">正在加载 Proposal…</p>
        <p v-else-if="proposals.length === 0" class="muted">当前筛选条件下没有 Proposal。</p>
        <button
          v-for="item in proposals"
          :key="item.proposalId"
          type="button"
          class="proposal-row"
          :class="{ active: selectedId === item.proposalId }"
          @click="selectProposal(item.proposalId)"
        >
          <span class="proposal-row-head">
            <strong>{{ item.title }}</strong>
            <span :class="['pill', proposalStatusClass(item.status)]">{{ item.status }}</span>
          </span>
          <span class="proposal-row-meta">
            <code>{{ item.proposalId }}</code>
            <span :class="['risk-text', proposalRiskClass(item.risk)]">{{ item.risk }}</span>
            <span>Plan v{{ item.planVersion }}</span>
            <span>{{ formatTime(item.updatedAt) }}</span>
          </span>
          <span class="proposal-row-scope">
            Workspace：{{ workspaceLabel(item.workspaceId) }} · Team：{{ teamLabel(item.teamGroupId) }}
            <template v-if="item.topicId"> · 标签：{{ item.topicId }}</template>
          </span>
          <span v-if="item.approvalStatus" class="muted small-note">审批：{{ item.approvalStatus }}</span>
        </button>
      </div>

      <div class="card proposal-detail">
        <p v-if="selectedId === ''" class="muted">从左侧选择一个 Proposal 查看计划、验收标准与 WorkTask 物化状态。</p>
        <p v-else-if="detailLoading" class="muted">正在读取 Proposal 详情…</p>
        <p v-else-if="detailError" class="error-text">{{ detailError }}</p>
        <template v-else-if="selected">
          <div class="proposal-detail-head">
            <div>
              <span class="muted small-note">{{ selected.proposalId }}</span>
              <h2>{{ selected.title }}</h2>
            </div>
            <span :class="['pill', proposalStatusClass(selected.status)]">{{ selected.status }}</span>
          </div>

          <div class="proposal-fields">
            <div><span>Workspace</span><strong>{{ workspaceLabel(selected.workspaceId) }}</strong></div>
            <div><span>Team</span><strong>{{ teamLabel(selected.teamGroupId) }}</strong></div>
            <div><span>Topic 标签</span><strong>{{ selected.topicId || '无' }}</strong></div>
            <div><span>来源</span><strong>{{ selected.origin }}</strong></div>
            <div><span>风险</span><strong :class="proposalRiskClass(selected.risk)">{{ selected.risk }}</strong></div>
            <div><span>Plan</span><strong>v{{ selected.planVersion }} · {{ selected.planDigest.slice(0, 12) }}</strong></div>
            <div v-if="selected.parentTaskId"><span>父 Task</span><strong>{{ selected.parentTaskId }}</strong></div>
            <div v-if="selected.rootTaskId"><span>Root Task</span><strong>{{ selected.rootTaskId }}</strong></div>
            <div><span>审批</span><strong>{{ selected.latestApproval?.status ?? selected.approvalId ?? '未提交' }}</strong></div>
            <div><span>验收标准</span><strong>{{ acceptanceMet }}/{{ selected.acceptanceCriteria.length }} met</strong></div>
            <div><span>更新</span><strong>{{ formatTime(selected.updatedAt) }}</strong></div>
          </div>

          <section class="proposal-section">
            <h3>Motivation</h3>
            <p>{{ selected.motivation }}</p>
          </section>
          <section class="proposal-section">
            <h3>Goal / Scope</h3>
            <p><strong>Goal：</strong>{{ selected.goal }}</p>
            <p><strong>Scope：</strong>{{ selected.scope }}</p>
          </section>

          <section v-if="selected.acceptanceCriteria.length > 0" class="proposal-section">
            <h3>验收标准</h3>
            <ul class="proposal-list">
              <li v-for="criterion in selected.acceptanceCriteria" :key="criterion.criterionId">
                <span :class="['pill', criterion.status === 'met' ? 'succeeded' : criterion.status === 'waived' ? 'unknown' : '']">
                  {{ criterion.status ?? 'pending' }}
                </span>
                {{ criterion.description }}
              </li>
            </ul>
          </section>

          <section v-if="selected.plan.length > 0" class="proposal-section">
            <h3>Plan</h3>
            <ol class="proposal-list">
              <li v-for="(step, index) in selected.plan" :key="`${index}:${step.step}`">
                {{ step.step }}
                <small v-if="step.assigneeAgentId" class="muted">· {{ step.assigneeAgentId }}</small>
              </li>
            </ol>
          </section>

          <section v-if="selected.taskTreeDraft?.length" class="proposal-section">
            <h3>Task tree draft</h3>
            <ul class="proposal-list">
              <li v-for="node in selected.taskTreeDraft" :key="node.nodeId">
                <strong>{{ node.title }}</strong>
                <span class="muted"> · {{ node.nodeId }}{{ node.assigneeAgentId === undefined ? '' : ` · ${node.assigneeAgentId}` }}</span>
                <p class="muted small-note">{{ node.goal }}</p>
              </li>
            </ul>
          </section>

          <section class="proposal-section">
            <h3>WorkTask 物化</h3>
            <p v-if="materialization === undefined" class="muted small-note">
              {{ selected.latestApproval?.status === 'approved' ? '审批已通过，尚无 materialization 记录，可手动重试。' : '尚未产生 WorkTask 物化结果。' }}
            </p>
            <template v-else>
              <div class="proposal-fields">
                <div><span>状态</span><strong>{{ materialization.status }}</strong></div>
                <div><span>尝试次数</span><strong>{{ materialization.attempts }}</strong></div>
                <div><span>Approval</span><strong>{{ materialization.approvalId }}</strong></div>
                <div><span>更新时间</span><strong>{{ formatTime(materialization.updatedAt) }}</strong></div>
              </div>
              <p class="muted small-note">WorkTask IDs：{{ materialization.workTaskIds.join(', ') || '-' }}</p>
              <p v-if="materialization.lastError" class="error-text">{{ materialization.lastError }}</p>
            </template>
            <div class="proposal-actions">
              <button v-if="canRetryMaterialization" class="primary" :disabled="materializing" @click="retryMaterialization">
                {{ materializing ? '重试中…' : '重试 WorkTask 物化' }}
              </button>
              <button class="secondary" @click="emit('openWorkTasks')">打开 WorkTask 结果</button>
              <button class="secondary" @click="emit('openApprovals')">打开 Approvals</button>
            </div>
          </section>

          <p v-if="selectedSummary" class="muted small-note">
            列表摘要：{{ selectedSummary.status }} · 更新于 {{ formatTime(selectedSummary.updatedAt) }}
          </p>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.proposals-page { display: grid; gap: 16px; }
.proposals-toolbar { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; }
.proposals-toolbar > div { flex: 1 1 280px; }
.proposals-toolbar h2, .proposals-toolbar p { margin: 0; }
.proposals-toolbar label { display: grid; gap: 6px; font-size: 12px; color: var(--muted); }
.proposals-layout { display: grid; grid-template-columns: minmax(280px, 380px) minmax(0, 1fr); gap: 16px; align-items: start; }
.proposal-list { display: grid; gap: 8px; }
.proposal-row { display: grid; gap: 6px; width: 100%; text-align: left; border: 1px solid var(--border); border-radius: 10px; padding: 12px; background: transparent; color: inherit; cursor: pointer; }
.proposal-row.active { border-color: #0ea5e9; background: #0c4a6e33; }
.proposal-row-head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.proposal-row-head strong { overflow-wrap: anywhere; }
.proposal-row-meta, .proposal-row-scope { display: flex; flex-wrap: wrap; gap: 6px 12px; color: var(--muted); font-size: 12px; }
.proposal-detail { display: grid; gap: 14px; min-width: 0; }
.proposal-detail-head { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; }
.proposal-detail-head h2 { margin: 2px 0 0; overflow-wrap: anywhere; }
.proposal-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
.proposal-fields > div { display: grid; gap: 3px; border: 1px solid var(--border); border-radius: 10px; padding: 9px 10px; min-width: 0; }
.proposal-fields span { color: var(--muted); font-size: 11px; }
.proposal-fields strong { font-size: 12px; overflow-wrap: anywhere; }
.proposal-section { display: grid; gap: 8px; padding-top: 8px; border-top: 1px solid var(--border); }
.proposal-section h3 { margin: 0; }
.proposal-section p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.proposal-list { margin: 0; padding-left: 20px; display: grid; gap: 8px; overflow-wrap: anywhere; }
.proposal-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.risk-text { text-transform: uppercase; font-size: 11px; }
.proposal-risk-low { color: #22c55e; }
.proposal-risk-medium { color: #f5a524; }
.proposal-risk-high, .proposal-risk-critical { color: #ef4444; }
.proposal-status-approved, .proposal-status-completed { color: #22c55e; }
.proposal-status-proposed, .proposal-status-executing { color: #38bdf8; }
.proposal-status-rejected, .proposal-status-withdrawn, .proposal-status-superseded { color: #ef4444; }
.proposal-status-draft, .proposal-status-deferred, .proposal-status-merged { color: #94a3b8; }
@media (max-width: 860px) { .proposals-layout { grid-template-columns: 1fr; } }
</style>

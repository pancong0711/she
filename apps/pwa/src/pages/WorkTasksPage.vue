<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  executeWorkTask,
  loadTopics,
  loadWorkTaskResults,
  type TopicSummaryView,
  type WorkTaskResultItemView,
  type WorkTaskStatusView,
} from '../api'

const topics = ref<readonly TopicSummaryView[]>([])
const topicId = ref('')
const status = ref<'' | WorkTaskStatusView>('')
const query = ref('')
const includeChildTasks = ref(false)
const results = ref<readonly WorkTaskResultItemView[]>([])
const loading = ref(false)
const executingId = ref('')
const error = ref('')

const selectedTopic = computed(() => topics.value.find(topic => topic.id === topicId.value))

async function loadTopicList(): Promise<void> {
  try {
    topics.value = await loadTopics()
    if (topicId.value === '') topicId.value = topics.value[0]?.id ?? ''
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function refresh(): Promise<void> {
  if (topicId.value === '') {
    results.value = []
    return
  }
  loading.value = true
  error.value = ''
  try {
    results.value = await loadWorkTaskResults({
      topicId: topicId.value,
      ...(query.value.trim() === '' ? {} : { query: query.value.trim() }),
      ...(status.value === '' ? {} : { statuses: [status.value] }),
      includeChildTasks: includeChildTasks.value,
    })
  } catch (cause) {
    results.value = []
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

async function execute(item: WorkTaskResultItemView): Promise<void> {
  executingId.value = item.task.taskId
  error.value = ''
  try {
    await executeWorkTask(item.task.taskId)
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    executingId.value = ''
  }
}

function statusClass(value: WorkTaskStatusView): string {
  return `work-status-${value}`
}

function proposalProgressText(item: WorkTaskResultItemView): string {
  const progress = item.proposalProgress[0]
  if (progress === undefined) return '未关联 Proposal'
  return `任务 ${progress.linkedTasks.succeeded}/${progress.linkedTasks.total} · 验收 ${progress.acceptance.met}/${progress.acceptance.total}`
}

watch(topicId, () => { void refresh() })
watch([status, includeChildTasks], () => { void refresh() })
onMounted(async () => {
  await loadTopicList()
  await refresh()
})
</script>

<template>
  <div class="work-tasks-page">
    <div class="card work-toolbar">
      <div>
        <h2>WorkTask 结果</h2>
        <p class="muted">已批准 Proposal 物化出的 WorkTask、执行进度与结果摘要。</p>
      </div>
      <label>
        Topic
        <select v-model="topicId">
          <option value="">选择 Topic</option>
          <option v-for="topic in topics" :key="topic.id" :value="topic.id">{{ topic.title || topic.id }}</option>
        </select>
      </label>
      <label>
        状态
        <select v-model="status">
          <option value="">全部</option>
          <option value="approved">approved</option>
          <option value="queued">queued</option>
          <option value="running">running</option>
          <option value="needs_attention">needs_attention</option>
          <option value="succeeded">succeeded</option>
          <option value="failed">failed</option>
          <option value="cancelled">cancelled</option>
        </select>
      </label>
      <label>
        搜索
        <input v-model="query" placeholder="标题或 Proposal" @keyup.enter="refresh" />
      </label>
      <label class="inline-check">
        <input v-model="includeChildTasks" type="checkbox" />
        包含子任务
      </label>
      <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '加载中…' : '刷新' }}</button>
    </div>

    <p v-if="error" class="error-text">{{ error }}</p>
    <p v-if="selectedTopic" class="muted small-note">topic: <code>{{ selectedTopic.id }}</code></p>

    <div class="card result-list">
      <p v-if="!loading && results.length === 0" class="muted">当前 Topic 和筛选条件下没有 WorkTask。</p>
      <article v-for="item in results" :key="item.task.taskId" class="work-result">
        <div class="result-head">
          <div>
            <span class="muted small-note">{{ item.task.taskId }}</span>
            <h3>{{ item.task.title }}</h3>
          </div>
          <span :class="['pill', statusClass(item.task.status)]">{{ item.task.status }}</span>
        </div>
        <div class="work-meta">
          <span v-if="item.primaryProposalTitle">Proposal：{{ item.primaryProposalTitle }}</span>
          <span>Plan v{{ item.task.approvedPlanVersion }}</span>
          <span>{{ proposalProgressText(item) }}</span>
          <span v-if="item.task.artifactCount !== undefined">Artifacts：{{ item.task.artifactCount }}</span>
          <span v-if="item.task.executionTaskId">Agent Task：{{ item.task.executionTaskId }}</span>
        </div>
        <p v-if="item.task.resultSummary" class="result-summary">{{ item.task.resultSummary }}</p>
        <div v-if="item.task.status === 'approved' || item.task.status === 'needs_attention'" class="result-actions">
          <button class="primary" :disabled="executingId !== ''" @click="execute(item)">
            {{ executingId === item.task.taskId ? '提交执行中…' : '执行 WorkTask' }}
          </button>
        </div>
        <div v-if="item.task.proposalLinks?.length" class="proposal-links">
          <span v-for="link in item.task.proposalLinks" :key="`${link.proposalId}:${link.role}`" class="link-pill">
            {{ link.proposalId }} · {{ link.role }}
          </span>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
.work-tasks-page { display: grid; gap: 16px; }
.work-toolbar { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; }
.work-toolbar > div { flex: 1 1 280px; }
.work-toolbar h2, .work-toolbar p { margin: 0; }
.work-toolbar label { display: grid; gap: 6px; font-size: 12px; color: var(--muted); }
.work-toolbar .inline-check { display: flex; align-items: center; gap: 6px; padding-bottom: 7px; }
.result-list { display: grid; gap: 12px; }
.work-result { display: grid; gap: 10px; border: 1px solid var(--border); border-radius: 12px; padding: 14px; }
.result-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.result-head h3 { margin: 2px 0 0; }
.work-meta { display: flex; flex-wrap: wrap; gap: 6px 14px; color: var(--muted); font-size: 12px; }
.result-summary { margin: 0; white-space: pre-wrap; }
.result-actions { display: flex; gap: 8px; }
.proposal-links { display: flex; flex-wrap: wrap; gap: 6px; }
.link-pill { border: 1px solid var(--border); border-radius: 999px; padding: 3px 8px; font-size: 11px; color: var(--muted); }
.work-status-approved { color: #22c55e; }
.work-status-queued, .work-status-running { color: #f5a524; }
.work-status-succeeded { color: #22c55e; }
.work-status-failed, .work-status-cancelled { color: #ef4444; }
.work-status-needs_attention { color: #f97316; }
</style>

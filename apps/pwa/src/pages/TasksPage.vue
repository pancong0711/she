<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { CommunicationMessageView, GatewayTaskSnapshot, RuntimeActivityView, TaskDetailView } from '../api'
import {
  artifactDownloadUrl,
  cancelTaskRequest,
  clarifyTaskRequest,
  loadCommunications,
  loadRuntimeActivity,
  loadTaskDetail,
  invalidateQueries,
  loadTasks,
  retryTaskRequest,
  subscribeGatewayEvents,
} from '../api'
import { formatBytes, jsonPreview, relativeTime } from '../format'
import { createLivePoller, type LivePoller } from '../live-poll'

const props = defineProps<{
  readonly initialTaskId?: string | undefined
}>()

const emit = defineEmits<{
  openTask: [taskId: string]
  closeTask: []
  openSetup: []
}>()

const tasks = ref<readonly GatewayTaskSnapshot[]>([])
const runtimeActivity = ref<RuntimeActivityView | null>(null)
const selected = ref<TaskDetailView | null>(null)
const loading = ref(false)
const online = ref(false)
const error = ref('')
const detailError = ref('')
const busy = ref('')
const communications = ref<readonly CommunicationMessageView[]>([])
const clarificationText = ref('')
const clarificationBusy = ref(false)
const TASK_PAGE_SIZE = 50
const MAX_TASK_LIMIT = 500
const taskLimit = ref(TASK_PAGE_SIZE)
let poller: LivePoller | undefined
let eventAbort: AbortController | undefined
let eventRefreshTimer: ReturnType<typeof setTimeout> | undefined

const selectedTurns = computed(() => {
  const taskId = selected.value?.task.taskId
  if (taskId === undefined) return []
  return (runtimeActivity.value?.activeTurns ?? []).filter(turn => turn.taskId === taskId)
})
const selectedWaits = computed(() => {
  const taskId = selected.value?.task.taskId
  if (taskId === undefined) return []
  return (runtimeActivity.value?.activeWaits ?? []).filter(wait => wait.taskId === taskId)
})

const activeLanes = computed(() => {
  const groups = new Map<string, { topicId?: string; laneKey: string; statuses: string[]; tasks: string[] }>()
  for (const task of tasks.value) {
    if (!['queued', 'dispatching', 'submitted', 'running'].includes(task.status)) continue
    const laneKey = task.laneKey ?? 'serial'
    const key = `${task.topicId ?? 'unlabeled'}:${laneKey}`
    const item = groups.get(key) ?? {
      ...(task.topicId === undefined ? {} : { topicId: task.topicId }),
      laneKey,
      statuses: [],
      tasks: [],
    }
    item.statuses.push(task.status)
    item.tasks.push(task.taskId)
    groups.set(key, item)
  }
  return [...groups.values()]
})

const CANCEL_STATUSES = new Set(['queued', 'dispatching', 'submitted', 'running'])
const RETRY_STATUSES = new Set(['succeeded', 'failed', 'interrupted', 'needs_attention', 'cancelled'])

function canCancel(status: string): boolean {
  return CANCEL_STATUSES.has(status)
}

function canRetry(status: string): boolean {
  return RETRY_STATUSES.has(status)
}

async function refresh(silent = false, signal?: AbortSignal): Promise<void> {
  if (!silent) {
    loading.value = true
    error.value = ''
    // A user-triggered refresh or post-mutation reload must bypass the
    // short-lived read cache; background polls still benefit from it.
    invalidateQueries()
  }
  try {
    // The task endpoint itself proves control-plane reachability; avoid a
    // second health request on every Tasks page poll.
    const [items, runtime] = await Promise.all([
      loadTasks({ limit: taskLimit.value }, signal),
      loadRuntimeActivity(signal).catch(() => null),
    ])
    online.value = true
    tasks.value = items
    runtimeActivity.value = runtime
    error.value = ''
  } catch (cause) {
    online.value = false
    if (!silent) tasks.value = []
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!silent) loading.value = false
  }
}

function loadMoreTasks(): void {
  if (loading.value || taskLimit.value >= MAX_TASK_LIMIT) return
  taskLimit.value = Math.min(MAX_TASK_LIMIT, taskLimit.value + TASK_PAGE_SIZE)
  void refresh()
}

async function openTask(taskId: string): Promise<void> {
  busy.value = `detail:${taskId}`
  detailError.value = ''
  try {
    const [detail, messages] = await Promise.all([
      loadTaskDetail(taskId),
      loadCommunications({ taskId, limit: 100 }),
    ])
    selected.value = detail
    communications.value = messages
    clarificationText.value = ''
    emit('openTask', taskId)
  } catch (cause) {
    selected.value = null
    communications.value = []
    detailError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

function closeTask(): void {
  selected.value = null
  emit('closeTask')
}

async function cancelTask(taskId: string): Promise<void> {
  busy.value = `cancel:${taskId}`
  detailError.value = ''
  try {
    selected.value = await cancelTaskRequest(taskId, { reason: 'PWA cancel' })
    await refresh(true)
  } catch (cause) {
    detailError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function retryTask(task: GatewayTaskSnapshot): Promise<void> {
  busy.value = `retry:${task.taskId}`
  detailError.value = ''
  try {
    const result = await retryTaskRequest(task.taskId, { sessionMode: 'new' })
    await refresh(true)
    await openTask(result.task.taskId)
  } catch (cause) {
    detailError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function clarifyTask(taskId: string): Promise<void> {
  const text = clarificationText.value.trim()
  if (text === '' || clarificationBusy.value) return
  clarificationBusy.value = true
  detailError.value = ''
  try {
    selected.value = await clarifyTaskRequest(taskId, { text })
    clarificationText.value = ''
    communications.value = await loadCommunications({ taskId, limit: 100 })
    await refresh(true)
  } catch (cause) {
    detailError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    clarificationBusy.value = false
  }
}

function scheduleEventRefresh(): void {
  if (document.visibilityState === 'hidden' || eventRefreshTimer !== undefined) return
  eventRefreshTimer = setTimeout(() => {
    eventRefreshTimer = undefined
    // SSE is the source of truth for incremental updates; invalidate the
    // read cache so the coalesced refresh observes the new task state.
    invalidateQueries()
    void refresh(true)
  }, 300)
}

async function eventLoop(signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      for await (const event of subscribeGatewayEvents(signal, { tail: 'latest' })) {
        if (event.type === 'task') scheduleEventRefresh()
      }
    } catch {
      if (signal.aborted) return
      await new Promise<void>(resolve => setTimeout(resolve, 2_000))
    }
  }
}

onMounted(() => {
  void refresh().then(() => {
    if (props.initialTaskId !== undefined && props.initialTaskId !== '') void openTask(props.initialTaskId)
  })
  // Task lifecycle SSE drives incremental refreshes; the recursive poller is a
  // low-frequency safety net rather than the primary update path.
  eventAbort = new AbortController()
  void eventLoop(eventAbort.signal)
  poller = createLivePoller({
    intervalMs: 30_000,
    task: async signal => { await refresh(true, signal) },
  })
  poller.start()
})

onBeforeUnmount(() => {
  eventAbort?.abort()
  if (eventRefreshTimer !== undefined) clearTimeout(eventRefreshTimer)
  poller?.stop()
})

watch(() => props.initialTaskId, taskId => {
  if (taskId === undefined || taskId === '') {
    selected.value = null
    return
  }
  if (selected.value?.task.taskId !== taskId) void openTask(taskId)
})
</script>

<template>
  <section class="card">
    <div v-if="!online" class="offline-card compact">
      <h2>Tasks 需要控制面</h2>
      <p class="muted">{{ error || '先连接 companion 并启动 control plane。' }}</p>
      <button class="primary" @click="$emit('openSetup')">打开 Install &amp; Doctor</button>
    </div>
    <template v-else>
      <div class="section-head">
        <div>
          <h2>Tasks</h2>
          <p class="muted">查看 target、AgentSession、lane、artifact 与持久化事件时间线，并可取消或重试任务。</p>
        </div>
        <button class="secondary" :disabled="loading" @click="refresh()">刷新</button>
      </div>
      <p v-if="error" class="error-text">{{ error }}</p>
      <div v-if="activeLanes.length > 0" class="card wide lane-summary">
        <h3>Active lanes</h3>
        <div class="lane-grid">
          <div v-for="lane in activeLanes" :key="`${lane.topicId ?? 'unlabeled'}:${lane.laneKey}`" class="lane-card">
            <code>{{ lane.laneKey }}</code>
            <small>{{ lane.topicId ?? '未标注 Topic' }}</small>
            <span class="pill running">{{ lane.statuses.join(' / ') }}</span>
            <small>{{ lane.tasks.join(', ') }}</small>
          </div>
        </div>
      </div>
      <div v-if="runtimeActivity" class="card wide runtime-activity">
        <div class="section-head">
          <div>
            <h3>Runtime activity</h3>
            <p class="muted small-note">
              {{ runtimeActivity.activeTurns.length }} active turn(s) ·
              {{ runtimeActivity.activeWaits.length }} active durable wait(s) ·
              {{ runtimeActivity.mailboxActiveSessionIds.length }} mailbox turn(s)
            </p>
          </div>
          <span class="pill">checked {{ relativeTime(runtimeActivity.generatedAt) }}</span>
        </div>
        <div v-if="runtimeActivity.metrics" class="runtime-metrics small-note">
          <span><b>Locks</b> {{ runtimeActivity.metrics.activeSessionLocks }} session / {{ runtimeActivity.metrics.activeAgentSlots }} agent</span>
          <span><b>Cancellations</b> {{ runtimeActivity.metrics.cancellationRequests }} req ·
            {{ runtimeActivity.metrics.cancellationPersisted }} task(s) ·
            {{ runtimeActivity.metrics.cancellationIdempotent }} idempotent ·
            {{ runtimeActivity.metrics.cancellationSuccessRate === null ? '—' : `${Math.round(runtimeActivity.metrics.cancellationSuccessRate * 100)}%` }}</span>
          <span><b>Grace / forced</b> {{ runtimeActivity.metrics.cancellationGraceExpired }} / {{ runtimeActivity.metrics.forcedTurnReleases }}</span>
          <span><b>Wait timeouts</b> {{ runtimeActivity.metrics.waitTimeouts }}</span>
          <span><b>Runtime restarts</b> {{ runtimeActivity.metrics.runtimeRestarts }} · recovered {{ runtimeActivity.metrics.runtimeRestartRecoveries }}</span>
          <span><b>Lease recovery</b> {{ runtimeActivity.metrics.orphanLeaseRecoveries }} orphan / {{ runtimeActivity.metrics.expiredLeaseRecoveries }} expired</span>
        </div>
        <p v-if="runtimeActivity.activeTurns.length === 0 && runtimeActivity.activeWaits.length === 0" class="muted">
          当前没有活跃 turn 或等待；若 worker 空闲，新任务可立即执行。
        </p>
        <ul v-else class="muted small-note">
          <li v-for="turn in runtimeActivity.activeTurns" :key="turn.turnId">
            <span class="pill running">turn</span>
            <code>{{ turn.turnId }}</code> · source <b>{{ turn.source }}</b>
            · agent <code>{{ turn.agentId }}</code>
            <template v-if="turn.taskId"> · task <code>{{ turn.taskId }}</code></template>
            <template v-if="turn.sessionId"> · session <code>{{ turn.sessionId }}</code></template>
            · started {{ relativeTime(turn.startedAt) }} · last event {{ relativeTime(turn.lastEventAt) }}
          </li>
          <li v-for="wait in runtimeActivity.activeWaits" :key="wait.waitId">
            <span class="pill">{{ wait.kind }}</span>
            <code>{{ wait.waitId }}</code> · task <code>{{ wait.taskId }}</code>
            · agent <code>{{ wait.agentId }}</code> · {{ wait.status }}
            <template v-if="wait.deadlineAt"> · deadline {{ new Date(wait.deadlineAt).toLocaleString() }}</template>
            <template v-if="wait.reason"> · {{ wait.reason }}</template>
          </li>
        </ul>
      </div>
      <div class="support-table-wrap">
        <table class="support-table">
          <thead><tr><th>Status</th><th>Task</th><th>Target / Lane</th><th>Updated</th><th>Actions</th></tr></thead>
          <tbody>
            <tr v-for="task in tasks" :key="task.taskId">
              <td><span :class="['pill', task.status]">{{ task.status }}</span></td>
              <td>
                <button class="link-button" @click="openTask(task.taskId)"><strong>#{{ task.seq }} · {{ task.title?.trim() || task.excerpt || '未命名任务' }}</strong></button><br /><small>task {{ task.taskId }}</small>
                <p v-if="task.error" class="error-text small-note">错误：{{ task.error.message }} <span class="muted">({{ String((task.error.details as any)?.domainCode ?? task.error.code) }})</span></p>
              </td>
              <td><small>{{ task.agentId ?? '-' }}<br />{{ task.sandboxName ?? 'no sandbox' }} · {{ task.laneKey ?? 'serial' }}</small></td>
              <td>{{ relativeTime(task.updatedAt) }}</td>
              <td>
                <div class="job-actions">
                  <button class="secondary" @click="openTask(task.taskId)">详情</button>
                  <button v-if="canCancel(task.status)" class="secondary" :disabled="busy === `cancel:${task.taskId}`" @click="cancelTask(task.taskId)">取消</button>
                  <button v-if="canRetry(task.status)" class="secondary" :disabled="busy === `retry:${task.taskId}`" @click="retryTask(task)">重试</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="tasks.length >= taskLimit && taskLimit < MAX_TASK_LIMIT" class="job-actions">
        <button class="secondary" :disabled="loading" @click="loadMoreTasks">
          {{ loading ? '加载中…' : `加载更多（当前显示 ${tasks.length} 条）` }}
        </button>
      </div>
      <p v-if="detailError" class="error-text">{{ detailError }}</p>
      <div v-if="selected" class="topic-detail">
        <div class="section-head">
          <div>
            <h3>Task #{{ selected.task.seq }} · {{ selected.task.title?.trim() || '未命名任务' }}</h3>
            <p class="muted">task <code>{{ selected.task.taskId }}</code> · {{ selected.task.status }} · {{ selected.task.agentId ?? 'agent?' }}</p>
          </div>
          <button class="secondary" @click="closeTask">关闭详情</button>
        </div>
        <div class="grid">
          <article class="card wide">
            <h3>执行目标</h3>
            <div class="health-grid">
              <div><span>topic</span><b>{{ selected.topic?.title ?? '-' }} · {{ selected.topic?.id ?? '-' }}</b></div>
              <div><span>agent</span><b>{{ selected.task.agentId ?? '-' }}</b></div>
              <div><span>sandbox</span><b>{{ selected.task.sandboxName ?? '-' }}</b></div>
              <div><span>session</span><b>{{ selected.task.agentSessionId ?? '-' }}</b></div>
              <div><span>external session</span><b>{{ selected.session?.externalSessionId ?? '-' }}</b></div>
              <div><span>session state</span><b>{{ selected.session?.state ?? '-' }}</b></div>
              <div><span>parent task</span><b><code>{{ selected.task.parentTaskId ?? '-' }}</code></b></div>
              <div><span>root task</span><b><code>{{ selected.task.rootTaskId ?? '-' }}</code></b></div>
              <div><span>result path</span><b><code>{{ selected.task.resultPath ?? '-' }}</code></b></div>
              <div><span>lane</span><b><code>{{ selected.task.laneKey ?? 'serial' }}</code></b></div>
              <div><span>mode</span><b>{{ selected.task.sessionMode ?? '-' }}</b></div>
              <div v-if="selected.lease"><span>lease</span><b><code>{{ selected.lease.id }}</code> · {{ selected.lease.ownerId }}</b></div>
              <div v-if="selected.lease"><span>lease expiry</span><b>{{ relativeTime(selected.lease.expiresAt) }} · TTL {{ selected.lease.ttlMs }}ms</b></div>
              <div><span>started / finished</span><b>{{ relativeTime(selected.task.startedAt) }} / {{ relativeTime(selected.task.finishedAt) }}</b></div>
            </div>
            <div class="runtime-selected small-note">
              <template v-if="selectedTurns.length > 0 || selectedWaits.length > 0">
                <div v-for="turn in selectedTurns" :key="turn.turnId">
                  <span class="pill running">active turn</span>
                  <code>{{ turn.turnId }}</code> · source <b>{{ turn.source }}</b>
                  · holding agent slot {{ turn.holdingAgentSlot ? 'yes' : 'no' }}
                  · started {{ relativeTime(turn.startedAt) }} · last event {{ relativeTime(turn.lastEventAt) }}
                </div>
                <div v-for="wait in selectedWaits" :key="wait.waitId">
                  <span class="pill">{{ wait.kind }} wait</span>
                  <code>{{ wait.waitId }}</code> · {{ wait.status }}
                  <template v-if="wait.deadlineAt"> · deadline {{ new Date(wait.deadlineAt).toLocaleString() }}</template>
                  <template v-if="wait.reason"> · {{ wait.reason }}</template>
                </div>
              </template>
              <span v-else class="muted">当前没有该任务的活跃 turn 或 durable wait。</span>
            </div>
            <div class="job-actions">
              <button v-if="canCancel(selected.task.status)" class="secondary" :disabled="busy === `cancel:${selected.task.taskId}`" @click="cancelTask(selected.task.taskId)">
                {{ busy === `cancel:${selected.task.taskId}` ? '取消中…' : '取消任务' }}
              </button>
              <button v-if="canRetry(selected.task.status)" class="secondary" :disabled="busy === `retry:${selected.task.taskId}`" @click="retryTask(selected.task)">重试为新任务</button>
            </div>
            <p v-if="canCancel(selected.task.status)" class="muted small-note">
              取消入口：本按钮、Gateway <code>/cancel {{ selected.task.taskId }}</code> 或 <code>POST /v1/tasks/{{ selected.task.taskId }}/cancel</code>；宿主会中止 runtime、释放锁并在宽限期后强制清理无响应 turn。
            </p>
            <div v-if="selected.task.status === 'needs_attention'" class="gateway-form">
              <label>
                Secretary clarification
                <textarea v-model="clarificationText" rows="3" placeholder="向 worker 补充继续执行所需的信息…" />
              </label>
              <button class="primary" :disabled="clarificationBusy || clarificationText.trim() === ''" @click="clarifyTask(selected.task.taskId)">
                {{ clarificationBusy ? '提交中…' : '提交 clarification 并重新排队' }}
              </button>
            </div>
          </article>
          <article v-if="selected.toolActivity && selected.toolActivity.total > 0" class="card">
            <h3>Tool activity</h3>
            <p class="muted small-note">
              {{ selected.toolActivity.total }} call(s) ·
              {{ selected.toolActivity.completed }} completed ·
              {{ selected.toolActivity.failed }} failed ·
              {{ selected.toolActivity.running }} running
              <template v-if="selected.toolActivity.totalDurationMs !== undefined">
                · total {{ selected.toolActivity.totalDurationMs }}ms
              </template>
            </p>
            <ul class="task-list">
              <li v-for="tool in selected.toolActivity.byTool" :key="tool.toolName">
                <code>{{ tool.toolName }}</code> · {{ tool.count }} call(s)
                <template v-if="tool.failed > 0"> · {{ tool.failed }} failed</template>
                <template v-if="tool.totalDurationMs !== undefined"> · {{ tool.totalDurationMs }}ms</template>
              </li>
            </ul>
            <p class="muted small-note">由宿主按 toolCallId 聚合；不包含工具入参、结果原文或 secret。</p>
          </article>
          <article class="card">
            <h3>Artifacts</h3>
            <p v-if="selected.artifacts.length === 0" class="muted">没有 artifact。</p>
            <ul v-else class="task-list">
              <li v-for="artifact in selected.artifacts" :key="artifact.id">
                <a :href="artifactDownloadUrl(artifact.id)" target="_blank" rel="noreferrer">{{ artifact.fileName }}</a>
                <small>{{ formatBytes(artifact.bytes) }}</small>
              </li>
            </ul>
          </article>
          <article class="card wide">
            <h3>Communication Log</h3>
            <p v-if="communications.length === 0" class="muted">没有关联 communication。</p>
            <ul v-else class="task-list">
              <li v-for="message in communications" :key="message.id">
                <span class="pill">{{ message.kind }}</span>
                <div>
                  <small>
                    {{ message.state }} · {{ message.priority }} · {{ relativeTime(message.createdAt) }}
                    · {{ message.senderAgentId ?? 'user' }} → {{ message.recipientAgentId ?? '?' }}
                  </small>
                  <p>{{ message.summary ?? '' }}</p>
                </div>
              </li>
            </ul>
          </article>
          <article class="card wide">
            <h3>事件时间线</h3>
            <p v-if="selected.events.length === 0" class="muted">没有持久化事件。</p>
            <ul v-else class="task-list">
              <li v-for="event in selected.events" :key="event.eventId">
                <span class="pill">{{ event.type }}</span>
                <div>
                  <small>{{ event.cursor }} · {{ relativeTime(event.occurredAt) }}</small>
                  <pre class="task-event-json"><code>{{ jsonPreview(event.payload) }}</code></pre>
                </div>
              </li>
            </ul>
          </article>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.lane-summary { margin-top: 12px; }
.lane-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0.75rem; }
.lane-card { display: flex; flex-direction: column; gap: 0.35rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 10px; min-width: 0; }
.runtime-metrics { display: flex; flex-wrap: wrap; gap: 0.45rem 1rem; margin: 0.55rem 0; padding: 0.55rem 0.7rem; border: 1px solid var(--border); border-radius: 10px; }
.runtime-metrics span { white-space: nowrap; }
.runtime-selected { display: grid; gap: 0.4rem; margin: 0.65rem 0; padding: 0.55rem 0.7rem; border: 1px solid var(--border); border-radius: 10px; }
</style>

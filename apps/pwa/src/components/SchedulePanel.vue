<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AgentGroupView, AgentInstanceView, CreateScheduleRequest, ScheduleDetailView, ScheduleTriggerView, ScheduleView, TopicSummaryView, WorkspaceView } from '../api'
import {
  createSchedule,
  loadAgentGroups,
  loadManagedWorkspaces,
  loadSchedule,
  loadSchedules,
  pauseSchedule,
  resumeSchedule,
  runScheduleNow,
} from '../api'
import { agentReferenceForId } from '../agent-identity'
import { createLivePoller, type LivePoller } from '../live-poll'

const props = defineProps<{
  readonly topics: readonly TopicSummaryView[]
  readonly agents: readonly AgentInstanceView[]
  readonly initialScheduleId?: string
}>()
const emit = defineEmits<{
  openTask: [taskId: string]
  openSchedule: [scheduleId: string]
  closeSchedule: []
}>()

const workspaces = ref<readonly WorkspaceView[]>([])
const teams = ref<readonly AgentGroupView[]>([])
const schedules = ref<readonly ScheduleView[]>([])
const selected = ref<ScheduleDetailView | null>(null)
const filterWorkspaceId = ref('')
const filterTeamGroupId = ref('')
const loading = ref(false)
const busy = ref('')
const error = ref('')
const message = ref('')
const formOpen = ref(false)
let livePoller: LivePoller | undefined

const draft = ref({
  workspaceId: '',
  teamGroupId: '',
  /** Optional Topic label only; never required for scheduling. */
  topicId: '',
  title: '',
  request: '',
  triggerType: 'cron' as 'once' | 'interval' | 'cron',
  cron: '0 9 * * 1-5',
  timezone: 'Asia/Shanghai',
  everyMinutes: 60,
  at: '',
  agentId: '',
  sessionMode: 'new' as 'new' | 'reuse' | 'resume',
  missedRunPolicy: 'run_once' as 'skip' | 'run_once',
})

const availableAgents = computed(() => props.agents.filter(agent => agent.enabled))
const selectedWorkspace = computed(() => workspaces.value.find(workspace => workspace.id === draft.value.workspaceId))
const selectedTeam = computed(() => teams.value.find(team => team.id === draft.value.teamGroupId))

function scheduleAgentLabel(agentId: string | undefined): string {
  return agentReferenceForId(agentId, props.agents, 'topic default')
}
const selectedTopic = computed(() => props.topics.find(topic => topic.id === draft.value.topicId))

async function refresh(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    schedules.value = await loadSchedules({
      ...(filterWorkspaceId.value === '' ? {} : { workspaceId: filterWorkspaceId.value }),
      ...(filterTeamGroupId.value === '' ? {} : { teamGroupId: filterTeamGroupId.value }),
      limit: 200,
    })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

async function refreshLive(signal?: AbortSignal): Promise<void> {
  if (busy.value !== '') return
  try {
    schedules.value = await loadSchedules({
      ...(filterWorkspaceId.value === '' ? {} : { workspaceId: filterWorkspaceId.value }),
      ...(filterTeamGroupId.value === '' ? {} : { teamGroupId: filterTeamGroupId.value }),
      limit: 200,
    }, signal)
    if (selected.value !== null) selected.value = await loadSchedule(selected.value.schedule.id, signal)
  } catch {
    // Keep the last successful snapshot; the manual refresh path reports errors.
  }
}

async function openDetail(scheduleId: string): Promise<void> {
  busy.value = `detail:${scheduleId}`
  error.value = ''
  try {
    selected.value = await loadSchedule(scheduleId)
    emit('openSchedule', scheduleId)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

function closeDetail(): void {
  selected.value = null
  emit('closeSchedule')
}

function defaultTitle(): string {
  return draft.value.request.trim().slice(0, 40)
}

function triggerFromDraft(): ScheduleTriggerView {
  if (draft.value.triggerType === 'once') {
    const at = Date.parse(draft.value.at)
    if (!Number.isSafeInteger(at) || at <= 0) throw new Error('请填写有效的执行时间')
    return { type: 'once', at }
  }
  if (draft.value.triggerType === 'interval') {
    if (!Number.isFinite(draft.value.everyMinutes) || draft.value.everyMinutes < 1) throw new Error('间隔必须至少 1 分钟')
    return { type: 'interval', everyMs: Math.round(draft.value.everyMinutes * 60_000) }
  }
  return {
    type: 'cron',
    expression: draft.value.cron.trim(),
    timezone: draft.value.timezone.trim() || 'UTC',
  }
}

async function submitCreate(): Promise<void> {
  if (busy.value !== '') return
  busy.value = 'create'
  error.value = ''
  message.value = ''
  try {
    if (draft.value.workspaceId === '' && draft.value.topicId === '') {
      throw new Error('请选择 Workspace（Topic 只作可选标签）')
    }
    if (draft.value.request.trim() === '') throw new Error('Prompt 不能为空')
    const input: CreateScheduleRequest = {
      ...(draft.value.workspaceId === '' ? {} : { workspaceId: draft.value.workspaceId }),
      ...(draft.value.teamGroupId === '' ? {} : { teamGroupId: draft.value.teamGroupId }),
      ...(draft.value.topicId.trim() === '' ? {} : { topicId: draft.value.topicId.trim() }),
      title: draft.value.title.trim() || defaultTitle(),
      request: draft.value.request.trim(),
      trigger: triggerFromDraft(),
      missedRunPolicy: draft.value.missedRunPolicy,
      ...(draft.value.agentId === '' ? {} : { agentId: draft.value.agentId }),
      sessionMode: draft.value.sessionMode,
    }
    const detail = await createSchedule(input)
    selected.value = detail
    formOpen.value = false
    draft.value.request = ''
    draft.value.title = ''
    message.value = 'Schedule 已创建。'
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function action(scheduleId: string, kind: 'pause' | 'resume' | 'run-now'): Promise<void> {
  if (busy.value !== '') return
  busy.value = `${kind}:${scheduleId}`
  error.value = ''
  message.value = ''
  try {
    selected.value = kind === 'pause'
      ? await pauseSchedule(scheduleId)
      : kind === 'resume'
        ? await resumeSchedule(scheduleId)
        : await runScheduleNow(scheduleId)
    message.value = kind === 'run-now' ? '已派发一次任务。' : kind === 'pause' ? 'Schedule 已暂停。' : 'Schedule 已恢复。'
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

function fmt(value: number | null | undefined): string {
  if (value === null || value === undefined) return '-'
  return new Date(value).toLocaleString()
}

function triggerLabel(schedule: ScheduleView): string {
  const trigger = schedule.trigger
  if (trigger.type === 'once') return `once · ${fmt(trigger.at)}`
  if (trigger.type === 'interval') return `every ${Math.round(trigger.everyMs / 60_000)} min`
  return `cron ${trigger.expression} · ${trigger.timezone}`
}

async function loadReferences(): Promise<void> {
  try {
    const [workspaceRows, groupRows] = await Promise.all([loadManagedWorkspaces(), loadAgentGroups()])
    workspaces.value = workspaceRows
    teams.value = groupRows.filter(group => group.kind === 'team' && group.archivedAt === undefined)
    if (draft.value.workspaceId === '') draft.value.workspaceId = workspaceRows[0]?.id ?? ''
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

onMounted(() => {
  if (props.agents.length > 0) draft.value.agentId = availableAgents.value[0]?.id ?? ''
  void (async () => {
    await loadReferences()
    await refresh()
    if (props.initialScheduleId !== undefined && props.initialScheduleId !== '') await openDetail(props.initialScheduleId)
  })()
  livePoller = createLivePoller({ task: refreshLive, intervalMs: 15_000 })
  livePoller.start()
})

onBeforeUnmount(() => {
  livePoller?.stop()
})

watch([filterWorkspaceId, filterTeamGroupId], () => { void refresh() })

watch(() => props.initialScheduleId, scheduleId => {
  if (scheduleId === undefined || scheduleId === '') {
    selected.value = null
    return
  }
  if (selected.value?.schedule.id !== scheduleId) void openDetail(scheduleId)
})
</script>

<template>
  <section class="schedules-page">
    <div class="card">
      <div class="section-heading">
        <div>
          <h2>Schedules</h2>
          <p class="muted">周期或一次性触发标准 Task；每次触发都走同一 Agent、Session、Lane、Lease、Event 与 Artifact 链路。</p>
        </div>
        <button class="primary" @click="formOpen = !formOpen">{{ formOpen ? '收起表单' : '新建 Schedule' }}</button>
      </div>
      <p v-if="error" class="error-text">{{ error }}</p>
      <p v-if="message" class="success-text">{{ message }}</p>

      <div v-if="formOpen" class="schedule-form">
        <label>Workspace
          <select v-model="draft.workspaceId">
            <option value="">选择 Workspace</option>
            <option v-for="workspace in workspaces" :key="workspace.id" :value="workspace.id">{{ workspace.name }} · {{ workspace.id }}</option>
          </select>
        </label>
        <label>Team（可选）
          <select v-model="draft.teamGroupId">
            <option value="">不指定 Team</option>
            <option v-for="team in teams" :key="team.id" :value="team.id">{{ team.name }} · {{ team.id }}</option>
          </select>
        </label>
        <label>Topic 标签（可选）
          <select v-model="draft.topicId">
            <option value="">不归类 / 隐藏占位</option>
            <option v-for="topic in topics" :key="topic.id" :value="topic.id">{{ topic.title }} · {{ topic.id }}</option>
          </select>
        </label>
        <label>标题
          <input v-model="draft.title" placeholder="可留空，默认取 Prompt 前 40 字" />
        </label>
        <label class="wide">Prompt
          <textarea v-model="draft.request" rows="4" placeholder="每次触发时执行的完整 Prompt"></textarea>
        </label>
        <label>触发类型
          <select v-model="draft.triggerType">
            <option value="cron">Cron</option>
            <option value="interval">Interval</option>
            <option value="once">Once</option>
          </select>
        </label>
        <template v-if="draft.triggerType === 'cron'">
          <label>Cron（5 段）
            <input v-model="draft.cron" placeholder="0 9 * * 1-5" />
          </label>
          <label>Timezone
            <input v-model="draft.timezone" placeholder="Asia/Shanghai" />
          </label>
        </template>
        <template v-else-if="draft.triggerType === 'interval'">
          <label>间隔（分钟）
            <input v-model.number="draft.everyMinutes" type="number" min="1" />
          </label>
        </template>
        <template v-else>
          <label>执行时间
            <input v-model="draft.at" type="datetime-local" />
          </label>
        </template>
        <label>Agent
          <select v-model="draft.agentId">
            <option value="">Workspace 默认 Agent</option>
            <option v-for="agent in availableAgents" :key="agent.id" :value="agent.id">{{ agent.displayName }} ({{ agent.id }}) · {{ agent.runtime }}</option>
          </select>
        </label>
        <label>Session 模式
          <select v-model="draft.sessionMode">
            <option value="new">每次新建 session</option>
            <option value="reuse">复用最近 session</option>
            <option value="resume">恢复最近 session</option>
          </select>
        </label>
        <label>Missed run
          <select v-model="draft.missedRunPolicy">
            <option value="run_once">补跑一次</option>
            <option value="skip">跳过</option>
          </select>
        </label>
        <div class="wide schedule-form-actions">
          <button class="primary" :disabled="busy === 'create'" @click="submitCreate">{{ busy === 'create' ? '创建中…' : '创建 Schedule' }}</button>
          <span v-if="selectedWorkspace || selectedTeam || selectedTopic" class="muted">
            {{ selectedWorkspace?.name ?? '未选择 Workspace' }}
            <template v-if="selectedTeam"> · {{ selectedTeam.name }}</template>
            <template v-if="selectedTopic"> · 标签 {{ selectedTopic.title }}</template>
          </span>
        </div>
      </div>

      <div class="schedule-filters">
        <label>筛选 Workspace
          <select v-model="filterWorkspaceId">
            <option value="">全部 Workspace</option>
            <option v-for="workspace in workspaces" :key="workspace.id" :value="workspace.id">{{ workspace.name }} · {{ workspace.id }}</option>
          </select>
        </label>
        <label>筛选 Team
          <select v-model="filterTeamGroupId">
            <option value="">全部 Team</option>
            <option v-for="team in teams" :key="team.id" :value="team.id">{{ team.name }} · {{ team.id }}</option>
          </select>
        </label>
      </div>

      <p v-if="loading" class="muted">加载中…</p>
      <p v-else-if="schedules.length === 0" class="muted">当前 Workspace / Team 筛选下没有 Schedule。创建后会由 scheduler leader 派发任务。</p>
      <div v-else class="support-table-wrap">
        <table class="support-table">
          <thead><tr><th>Schedule</th><th>状态</th><th>触发</th><th>下次运行</th><th>目标</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="schedule in schedules" :key="schedule.id">
              <td><button class="link-button" @click="openDetail(schedule.id)">{{ schedule.title }}</button><br /><small class="muted"><code>{{ schedule.id }}</code></small></td>
              <td><span class="pill" :class="schedule.status">{{ schedule.status }}</span></td>
              <td>{{ triggerLabel(schedule) }}</td>
              <td>{{ fmt(schedule.nextRunAt) }}</td>
              <td>
                {{ scheduleAgentLabel(schedule.agentId) }}
                <br /><small class="muted">{{ schedule.workspaceId ?? selectedWorkspace?.id ?? 'no workspace' }} · {{ schedule.teamGroupId ?? 'no team' }} · {{ schedule.sessionMode }}</small>
              </td>
              <td class="schedule-actions">
                <button class="secondary" :disabled="busy !== ''" @click="action(schedule.id, 'run-now')">立即运行</button>
                <button v-if="schedule.status === 'active'" class="secondary" :disabled="busy !== ''" @click="action(schedule.id, 'pause')">暂停</button>
                <button v-else-if="schedule.status === 'paused'" class="secondary" :disabled="busy !== ''" @click="action(schedule.id, 'resume')">恢复</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-if="selected" class="card">
      <div class="section-heading">
        <div>
          <h3>{{ selected.schedule.title }}</h3>
          <p class="muted"><code>{{ selected.schedule.id }}</code> · {{ triggerLabel(selected.schedule) }}</p>
        </div>
        <button class="secondary" @click="closeDetail">关闭详情</button>
      </div>
      <div class="support-grid">
        <div><span>status</span><b>{{ selected.schedule.status }}</b></div>
        <div><span>workspace / team</span><b>{{ selected.schedule.workspaceId ?? '-' }} / {{ selected.schedule.teamGroupId ?? '-' }}</b></div>
        <div><span>topic 标签</span><b>{{ selected.schedule.topicTitle ?? selected.schedule.topicId }}</b></div>
        <div><span>agent</span><b>{{ scheduleAgentLabel(selected.schedule.agentId) }}</b></div>
        <div><span>session</span><b>{{ selected.schedule.agentSessionId ?? '-' }} · {{ selected.schedule.sessionMode }}</b></div>
        <div><span>next / last</span><b>{{ fmt(selected.schedule.nextRunAt) }} / {{ fmt(selected.schedule.lastRunAt) }}</b></div>
        <div><span>last task</span><b>{{ selected.schedule.lastTaskId ?? '-' }} · {{ selected.schedule.lastTaskStatus ?? '-' }}</b></div>
      </div>
      <p v-if="selected.schedule.lastError" class="error-text">{{ selected.schedule.lastError }}</p>
      <h3>运行历史</h3>
      <p v-if="selected.runs.length === 0" class="muted">还没有 run。</p>
      <div v-else class="support-table-wrap">
        <table class="support-table">
          <thead><tr><th>Run</th><th>计划时间</th><th>原因</th><th>状态</th><th>Task</th><th>错误</th></tr></thead>
          <tbody>
            <tr v-for="run in selected.runs" :key="run.id">
              <td><code>{{ run.id }}</code></td>
              <td>{{ fmt(run.scheduledFor) }}</td>
              <td>{{ run.cause }}</td>
              <td><span class="pill" :class="run.status">{{ run.status }}</span><br /><small v-if="run.taskStatus">{{ run.taskStatus }}</small></td>
              <td>
                <button v-if="run.taskId" class="link-button" @click="emit('openTask', run.taskId)"><code>{{ run.taskId }}</code></button>
                <code v-else>-</code>
              </td>
              <td>{{ run.error ?? '-' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>

<style scoped>
.schedule-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.85rem;
  margin: 1rem 0;
  padding: 1rem;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface-muted);
}
.schedule-form label { display: flex; flex-direction: column; gap: 0.35rem; min-width: 0; font-size: 0.85rem; }
.schedule-form select, .schedule-form input, .schedule-form textarea { width: 100%; min-width: 0; max-width: 100%; box-sizing: border-box; }
.schedule-form .wide { grid-column: 1 / -1; }
.schedule-form-actions { display: flex; gap: 0.75rem; align-items: center; }
.schedule-filters { display: flex; flex-wrap: wrap; gap: 0.75rem; min-width: 0; max-width: 100%; margin: 0.75rem 0; }
.schedule-filters label { display: flex; flex: 1 1 260px; flex-direction: column; gap: 0.3rem; min-width: 0; max-width: 100%; font-size: 0.82rem; color: var(--muted); }
.schedule-filters select { width: 100%; min-width: 0; max-width: 100%; }
.schedule-actions { display: flex; flex-wrap: wrap; gap: 0.35rem; }
.link-button { border: 0; padding: 0; background: transparent; color: var(--accent); cursor: pointer; text-align: left; }
@media (max-width: 720px) { .schedule-form { grid-template-columns: 1fr; } }
</style>

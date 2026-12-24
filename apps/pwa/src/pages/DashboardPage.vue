<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type {
  AgentInstanceView,
  GatewayHealth,
  GatewaySnapshot,
  ModelProxyStatusView,
  OperationalHealthReport,
  SandboxView,
  TopicSummaryView,
} from '../api'
import { loadHostCredentials, loadModelProxyCapabilities, loadModelProxyStatus, loadOperationalHealth } from '../api'
import { relativeTime } from '../format'
import { createLivePoller, type LivePoller } from '../live-poll'
import { buildOperationalReadiness, type ReadinessTarget } from '../readiness'

type Tab = 'setup' | 'tasks' | 'topics' | 'sandboxes' | 'agents' | 'schedules' | 'model-access'

const props = defineProps<{
  readonly health: GatewayHealth | null
  readonly snapshot: GatewaySnapshot | null
  readonly topics: readonly TopicSummaryView[]
  readonly sandboxes: readonly SandboxView[]
  readonly agents: readonly AgentInstanceView[]
  readonly online: boolean
  readonly brokerOnline: boolean
  readonly companionOnline: boolean
}>()

const emit = defineEmits<{
  openTab: [tab: Tab]
  openTask: [taskId: string]
}>()

const tasks = computed(() => props.snapshot?.tasks ?? [])
const taskTotal = computed(() => props.snapshot?.taskSummary?.total ?? tasks.value.length)
const runningTasks = computed(() => props.snapshot?.taskSummary?.running
  ?? tasks.value.filter(task => ['dispatching', 'submitted', 'running'].includes(task.status)).length)
const failedTasks = computed(() => props.snapshot?.taskSummary === undefined
  ? tasks.value.filter(task => ['failed', 'needs_attention'].includes(task.status)).length
  : props.snapshot.taskSummary.failed + props.snapshot.taskSummary.needsAttention)
const activeTopics = computed(() => props.topics.filter(topic => topic.status === 'active').length)
const modelProxyStatus = ref<ModelProxyStatusView | null>(null)
const credentialCount = ref<number | null>(null)
const capabilityCount = ref<number | null>(null)
const unifiedHealth = ref<OperationalHealthReport | null>(null)
const operationsLoading = ref(false)
const operationsError = ref('')
let operationsPoller: LivePoller | undefined

const localReadiness = computed(() => buildOperationalReadiness({
  companionOnline: props.companionOnline,
  controlOnline: props.online,
  brokerOnline: props.brokerOnline,
  modelProxy: modelProxyStatus.value,
  credentialCount: credentialCount.value,
  capabilityCount: capabilityCount.value,
  sandboxes: props.sandboxes,
  agents: props.agents,
  tasks: props.snapshot?.tasks ?? [],
}))
const readiness = computed(() => unifiedHealth.value ?? localReadiness.value)
const readinessChecks = computed(() => readiness.value.checks.map(item => ({
  ...item,
  remediation: 'remediation' in item && typeof item.remediation === 'string' ? item.remediation : undefined,
})))
const readinessSource = computed(() => unifiedHealth.value === null ? 'local fallback' : `unified API · ${relativeTime(unifiedHealth.value.generatedAt)}`)

function requestAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true
}

async function refreshOperationalSignals(signal?: AbortSignal): Promise<void> {
  if (operationsLoading.value) return
  operationsLoading.value = true
  operationsError.value = ''
  try {
    // The companion operational-health endpoint already aggregates control
    // plane, broker, model proxy, credentials, capabilities, sandboxes,
    // agents and tasks. Use it as the single poll; only fall back to the
    // individual reads when that aggregate endpoint is unavailable.
    try {
      const health = await loadOperationalHealth(signal)
      if (requestAborted(signal)) return
      unifiedHealth.value = health
      credentialCount.value = health.components.credentials.count
      capabilityCount.value = health.components.capabilities.count
      return
    } catch (healthError) {
      if (requestAborted(signal)) return
      unifiedHealth.value = null
      const [statusResult, credentialResult, capabilityResult] = await Promise.allSettled([
        loadModelProxyStatus(signal),
        loadHostCredentials(signal),
        loadModelProxyCapabilities(signal),
      ])
      if (requestAborted(signal)) return
      modelProxyStatus.value = statusResult.status === 'fulfilled' ? statusResult.value : null
      credentialCount.value = credentialResult.status === 'fulfilled' ? credentialResult.value.credentials.length : null
      capabilityCount.value = capabilityResult.status === 'fulfilled' ? capabilityResult.value.length : null
      const errors = [
        healthError,
        ...(statusResult.status === 'rejected' ? [statusResult.reason] : []),
        ...(credentialResult.status === 'rejected' ? [credentialResult.reason] : []),
        ...(capabilityResult.status === 'rejected' ? [capabilityResult.reason] : []),
      ].map(error => error instanceof Error ? error.message : String(error))
      operationsError.value = errors.join(' · ')
    }
  } finally {
    operationsLoading.value = false
  }
}

function openReadinessTarget(target: ReadinessTarget | undefined): void {
  if (target !== undefined) emit('openTab', target)
}

onMounted(() => {
  void refreshOperationalSignals()
  operationsPoller = createLivePoller({ task: refreshOperationalSignals, intervalMs: 30_000 })
  operationsPoller.start()
})
onBeforeUnmount(() => {
  operationsPoller?.stop()
})
</script>

<template>
  <section class="dashboard-page">
    <div v-if="!online" class="alert">
      <strong>控制面离线</strong>
      <p>请检查 companion、core 与本地 token。首次使用请打开 Install &amp; Doctor。</p>
      <button class="primary" @click="emit('openTab', 'setup')">打开 Install &amp; Doctor</button>
    </div>
    <div class="grid">
      <button class="card metric" @click="emit('openTab', 'topics')">
        <span>Topics</span>
        <strong>{{ topics.length }}</strong>
        <small>{{ activeTopics }} active</small>
      </button>
      <button class="card metric" @click="emit('openTab', 'tasks')">
        <span>Tasks</span>
        <strong>{{ taskTotal }}</strong>
        <small>{{ runningTasks }} running · {{ failedTasks }} attention</small>
      </button>
      <button class="card metric" @click="emit('openTab', 'sandboxes')">
        <span>Sandboxes</span>
        <strong>{{ sandboxes.length }}</strong>
        <small>{{ brokerOnline ? `${sandboxes.filter(item => item.status === 'running').length} running` : 'broker offline' }}</small>
      </button>
      <article class="card metric">
        <span>Worker</span>
        <strong>{{ health?.worker?.state ?? 'unknown' }}</strong>
        <small>{{ health?.worker?.enabled ? 'enabled' : 'disabled' }}</small>
      </article>
      <button class="card metric" @click="emit('openTab', 'schedules')">
        <span>Scheduler</span>
        <strong>{{ health?.scheduler?.leader ? 'leader' : 'standby' }}</strong>
        <small>{{ health?.scheduler?.enabled ? (health.scheduler.lastError ?? 'enabled') : 'disabled' }}</small>
      </button>
      <article class="card metric">
        <span>Snapshot</span>
        <strong>{{ snapshot?.cursor ?? 'empty' }}</strong>
        <small>generated {{ relativeTime(snapshot?.generatedAt) }}</small>
      </article>
      <article class="card wide">
        <div class="section-head">
          <div>
            <h2>Operational readiness</h2>
            <p class="muted">跨 companion / control plane / broker / model proxy / sandbox / agent 的全局就绪状态。</p>
          </div>
          <div class="job-actions">
            <span :class="['pill', readiness.status]">{{ readiness.status }} · {{ readiness.ok }} ok / {{ readiness.warn }} warn / {{ readiness.fail }} fail</span>
            <small class="muted">{{ readinessSource }}</small>
            <button class="secondary" :disabled="operationsLoading" @click="() => refreshOperationalSignals()">{{ operationsLoading ? '检查中…' : '重新检查' }}</button>
          </div>
        </div>
        <p v-if="operationsError" class="warn-text small-note">{{ operationsError }}</p>
        <div class="health-grid">
          <button
            v-for="check in readinessChecks"
            :key="check.id"
            class="secondary readiness-check"
            :disabled="check.target === undefined"
            :title="check.remediation"
            @click="openReadinessTarget(check.target)"
          >
            <span :class="['pill', check.status]">{{ check.status }}</span>
            <b>{{ check.label }}</b>
            <small>{{ check.detail }}</small>
            <small v-if="check.status !== 'ok' && check.remediation" class="muted">修复：{{ check.remediation }}</small>
          </button>
        </div>
      </article>
      <article class="card wide">
        <h2>Recent tasks</h2>
        <p v-if="tasks.length === 0" class="muted">No tasks yet. Submit via Chat, CLI or a Schedule.</p>
        <p v-if="tasks.length > 0" class="muted small-note">Showing latest {{ Math.min(tasks.length, 8) }} of {{ taskTotal }} task(s).</p>
        <ul v-else class="task-list">
          <li v-for="task in tasks.slice(0, 8)" :key="task.taskId">
            <span :class="['pill', task.status]">{{ task.status }}</span>
            <div style="flex: 1">
              <button class="link-button" @click="emit('openTask', task.taskId)"><strong>{{ task.excerpt }}</strong></button>
              <small>#{{ task.seq }} · {{ task.taskId }} · {{ relativeTime(task.updatedAt) }}</small>
            </div>
          </li>
        </ul>
      </article>
    </div>
  </section>
</template>

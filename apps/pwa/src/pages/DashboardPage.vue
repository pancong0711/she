<script setup lang="ts">
import { computed } from 'vue'
import type { GatewayHealth, GatewaySnapshot, SandboxView, TopicSummaryView } from '../api'
import { relativeTime } from '../format'

type Tab = 'setup' | 'tasks' | 'topics' | 'sandboxes' | 'agents' | 'schedules'

const props = defineProps<{
  readonly health: GatewayHealth | null
  readonly snapshot: GatewaySnapshot | null
  readonly topics: readonly TopicSummaryView[]
  readonly sandboxes: readonly SandboxView[]
  readonly online: boolean
  readonly brokerOnline: boolean
}>()

const emit = defineEmits<{
  openTab: [tab: Tab]
  openTask: [taskId: string]
}>()

const tasks = computed(() => [...(props.snapshot?.tasks ?? [])].reverse())
const runningTasks = computed(() => tasks.value.filter(task => ['dispatching', 'submitted', 'running'].includes(task.status)).length)
const failedTasks = computed(() => tasks.value.filter(task => ['failed', 'needs_attention'].includes(task.status)).length)
const activeTopics = computed(() => props.topics.filter(topic => topic.status === 'active').length)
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
        <strong>{{ tasks.length }}</strong>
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
        <h2>Recent tasks</h2>
        <p v-if="tasks.length === 0" class="muted">No tasks yet. Submit via Chat, CLI or a Schedule.</p>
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

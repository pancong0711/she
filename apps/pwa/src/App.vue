<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import HelpPanel from './components/HelpPanel.vue'
import AgentMigrationPanel from './components/AgentMigrationPanel.vue'
import WorkspaceAuthorizationPanel from './components/WorkspaceAuthorizationPanel.vue'
import GatewayPanel from './components/GatewayPanel.vue'
import SchedulePanel from './components/SchedulePanel.vue'
import DashboardPage from './pages/DashboardPage.vue'
import TopicsPage from './pages/TopicsPage.vue'
import HistoryPage from './pages/HistoryPage.vue'
import AgentsPage from './pages/AgentsPage.vue'
import TeamsPage from './pages/TeamsPage.vue'
import PackagesPage from './pages/PackagesPage.vue'
import ChatPage from './pages/ChatPage.vue'
import GroupBackupsPage from './pages/GroupBackupsPage.vue'
import ApprovalsPage from './pages/ApprovalsPage.vue'
import WorkTasksPage from './pages/WorkTasksPage.vue'
import ApprovalGrantsPage from './pages/ApprovalGrantsPage.vue'
import TaskExecutionGrantsPage from './pages/TaskExecutionGrantsPage.vue'
import SandboxesPage from './pages/SandboxesPage.vue'
import ModelAccessPage from './pages/ModelAccessPage.vue'
import SetupPage from './pages/SetupPage.vue'
import SettingsPage from './pages/SettingsPage.vue'
import { parseHashRoute as parseRouteHash, routeHash, type DeepLinkRoute } from './route'
import type {
  AgentInstanceView,
  CoreStatus,
  GatewayHealth,
  GatewaySnapshot,
  SandboxBrokerHealth,
  SandboxView,
  TopicSummaryView,
} from './api'
import {
  DEFAULT_COMPANION_URL,
  DEFAULT_CORE_MANIFEST_URL,
  PWA_BUILD_VERSION,
  REPO_URL,
  checkCoreUpdate,
  getCompanionUrl,
  isLocalOrigin,
  loadAgentRegistry,
  loadCompanionHealth,
  loadCoreStatus,
  loadSandboxes,
  loadSnapshot,
  loadTopics,
  setCompanionUrl,
  startJob,
  streamJobEvents,
  type CompanionHealth,
  type JobEvent,
  type JobSummary,
} from './api'

type Tab = 'dashboard' | 'topics' | 'history' | 'tasks' | 'results' | 'agents' | 'teams' | 'backups' | 'approvals' | 'grants' | 'execution-grants' | 'schedules' | 'workspaces' | 'sandboxes' | 'model-access' | 'chat' | 'migrate' | 'setup' | 'packages' | 'gateway' | 'events' | 'settings' | 'help'

interface NavGroup {
  readonly label: string
  readonly tabs: readonly { readonly id: Tab; readonly label: string }[]
}

const navGroups: readonly NavGroup[] = [
  { label: '工作台', tabs: [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'chat', label: 'Chat' },
    { id: 'topics', label: 'Topics' },
    { id: 'history', label: 'History' },
    { id: 'schedules', label: 'Schedules' },
  ] },
  { label: '协作', tabs: [
    { id: 'teams', label: 'Teams' },
    { id: 'backups', label: 'Group 备份' },
    { id: 'approvals', label: 'Approvals' },
    { id: 'grants', label: 'Grants' },
    { id: 'execution-grants', label: 'Run Grants' },
    { id: 'results', label: 'Results' },
  ] },
  { label: '运行面', tabs: [
    { id: 'agents', label: 'Agents' },
    { id: 'sandboxes', label: 'Sandboxes' },
    { id: 'workspaces', label: 'Workspaces' },
  ] },
  { label: '接入', tabs: [
    { id: 'model-access', label: 'Model Access' },
    { id: 'gateway', label: 'Gateway' },
  ] },
  { label: '运维', tabs: [
    { id: 'setup', label: 'Install & Doctor' },
    { id: 'packages', label: 'Packages' },
    { id: 'migrate', label: 'Agent Migration' },
    { id: 'settings', label: 'Settings' },
    { id: 'help', label: 'Help' },
  ] },
]
const tabs: Array<{ id: Tab; label: string }> = navGroups.flatMap(group => [...group.tabs])

const active = ref<Tab>('dashboard')
const health = ref<GatewayHealth | null>(null)
const snapshot = ref<GatewaySnapshot | null>(null)
const topics = ref<readonly TopicSummaryView[]>([])
const topicsError = ref('')
const scheduleRouteId = ref('')
const topicRouteId = ref('')
const taskRouteId = ref('')
const agentRouteId = ref('')
const chatAgentId = ref('')
const chatTopicId = ref('')
const chatSessionId = ref('')
const chatPrompt = ref('')
const sandboxes = ref<readonly SandboxView[]>([])
const brokerHealth = ref<SandboxBrokerHealth | null>(null)
const agentRegistry = ref<readonly AgentInstanceView[]>([])
const error = ref('')
const loading = ref(false)
const companion = ref<CompanionHealth | null>(null)
const companionError = ref('')
const remoteMode = !isLocalOrigin()
const companionUrl = ref(getCompanionUrl())
const coreStatus = ref<CoreStatus | null>(null)
const job = ref<JobSummary | null>(null)
const jobEvents = ref<JobEvent[]>([])
const jobRunning = ref(false)
const jobError = ref('')
const jobKind = ref('')
let timer: ReturnType<typeof setInterval> | undefined

const iconUrl = `${import.meta.env.BASE_URL}icons/she.svg`
const online = computed(() => health.value?.status === 'ok')
const brokerOnline = computed(() => brokerHealth.value?.status === 'ok')
const companionOnline = computed(() => companion.value !== null)
const companionTarget = computed(() => remoteMode ? (companionUrl.value.trim() || DEFAULT_COMPANION_URL) : window.location.origin)
const remoteConnectionIssue = computed(() => remoteMode && !companionOnline.value
  ? (companionError.value || 'companion 尚未连接。请确认本机 companion 正在运行，并允许浏览器访问本地网络。')
  : '')

async function refreshLive(): Promise<void> {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  const jobs: Promise<void>[] = [
    loadSnapshot().then(result => {
      health.value = result.health
      snapshot.value = result.snapshot
      error.value = ''
    }).catch(cause => {
      health.value = null
      snapshot.value = null
      error.value = cause instanceof Error ? cause.message : String(cause)
    }),
  ]
  if (['dashboard', 'topics', 'tasks', 'schedules'].includes(active.value)) {
    jobs.push(loadTopics().then(result => {
      topics.value = result
      topicsError.value = ''
    }).catch(cause => {
      topics.value = []
      topicsError.value = cause instanceof Error ? cause.message : String(cause)
    }))
  }
  if (active.value === 'dashboard') {
    jobs.push(loadSandboxes().then(result => {
      brokerHealth.value = result.health
      sandboxes.value = result.sandboxes
    }).catch(() => {
      brokerHealth.value = null
      sandboxes.value = []
    }))
  }
  if (active.value === 'schedules') {
    jobs.push(loadAgentRegistry().then(result => { agentRegistry.value = result }).catch(() => { agentRegistry.value = [] }))
  }
  await Promise.allSettled(jobs)
}

async function refresh(): Promise<void> {
  loading.value = true
  const [snapshotResult, topicsResult, sandboxResult, companionResult, coreStatusResult, agentRegistryResult] = await Promise.allSettled([
    loadSnapshot(),
    loadTopics(),
    loadSandboxes(),
    loadCompanionHealth(),
    loadCoreStatus(),
    loadAgentRegistry(),
  ])
  if (snapshotResult.status === 'fulfilled') {
    health.value = snapshotResult.value.health
    snapshot.value = snapshotResult.value.snapshot
    error.value = ''
  } else {
    health.value = null
    snapshot.value = null
    error.value = snapshotResult.reason instanceof Error ? snapshotResult.reason.message : String(snapshotResult.reason)
  }
  if (topicsResult.status === 'fulfilled') {
    topics.value = topicsResult.value
    topicsError.value = ''
  } else {
    topics.value = []
    topicsError.value = topicsResult.reason instanceof Error ? topicsResult.reason.message : String(topicsResult.reason)
  }
  if (sandboxResult.status === 'fulfilled') {
    brokerHealth.value = sandboxResult.value.health
    sandboxes.value = sandboxResult.value.sandboxes
  } else {
    brokerHealth.value = null
    sandboxes.value = []
  }
  if (companionResult.status === 'fulfilled') {
    companion.value = companionResult.value
    companionError.value = ''
  } else {
    companion.value = null
    companionError.value = companionResult.reason instanceof Error ? companionResult.reason.message : String(companionResult.reason)
  }
  if (coreStatusResult.status === 'fulfilled') {
    coreStatus.value = coreStatusResult.value
  } else {
    coreStatus.value = null
  }
  if (agentRegistryResult.status === 'fulfilled') {
    agentRegistry.value = agentRegistryResult.value
  } else {
    agentRegistry.value = []
  }
  loading.value = false
}

async function runJob(kind: string, options: Readonly<Record<string, unknown>> = {}): Promise<void> {
  if (jobRunning.value) return
  jobRunning.value = true
  jobKind.value = kind
  jobError.value = ''
  jobEvents.value = []
  try {
    const started = await startJob(kind, options)
    job.value = started
    for await (const event of streamJobEvents(started.id)) {
      jobEvents.value.push(event)
      if (event.type === 'done') break
    }
    await refresh()
  } catch (cause) {
    jobError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    jobRunning.value = false
  }
}

async function installCore(): Promise<void> {
  if (jobRunning.value) return
  try {
    const check = await checkCoreUpdate(DEFAULT_CORE_MANIFEST_URL)
    if (!check.needsUpdate) return
    await runJob('core-update', { manifestUrl: DEFAULT_CORE_MANIFEST_URL })
    await refresh()
  } catch (cause) {
    jobError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function parseHashRoute(): DeepLinkRoute<Tab> | undefined {
  return parseRouteHash(window.location.hash, tabs.map(tab => tab.id))
}

function setRouteHash(tab: Tab, id?: string, replace = false): void {
  const hash = routeHash(tab, id)
  if (window.location.hash === hash) return
  if (replace) history.replaceState(null, '', hash)
  else history.pushState(null, '', hash)
}

function navigateTo(tab: Tab, id?: string): void {
  if (id === undefined) {
    if (tab !== 'topics') topicRouteId.value = ''
    if (tab !== 'tasks') taskRouteId.value = ''
    if (tab === 'topics') topicRouteId.value = ''
    if (tab === 'tasks') taskRouteId.value = ''
    if (tab === 'schedules') scheduleRouteId.value = ''
    if (tab === 'agents') agentRouteId.value = ''
    if (tab === 'chat') chatTopicId.value = ''
  }
  active.value = tab
  setRouteHash(tab, id)
}

function handleVisibilityChange(): void {
  if (document.visibilityState === 'visible') void refreshLive()
}

function handleHistoryNavigation(): void {
  applyHashRoute()
}

function applyHashRoute(): void {
  const route = parseHashRoute()
  if (route === undefined) {
    setRouteHash(active.value, undefined, true)
    return
  }
  active.value = route.tab
  if (route.tab === 'topics') topicRouteId.value = route.id ?? ''
  else if (route.tab === 'tasks') taskRouteId.value = route.id ?? ''
  else if (route.tab === 'schedules') scheduleRouteId.value = route.id ?? ''
  else if (route.tab === 'agents') agentRouteId.value = route.id ?? ''
  else if (route.tab === 'chat') chatTopicId.value = route.id ?? ''
}

watch(active, tab => {
  const route = parseHashRoute()
  if (route?.tab !== tab) setRouteHash(tab)
})

function closeTaskDetail(): void {
  taskRouteId.value = ''
  setRouteHash('tasks', undefined, true)
}

function openAgentDeepLink(agentId: string): void {
  agentRouteId.value = agentId
  setRouteHash('agents', agentId, true)
}

function closeAgentDeepLink(): void {
  agentRouteId.value = ''
  setRouteHash('agents', undefined, true)
}

function openScheduleFromPanel(scheduleId: string): void {
  scheduleRouteId.value = scheduleId
  setRouteHash('schedules', scheduleId, true)
}

function closeScheduleDetail(): void {
  scheduleRouteId.value = ''
  setRouteHash('schedules', undefined, true)
}

function openTaskFromSchedule(taskId: string): void {
  navigateTo('tasks', taskId)
}

function openTaskFromDashboard(taskId: string): void {
  navigateTo('tasks', taskId)
}

function openTopicTaskDeepLink(taskId: string): void {
  taskRouteId.value = taskId
  setRouteHash('tasks', taskId, true)
}

function openTopicFromPage(topicId: string): void {
  topicRouteId.value = topicId
  setRouteHash('topics', topicId, true)
}

function closeTopicFromPage(): void {
  topicRouteId.value = ''
  setRouteHash('topics', undefined, true)
}

function openSandboxAgentInChat(agentId: string): void {
  chatAgentId.value = agentId
  chatTopicId.value = ''
  chatSessionId.value = ''
  navigateTo('chat')
}

function openChatPrompt(prompt: string): void {
  chatPrompt.value = prompt
  chatTopicId.value = ''
  chatSessionId.value = ''
  navigateTo('chat')
}

function openChatTopic(topicId: string, sessionId?: string): void {
  chatTopicId.value = topicId
  chatSessionId.value = sessionId ?? ''
  navigateTo('chat', topicId)
}

function handleChatTopicChanged(topicId: string): void {
  chatTopicId.value = topicId
  setRouteHash('chat', topicId, true)
}

function handleChatSessionChanged(sessionId: string | undefined): void {
  chatSessionId.value = sessionId ?? ''
}

function handleCompanionUrlChanged(url: string): void {
  companionUrl.value = url
}

async function connectCompanion(): Promise<void> {
  companionUrl.value = companionUrl.value.trim() || DEFAULT_COMPANION_URL
  setCompanionUrl(companionUrl.value)
  await refresh()
}

async function resetCompanionConnection(): Promise<void> {
  companionUrl.value = DEFAULT_COMPANION_URL
  setCompanionUrl('')
  await refresh()
}

onMounted(() => {
  void refresh().then(() => applyHashRoute())
  timer = setInterval(() => void refreshLive(), 5000)
  document.addEventListener('visibilitychange', handleVisibilityChange)
  window.addEventListener('popstate', handleHistoryNavigation)
  window.addEventListener('hashchange', handleHistoryNavigation)
})
onBeforeUnmount(() => {
  if (timer !== undefined) clearInterval(timer)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  window.removeEventListener('popstate', handleHistoryNavigation)
  window.removeEventListener('hashchange', handleHistoryNavigation)
})
</script>



<template>
  <div class="shell">
    <aside class="sidebar">
      <div class="brand">
        <img :src="iconUrl" alt="SHE" />
        <div>
          <strong>SHE</strong>
          <span>agent control plane</span>
        </div>
      </div>
      <nav>
        <div v-for="group in navGroups" :key="group.label" class="nav-group">
          <span class="nav-group-label">{{ group.label }}</span>
          <button
            v-for="tab in group.tabs"
            :key="tab.id"
            :class="{ active: active === tab.id }"
            @click="navigateTo(tab.id)"
          >
            {{ tab.label }}
          </button>
        </div>
      </nav>
      <div class="sidebar-foot">
        <span :class="['dot', companionOnline ? 'ok' : 'bad']"></span>
        companion {{ companionOnline ? `v${companion?.version ?? '?'} online` : 'offline' }}
      </div>
      <div class="sidebar-foot broker-foot">
        <span :class="['dot', brokerOnline ? 'ok' : 'bad']"></span>
        broker {{ brokerOnline ? 'online' : 'offline' }}
      </div>
      <div class="sidebar-foot broker-foot">
        <span :class="['dot', online ? 'ok' : 'bad']"></span>
        control {{ online ? 'online' : 'offline' }}
      </div>
      <a class="repo-link" :href="REPO_URL" target="_blank" rel="noreferrer">GitHub 仓库 ↗</a>
    </aside>

    <main>
      <header>
        <div>
          <h1>{{ tabs.find(tab => tab.id === active)?.label }}</h1>
          <p>
            {{ remoteMode ? 'GitHub Pages PWA' : 'Local companion' }} ·
            gateway.v1 · {{ health?.version ?? 'offline' }} ·
            PWA v{{ PWA_BUILD_VERSION }} · companion v{{ companion?.version ?? 'offline' }}
          </p>
        </div>
        <button class="refresh" :disabled="loading" @click="refresh">
          {{ loading ? 'Refreshing…' : 'Refresh' }}
        </button>
      </header>

      <div v-if="remoteConnectionIssue" class="alert companion-connect-alert">
        <strong>GitHub Pages 无法连接本地 companion</strong>
        <p>
          当前页面是跨源静态 PWA，目标地址：<code>{{ companionTarget }}</code>。
          companion、broker、control 全部 offline 通常意味着浏览器请求在到达 companion 前被拦截，或 companion 未运行。
        </p>
        <p class="error-text">{{ remoteConnectionIssue }}</p>
        <div class="hero-actions">
          <button class="primary" :disabled="loading" @click="connectCompanion">{{ loading ? '连接中…' : '重试连接' }}</button>
          <button class="secondary" :disabled="loading" @click="resetCompanionConnection">恢复默认 127.0.0.1:8787</button>
          <a class="secondary" href="http://127.0.0.1:8787" target="_blank" rel="noreferrer">打开本地同源页面</a>
        </div>
        <details class="muted small-note">
          <summary>仍然失败时检查</summary>
          <ul>
            <li>当前浏览器是否弹出“访问本地网络设备”权限提示；首次允许后刷新。</li>
            <li>companion 是否为 v0.7.3+，是否正在监听 <code>127.0.0.1:8787</code>。</li>
            <li>是否有浏览器扩展、企业策略或隐私模式阻止 HTTPS 页面访问 <code>http://127.0.0.1</code>。</li>
            <li>可在本地同源页面 <code>http://127.0.0.1:8787</code> 中验证 companion/broker/control 本身是否正常。</li>
          </ul>
        </details>
      </div>

      <section v-if="active === 'dashboard'">
        <DashboardPage
          :health="health"
          :snapshot="snapshot"
          :topics="topics"
          :sandboxes="sandboxes"
          :agents="agentRegistry"
          :online="online"
          :broker-online="brokerOnline"
          :companion-online="companionOnline"
          @open-tab="navigateTo"
          @open-task="openTaskFromDashboard"
        />
      </section>

      <section v-else-if="active === 'topics'">
        <TopicsPage
          :initial-topic-id="topicRouteId"
          @open-topic="openTopicFromPage"
          @close-topic="closeTopicFromPage"
          @open-task="openTaskFromSchedule"
          @open-chat="openChatTopic"
          @open-setup="navigateTo('setup')"
        />
      </section>

      <section v-else-if="active === 'history' || active === 'tasks' || active === 'events'">
        <HistoryPage
          :initial-task-id="taskRouteId"
          :initial-mode="active === 'events' ? 'events' : 'tasks'"
          @open-task="openTopicTaskDeepLink"
          @close-task="closeTaskDetail"
          @open-setup="navigateTo('setup')"
        />
      </section>

      <section v-else-if="active === 'teams'">
        <TeamsPage />
      </section>

      <section v-else-if="active === 'backups'">
        <GroupBackupsPage />
      </section>

      <section v-else-if="active === 'approvals'">
        <ApprovalsPage />
      </section>

      <section v-else-if="active === 'grants'">
        <ApprovalGrantsPage />
      </section>

      <section v-else-if="active === 'execution-grants'">
        <TaskExecutionGrantsPage />
      </section>

      <section v-else-if="active === 'results'">
        <WorkTasksPage />
      </section>

      <section v-else-if="active === 'agents'">
        <AgentsPage
          :initial-agent-id="agentRouteId"
          @open-settings="navigateTo('settings')"
          @open-setup="navigateTo('setup')"
          @open-agent="openAgentDeepLink"
          @close-agent="closeAgentDeepLink"
        />
      </section>

      <section v-else-if="active === 'schedules'" class="schedules-page">
        <SchedulePanel
          :topics="topics"
          :agents="agentRegistry"
          :initial-schedule-id="scheduleRouteId"
          @open-task="openTaskFromSchedule"
          @open-schedule="openScheduleFromPanel"
          @close-schedule="closeScheduleDetail"
        />
      </section>

      <section v-else-if="active === 'workspaces'">
        <WorkspaceAuthorizationPanel />
      </section>

      <section v-else-if="active === 'sandboxes'" class="sandbox-page">
        <SandboxesPage
          @open-chat-agent="openSandboxAgentInChat"
          @open-setup="navigateTo('setup')"
          @open-model-access="navigateTo('model-access')"
        />
      </section>

      <section v-else-if="active === 'model-access'" class="model-access-shell">
        <ModelAccessPage @open-sandboxes="navigateTo('sandboxes')" />
      </section>

      <section v-else-if="active === 'chat'" class="chat-page">
        <ChatPage
          :health="health"
          :initial-agent-id="chatAgentId"
          :initial-topic-id="chatTopicId"
          :initial-session-id="chatSessionId"
          :initial-prompt="chatPrompt"
          @open-setup="navigateTo('setup')"
          @open-agents="navigateTo('agents')"
          @open-approvals="navigateTo('approvals')"
          @topic-changed="handleChatTopicChanged"
          @session-changed="handleChatSessionChanged"
        />
      </section>

      <section v-else-if="active === 'migrate'">
        <AgentMigrationPanel :broker-online="brokerOnline" />
      </section>

      <section v-else-if="active === 'setup'" class="setup-page">
        <SetupPage
          @refresh="refresh"
          @open-settings="navigateTo('settings')"
          @open-packages="navigateTo('packages')"
        />
      </section>

      <section v-else-if="active === 'packages'">
        <PackagesPage
          :core-installed="coreStatus?.installed.current !== null"
          :job-running="jobRunning"
          @open-setup="navigateTo('setup')"
          @install-core="installCore"
          @run-bootstrap="runJob('bootstrap')"
        />
      </section>

      <section v-else-if="active === 'gateway'">
        <GatewayPanel />
      </section>

      <section v-else-if="active === 'settings'" class="card settings-card">
        <SettingsPage
          :health="health"
          :companion="companion"
          :companion-error="companionError"
          :online="online"
          :broker-online="brokerOnline"
          :loading="loading"
          @refresh="refresh"
          @companion-url-changed="handleCompanionUrlChanged"
          @open-setup="navigateTo('setup')"
          @open-chat-prompt="openChatPrompt"
          @open-model-access="navigateTo('model-access')"
        />
      </section>

      <section v-else-if="active === 'help'">
        <HelpPanel
          :companion-version="companion?.version ?? 'offline'"
          :control-version="health?.version ?? 'offline'"
          :broker-version="brokerHealth?.version ?? 'offline'"
        />
      </section>

      <section v-else class="placeholder card">
        <div class="placeholder-icon">◌</div>
        <h2>{{ tabs.find(tab => tab.id === active)?.label }} 页面待接入</h2>
        <p>该模块已纳入 M6；后续将接入软件包目录、workspace 权限和 agent 对话。</p>
        <p class="muted">当前可使用 Install & Doctor 检查环境、安装依赖、构建并查看实时日志。</p>
      </section>
    </main>
  </div>
</template>

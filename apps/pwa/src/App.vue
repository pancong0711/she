<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'

// Route-level code splitting keeps the initial PWA shell small. Each page is
// fetched only when its tab becomes active, then cached by the browser.
const HelpPanel = defineAsyncComponent(() => import('./components/HelpPanel.vue'))
const AgentMigrationPanel = defineAsyncComponent(() => import('./components/AgentMigrationPanel.vue'))
const WorkspacesPage = defineAsyncComponent(() => import('./pages/WorkspacesPage.vue'))
const GatewayPanel = defineAsyncComponent(() => import('./components/GatewayPanel.vue'))
const SchedulePanel = defineAsyncComponent(() => import('./components/SchedulePanel.vue'))
const DashboardPage = defineAsyncComponent(() => import('./pages/DashboardPage.vue'))
const TopicsPage = defineAsyncComponent(() => import('./pages/TopicsPage.vue'))
const HistoryPage = defineAsyncComponent(() => import('./pages/HistoryPage.vue'))
const AgentsPage = defineAsyncComponent(() => import('./pages/AgentsPage.vue'))
const TeamsPage = defineAsyncComponent(() => import('./pages/TeamsPage.vue'))
const PackagesPage = defineAsyncComponent(() => import('./pages/PackagesPage.vue'))
const ChatPage = defineAsyncComponent(() => import('./pages/ChatPage.vue'))
const GroupBackupsPage = defineAsyncComponent(() => import('./pages/GroupBackupsPage.vue'))
const ApprovalsPage = defineAsyncComponent(() => import('./pages/ApprovalsPage.vue'))
const AuthorizationsPage = defineAsyncComponent(() => import('./pages/AuthorizationsPage.vue'))
const WorkTasksPage = defineAsyncComponent(() => import('./pages/WorkTasksPage.vue'))
const ProposalsPage = defineAsyncComponent(() => import('./pages/ProposalsPage.vue'))
const ApprovalGrantsPage = defineAsyncComponent(() => import('./pages/ApprovalGrantsPage.vue'))
const TaskExecutionGrantsPage = defineAsyncComponent(() => import('./pages/TaskExecutionGrantsPage.vue'))
const SandboxesPage = defineAsyncComponent(() => import('./pages/SandboxesPage.vue'))
const ModelAccessPage = defineAsyncComponent(() => import('./pages/ModelAccessPage.vue'))
const SetupPage = defineAsyncComponent(() => import('./pages/SetupPage.vue'))
const SettingsPage = defineAsyncComponent(() => import('./pages/SettingsPage.vue'))
import { parseHashRoute as parseRouteHash, routeHash, type DeepLinkRoute } from './route'
import { NAV_GROUPS, ROUTE_TABS, TAB_LABELS, type Tab } from './navigation'
import { createLivePoller, type LivePoller } from './live-poll'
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
  COMPANION_MIN_VERSION,
  DEFAULT_COMPANION_URL,
  DEV_CORE_MANIFEST_URL,
  PWA_BUILD_VERSION,
  STABLE_CORE_MANIFEST_URL,
  REPO_URL,
  checkCoreUpdate,
  getCompanionUrl,
  invalidateQueries,
  isLocalOrigin,
  loadAgentRegistry,
  loadCompanionHealth,
  loadCoreStatus,
  loadGatewayHealth,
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
const chatWorkspaceId = ref('')
/** Optional Topic label; also accepts a legacy `#/chat/<topicId>` deep link. */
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
let globalPoller: LivePoller | undefined
let dashboardPoller: LivePoller | undefined
let schedulesPoller: LivePoller | undefined

const iconUrl = `${import.meta.env.BASE_URL}icons/she.svg`
const online = computed(() => health.value?.status === 'ok')
const brokerOnline = computed(() => brokerHealth.value?.status === 'ok')
const companionOnline = computed(() => companion.value !== null)
const companionTarget = computed(() => remoteMode ? (companionUrl.value.trim() || DEFAULT_COMPANION_URL) : window.location.origin)
const remoteConnectionIssue = computed(() => remoteMode && !companionOnline.value
  ? (companionError.value || 'companion 尚未连接。请确认本机 companion 正在运行，并允许浏览器访问本地网络。')
  : '')

async function refreshGlobalHealth(signal?: AbortSignal): Promise<void> {
  const [healthResult, companionResult] = await Promise.allSettled([
    loadGatewayHealth(signal),
    remoteMode ? loadCompanionHealth(signal) : Promise.resolve(undefined),
  ])
  if (healthResult.status === 'fulfilled') {
    health.value = healthResult.value
    error.value = ''
  } else {
    health.value = null
    error.value = healthResult.reason instanceof Error ? healthResult.reason.message : String(healthResult.reason)
  }
  if (companionResult.status === 'fulfilled' && companionResult.value !== undefined) {
    companion.value = companionResult.value
    companionError.value = ''
  } else if (companionResult.status === 'rejected') {
    companion.value = null
    companionError.value = companionResult.reason instanceof Error ? companionResult.reason.message : String(companionResult.reason)
  }
}

async function refreshDashboardData(signal?: AbortSignal): Promise<void> {
  if (active.value !== 'dashboard') return
  const [snapshotResult, topicsResult, sandboxResult, agentResult] = await Promise.allSettled([
    loadSnapshot(signal),
    loadTopics(signal),
    loadSandboxes(signal),
    loadAgentRegistry(signal),
  ])
  // A route switch while these reads were in flight must never overwrite the
  // new page's data surface.
  if (active.value !== 'dashboard') return
  if (snapshotResult.status === 'fulfilled') {
    health.value = snapshotResult.value.health
    snapshot.value = snapshotResult.value.snapshot
    error.value = ''
  } else {
    error.value = snapshotResult.reason instanceof Error ? snapshotResult.reason.message : String(snapshotResult.reason)
  }
  if (topicsResult.status === 'fulfilled') {
    topics.value = topicsResult.value
    topicsError.value = ''
  } else {
    topicsError.value = topicsResult.reason instanceof Error ? topicsResult.reason.message : String(topicsResult.reason)
  }
  if (sandboxResult.status === 'fulfilled') {
    brokerHealth.value = sandboxResult.value.health
    sandboxes.value = sandboxResult.value.sandboxes
  } else {
    brokerHealth.value = null
    sandboxes.value = []
  }
  if (agentResult.status === 'fulfilled') agentRegistry.value = agentResult.value
}

async function refreshScheduleReferences(signal?: AbortSignal): Promise<void> {
  if (active.value !== 'schedules') return
  const [topicsResult, agentResult] = await Promise.allSettled([
    loadTopics(signal),
    loadAgentRegistry(signal),
  ])
  if (active.value !== 'schedules') return
  if (topicsResult.status === 'fulfilled') {
    topics.value = topicsResult.value
    topicsError.value = ''
  } else {
    topicsError.value = topicsResult.reason instanceof Error ? topicsResult.reason.message : String(topicsResult.reason)
  }
  if (agentResult.status === 'fulfilled') agentRegistry.value = agentResult.value
}

function syncPagePollers(tab: Tab, refreshImmediately: boolean): void {
  if (tab === 'dashboard') {
    dashboardPoller ??= createLivePoller({ task: refreshDashboardData, intervalMs: 15_000 })
    if (!dashboardPoller.running) dashboardPoller.start()
    if (refreshImmediately) void dashboardPoller.refreshNow()
  } else {
    dashboardPoller?.stop()
  }
  if (tab === 'schedules') {
    schedulesPoller ??= createLivePoller({ task: refreshScheduleReferences, intervalMs: 20_000 })
    if (!schedulesPoller.running) schedulesPoller.start()
    if (refreshImmediately) void schedulesPoller.refreshNow()
  } else {
    schedulesPoller?.stop()
  }
}

async function refresh(): Promise<void> {
  loading.value = true
  invalidateQueries()
  const wantsSnapshot = active.value === 'dashboard'
  const wantsReferences = active.value === 'dashboard' || active.value === 'schedules'
  const [healthResult, snapshotResult, topicsResult, sandboxResult, companionResult, coreStatusResult, agentRegistryResult] = await Promise.allSettled([
    loadGatewayHealth(),
    wantsSnapshot ? loadSnapshot() : Promise.resolve(undefined),
    wantsReferences ? loadTopics() : Promise.resolve(undefined),
    loadSandboxes(),
    loadCompanionHealth(),
    loadCoreStatus(),
    wantsReferences ? loadAgentRegistry() : Promise.resolve(undefined),
  ])
  if (healthResult.status === 'fulfilled') {
    health.value = healthResult.value
    error.value = ''
  } else {
    health.value = null
    error.value = healthResult.reason instanceof Error ? healthResult.reason.message : String(healthResult.reason)
  }
  if (snapshotResult.status === 'fulfilled' && snapshotResult.value !== undefined) {
    snapshot.value = snapshotResult.value.snapshot
    health.value = snapshotResult.value.health
  } else if (snapshotResult.status === 'rejected') {
    snapshot.value = null
    error.value = snapshotResult.reason instanceof Error ? snapshotResult.reason.message : String(snapshotResult.reason)
  }
  if (topicsResult.status === 'fulfilled' && topicsResult.value !== undefined) {
    topics.value = topicsResult.value
    topicsError.value = ''
  } else if (topicsResult.status === 'rejected') {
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
  if (agentRegistryResult.status === 'fulfilled' && agentRegistryResult.value !== undefined) {
    agentRegistry.value = agentRegistryResult.value
  } else if (agentRegistryResult.status === 'rejected') {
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

function selectedCoreManifestUrl(): string {
  return localStorage.getItem('she.updateChannel') === 'dev'
    ? DEV_CORE_MANIFEST_URL
    : STABLE_CORE_MANIFEST_URL
}

async function installCore(): Promise<void> {
  if (jobRunning.value) return
  try {
    // Respect the update channel selected in Install & Doctor instead of
    // silently installing a dev core bundle for stable-channel users.
    const manifestUrl = selectedCoreManifestUrl()
    const check = await checkCoreUpdate(manifestUrl)
    if (!check.needsUpdate) return
    await runJob('core-update', { manifestUrl })
    await refresh()
  } catch (cause) {
    jobError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function parseHashRoute(): DeepLinkRoute<Tab> | undefined {
  return parseRouteHash(window.location.hash, ROUTE_TABS.map(tab => tab.id))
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
    if (tab !== 'schedules') scheduleRouteId.value = ''
    if (tab !== 'agents') agentRouteId.value = ''
    if (tab !== 'chat') {
      chatWorkspaceId.value = ''
      chatTopicId.value = ''
    }
  }
  active.value = tab
  setRouteHash(tab, id)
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
  else if (route.tab === 'chat') {
    chatWorkspaceId.value = route.id ?? ''
    chatTopicId.value = ''
  }
}

watch(active, tab => {
  const route = parseHashRoute()
  if (route?.tab !== tab) setRouteHash(tab)
  syncPagePollers(tab, true)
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
  chatWorkspaceId.value = ''
  chatTopicId.value = ''
  chatSessionId.value = ''
  navigateTo('chat')
}

function openChatPrompt(prompt: string): void {
  chatPrompt.value = prompt
  chatWorkspaceId.value = ''
  chatTopicId.value = ''
  chatSessionId.value = ''
  navigateTo('chat')
}

function openChatTopic(topicId: string, sessionId?: string, workspaceId?: string): void {
  chatWorkspaceId.value = workspaceId ?? ''
  chatTopicId.value = topicId
  chatSessionId.value = sessionId ?? ''
  // Workspace is the primary Chat deep link; without one, fall back to the
  // legacy `#/chat/<topicId>` alias and let Chat resolve the Topic as a tag.
  navigateTo('chat', workspaceId ?? topicId)
}

function handleChatWorkspaceChanged(workspaceId: string): void {
  chatWorkspaceId.value = workspaceId
  setRouteHash('chat', workspaceId || undefined, true)
}

function handleChatTopicChanged(topicId: string): void {
  chatTopicId.value = topicId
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
  // Deep links must select the target page before slow status panels load.
  applyHashRoute()
  void refresh()
  // Global poll is health-only. The 500-row snapshot is fetched exclusively
  // by the Dashboard poller, never by every tab.
  globalPoller = createLivePoller({ task: refreshGlobalHealth, intervalMs: 20_000 })
  globalPoller.start()
  syncPagePollers(active.value, false)
  window.addEventListener('popstate', handleHistoryNavigation)
  window.addEventListener('hashchange', handleHistoryNavigation)
})
onBeforeUnmount(() => {
  globalPoller?.stop()
  dashboardPoller?.stop()
  schedulesPoller?.stop()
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
        <div v-for="group in NAV_GROUPS" :key="group.label" class="nav-group">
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
          <h1>{{ TAB_LABELS[active] }}</h1>
          <p>
            {{ remoteMode ? 'GitHub Pages PWA' : 'Local companion' }} ·
            gateway.v1 · {{ health?.version ?? 'offline' }} ·
            PWA v{{ PWA_BUILD_VERSION }} · companion v{{ companion?.version ?? 'offline' }}
          </p>
        </div>
        <button class="refresh" :disabled="loading" @click="refresh">
          {{ loading ? '刷新中…' : '刷新' }}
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
            <li>companion 版本是否满足 v{{ COMPANION_MIN_VERSION }}+，是否正在监听 <code>127.0.0.1:8787</code>。</li>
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
        <ApprovalsPage @open-authorizations="navigateTo('authorizations')" />
      </section>

      <section v-else-if="active === 'authorizations'">
        <AuthorizationsPage />
      </section>

      <section v-else-if="active === 'grants'">
        <ApprovalGrantsPage />
      </section>

      <section v-else-if="active === 'execution-grants'">
        <TaskExecutionGrantsPage />
      </section>

      <section v-else-if="active === 'proposals'">
        <ProposalsPage
          @open-work-tasks="navigateTo('results')"
          @open-approvals="navigateTo('approvals')"
        />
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
        <WorkspacesPage />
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
          :initial-workspace-id="chatWorkspaceId"
          :initial-topic-id="chatTopicId"
          :initial-session-id="chatSessionId"
          :initial-prompt="chatPrompt"
          @open-setup="navigateTo('setup')"
          @open-agents="navigateTo('agents')"
          @open-settings="navigateTo('settings')"
          @open-approvals="navigateTo('approvals')"
          @workspace-changed="handleChatWorkspaceChanged"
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

      <section v-else-if="active === 'settings'">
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
        <h2>{{ TAB_LABELS[active] }} 页面待接入</h2>
        <p>该模块已纳入 M6；后续将接入软件包目录、workspace 权限和 agent 对话。</p>
        <p class="muted">当前可使用 Install & Doctor 检查环境、安装依赖、构建并查看实时日志。</p>
      </section>
    </main>
  </div>
</template>

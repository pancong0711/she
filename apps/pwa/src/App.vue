<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import HelpPanel from './components/HelpPanel.vue'
import AgentMigrationPanel from './components/AgentMigrationPanel.vue'
import WorkspaceAuthorizationPanel from './components/WorkspaceAuthorizationPanel.vue'
import GatewayPanel from './components/GatewayPanel.vue'
import SchedulePanel from './components/SchedulePanel.vue'
import SandboxToolsPanel from './components/SandboxToolsPanel.vue'
import { SANDBOX_RECIPE_PLACEHOLDER, sandboxBootstrapPollAttempts, sandboxCommandForCreate } from './sandbox'
import { parseHashRoute as parseRouteHash, routeHash, type DeepLinkRoute } from './route'
import { extractAgentReportText } from './chat'
import type { AgentDiagnosticsView, AgentInstanceView, AgentRuntimeStatus, AgentSessionView, ArtifactListItem, ConversationBindingView, GatewayHealth, GatewayServerEvent, GatewaySnapshot, RenderIntent, SandboxBrokerHealth, SandboxStats, SandboxView, TaskDetailView, TopicConcurrencyPolicyView } from '@she/protocol'
import {
  BROKER_COMMANDS,
  COMPANION_BUNDLE_URL,
  COMPANION_MIN_VERSION,
  PWA_BUILD_VERSION,
  COMPANION_INSTALLER_URL,
  DEFAULT_COMPANION_URL,
  COMPANION_MANIFEST_URL,
  COMPANION_RELEASE_URL,
  DEFAULT_CORE_MANIFEST_URL,
  INSTALL_COMMANDS,
  REPO_URL,
  applyCompanionUpdate,
  archiveTopic,
  artifactDownloadUrl,
  cancelTaskRequest,
  closeAgentSession,
  createAgentSession,
  createConversationBinding,
  createSandbox,
  createTopic,
  execSandbox,
  pullSandboxImage,
  checkCompanionUpdate,
  checkCoreUpdate,
  coreAction,
  getCompanionUrl,
  isLocalOrigin,
  loadAgentDiagnostics,
  loadAgentRegistry,
  loadAgentRuntime,
  loadAgentSessions,
  refreshAgentHealth,
  updateAgentRegistration,
  loadArtifactText,
  loadAutostart,
  loadCompanionHealth,
  loadHomeStatus,
  loadCoreStatus,
  loadPackages,
  loadPlatformStatus,
  loadPreflight,
  loadSandboxAgentRecipes,
  loadSandboxPreferences,
  recordSandboxAgentInstall,
  resolveSandboxAgentVersion,
  resumeAgentSession,
  loadSandboxStats,
  loadSandboxes,
  loadSnapshot,
  loadTaskDetail,
  loadTopics,
  loadTopic,
  loadUpdatesStatus,
  migrateHome,
  relocateHome,
  loadTaskArtifacts,
  loadWorkerConfig,
  loadWorkspaces,
  restartCompanion,
  resolveSandboxImage,
  retryTaskRequest,
  saveSandboxPreferences,
  saveWorkerConfig,
  setAutostart,
  shutdownCompanion,
  setCompanionUrl,
  submitTaskToTarget,
  unbindConversation,
  updateTopic,
  isVersionOlder,
  startJob,
  streamJobEvents,
  subscribeGatewayEvents,
  type CompanionHealth,
  type CoreStatus,
  type AutostartStatus,
  type CompanionUpdateCheck,
  type CoreUpdateCheck,
  type UpdatesStatus,
  type TopicSummaryView,
  type TopicDetailView,
  type HomeStatus,
  type HomeMigrationReport,
  type HomeRelocationReport,
  type JobEvent,
  type JobSummary,
  type PackageInfo,
  type PackageInstallAlternative,
  type PackageInstallInfo,
  type PackageInstallStep,
  type PlatformStatus,
  type PreflightResult,
  type SandboxAgentRecipe,
  type SandboxAgentVersionResolution,
  type SandboxImageSource,
  type SandboxPreferences,
  type SandboxPreferencesResponse,
  type WorkerConfig,
  type WorkspaceAuthorization,
} from './api'

type Tab = 'dashboard' | 'topics' | 'tasks' | 'agents' | 'schedules' | 'workspaces' | 'sandboxes' | 'chat' | 'migrate' | 'setup' | 'packages' | 'gateway' | 'settings' | 'help'

interface NavGroup {
  readonly label: string
  readonly tabs: readonly { readonly id: Tab; readonly label: string }[]
}

const navGroups: readonly NavGroup[] = [
  { label: '工作台', tabs: [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'chat', label: 'Chat' },
    { id: 'topics', label: 'Topics' },
    { id: 'tasks', label: 'Tasks' },
    { id: 'schedules', label: 'Schedules' },
  ] },
  { label: '运行面', tabs: [
    { id: 'agents', label: 'Agents' },
    { id: 'sandboxes', label: 'Sandboxes' },
    { id: 'workspaces', label: 'Workspaces' },
  ] },
  { label: '接入', tabs: [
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
const selectedTopic = ref<TopicDetailView | null>(null)
const selectedTopicError = ref('')
const selectedTaskDetail = ref<TaskDetailView | null>(null)
const scheduleRouteId = ref('')
const taskDetailError = ref('')
const taskActionBusy = ref('')
const topicCreateOpen = ref(false)
const topicCreateBusy = ref(false)
const topicCreateError = ref('')
const topicCreateDraft = ref({
  title: '',
  workspaceKey: 'default',
  description: '',
  defaultAgentId: 'opencode',
  concurrencyPolicy: 'per-session' as TopicConcurrencyPolicyView,
  tags: '',
})
const topicEditBusy = ref(false)
const topicEditError = ref('')
const topicMutationMessage = ref('')
const topicEditDraft = ref({
  title: '',
  workspaceKey: '',
  description: '',
  defaultAgentId: '',
  concurrencyPolicy: 'serial' as TopicConcurrencyPolicyView,
  tags: '',
})
const bindingDraft = ref({ conversationKey: '', channel: 'pwa', displayName: '', externalChatId: '' })
const bindingBusy = ref(false)
const bindingError = ref('')
const sessionDraft = ref({ agentId: 'opencode', adapterId: 'opencode', sandboxName: '', externalSessionId: '', workspaceKey: '' })
const sessionBusy = ref(false)
const sessionError = ref('')
const sandboxes = ref<readonly SandboxView[]>([])
const brokerHealth = ref<SandboxBrokerHealth | null>(null)
const agentRuntime = ref<AgentRuntimeStatus | null>(null)
const agentRuntimeError = ref('')
const agentRegistry = ref<readonly AgentInstanceView[]>([])
const agentRegistryError = ref('')
const agentRegistryBusy = ref('')
const selectedAgentDiagnostics = ref<AgentDiagnosticsView | null>(null)
const agentDiagnosticsError = ref('')
const selectedChatAgentId = ref('')
const chatSessions = ref<readonly AgentSessionView[]>([])
const selectedChatSessionId = ref('')
const chatSessionMode = ref<'new' | 'reuse' | 'resume'>('new')
const chatSessionsLoading = ref(false)
const sandboxStats = ref<Record<string, SandboxStats>>({})
const sandboxError = ref('')
const sandboxCreateOpen = ref(false)
const sandboxCreating = ref(false)
const sandboxCreateError = ref('')
const sandboxPullStage = ref('')
const sandboxPullLines = ref<string[]>([])
const sandboxPullElapsedSeconds = ref(0)
let sandboxPullTimer: ReturnType<typeof setInterval> | undefined
const sandboxBootstrapStates = ref<Record<string, { state: 'installing' | 'verified' | 'failed'; message: string; startedAt: number }>>({})
const sandboxDraft = ref({
  name: `sbx-${crypto.randomUUID().slice(0, 8)}`,
  role: 'utility',
  agentId: 'opencode',
  image: 'node:24-bookworm',
  imageSource: 'official',
  networkMode: 'egress',
  cpus: 1,
  memoryMb: 1024,
  pids: 256,
  command: 'sleep infinity',
  workspaceAuthorizationId: '',
})
const loadingStats = ref('')
const error = ref('')
const loading = ref(false)
const companion = ref<CompanionHealth | null>(null)
const companionError = ref('')
const remoteMode = !isLocalOrigin()
const companionUrl = ref(getCompanionUrl())
const copied = ref(false)
const job = ref<JobSummary | null>(null)
const jobEvents = ref<JobEvent[]>([])
const jobRunning = ref(false)
const jobError = ref('')
const jobKind = ref('')

interface ChatMessage { id: string; role: 'user' | 'assistant' | 'system'; text: string; at: number }
const chatMessages = ref<ChatMessage[]>([])
const chatInput = ref('')
const chatSending = ref(false)
const chatError = ref('')
const chatTaskId = ref<string | null>(null)
const chatArtifacts = ref<readonly ArtifactListItem[]>([])
const chatStreamMessageId = ref<string | null>(null)
const chatFinalizedTaskId = ref<string | null>(null)
const chatFinalizingTaskId = ref<string | null>(null)
const chatTextDeltaTaskIds = new Set<string>()
const chatLastFailure = ref<{ taskId: string; message: string } | null>(null)
const seenGatewayEvents = new Set<string>()
let chatAbortController: AbortController | undefined
const coreStatus = ref<CoreStatus | null>(null)
const coreError = ref('')
const coreActionRunning = ref('')
const coreActionMessage = ref('')
const coreManifestUrl = ref(DEFAULT_CORE_MANIFEST_URL)
const coreUpdateCheck = ref<CoreUpdateCheck | null>(null)
const coreUpdateError = ref('')
const packages = ref<readonly PackageInfo[]>([])
const packageError = ref('')
const copiedPackageId = ref('')
const copiedDockerGuide = ref(false)
const sandboxRecipeCopied = ref(false)
const copiedInstallAlternative = ref('')
const selectedDockerSource = ref('official')
const preflight = ref<PreflightResult | null>(null)
const preflightError = ref('')
const environmentChecking = ref(false)
const platformStatus = ref<PlatformStatus | null>(null)
const platformError = ref('')
const workerConfigResponse = ref<Awaited<ReturnType<typeof loadWorkerConfig>> | null>(null)
const workerConfig = ref<WorkerConfig | null>(null)
const workerConfigError = ref('')
const workerConfigMessage = ref('')
const workerConfigSaving = ref(false)
const workerConfigDirty = ref(false)
const detectedModelKey = ref('')
const companionActionRunning = ref('')
const companionUpdateCheck = ref<CompanionUpdateCheck | null>(null)
const updatesStatus = ref<UpdatesStatus | null>(null)
const updatesStatusLoading = ref(false)
const homeStatus = ref<HomeStatus | null>(null)
const homeMigrationReport = ref<HomeMigrationReport | null>(null)
const homeRelocationReport = ref<HomeRelocationReport | null>(null)
const homeRelocationTarget = ref('')
const homeRelocationBusy = ref(false)
const homeMigrationBusy = ref(false)
const homeMigrationError = ref('')
const companionUpdateError = ref('')
const companionMessage = ref('')
const autostart = ref<AutostartStatus | null>(null)
const autostartError = ref('')
const autostartBusy = ref(false)
const sandboxPreferences = ref<SandboxPreferencesResponse | null>(null)
const sandboxWorkspaceOptions = ref<readonly WorkspaceAuthorization[]>([])
const sandboxWorkspaceOptionsError = ref('')
const sandboxAgentRecipes = ref<readonly SandboxAgentRecipe[]>([])
const sandboxAgentRecipeError = ref('')
const sandboxAgentRecipeId = ref('')
const sandboxAgentVersion = ref('')
const sandboxAgentVersionResolution = ref<SandboxAgentVersionResolution | null>(null)
const sandboxAgentVersionChecking = ref(false)
const selectedSandboxAgentRecipe = computed(() => sandboxAgentRecipes.value.find(item => item.id === sandboxAgentRecipeId.value))
const sandboxPreferenceForm = ref<SandboxPreferences | null>(null)
const sandboxPreferenceError = ref('')
const sandboxPreferenceMessage = ref('')
const sandboxPreferenceSaving = ref(false)
const sandboxPreferencesDirty = ref(false)
let sandboxImageSourceInitialized = false
let timer: ReturnType<typeof setInterval> | undefined

const sandboxImageSources = computed<readonly SandboxImageSource[]>(() => sandboxPreferences.value?.imageSources ?? [{
  id: 'official',
  label: 'Docker Hub 官方源',
  registryPrefix: null,
  description: '直接使用 docker.io；需要能访问 registry-1.docker.io。',
}])
const selectedSandboxImageSource = computed(() => sandboxImageSources.value.find(source => source.id === sandboxDraft.value.imageSource))
const selectedSandboxImagePreset = computed(() => sandboxPreferences.value?.catalog.find(preset => preset.image === sandboxDraft.value.image))
const sandboxResolvedImage = computed(() => resolveSandboxImage(
  sandboxDraft.value.image,
  selectedSandboxImageSource.value,
  selectedSandboxImagePreset.value?.localOnly === true,
))
const selectedPreferenceImageSource = computed(() => sandboxImageSources.value.find(source => source.id === sandboxPreferenceForm.value?.imageSource))
const selectedPreferenceImagePreset = computed(() => sandboxPreferences.value?.catalog.find(preset => preset.image === sandboxPreferenceForm.value?.defaultImage))
const resolvedPreferenceImage = computed(() => resolveSandboxImage(
  sandboxPreferenceForm.value?.defaultImage ?? '',
  selectedPreferenceImageSource.value,
  selectedPreferenceImagePreset.value?.localOnly === true,
))

const iconUrl = `${import.meta.env.BASE_URL}icons/she.svg`
const tasks = computed(() => [...(snapshot.value?.tasks ?? [])].reverse())
const runningTasks = computed(() => tasks.value.filter(task => ['dispatching', 'submitted', 'running'].includes(task.status)).length)
const failedTasks = computed(() => tasks.value.filter(task => ['failed', 'needs_attention'].includes(task.status)).length)
const jobWarnings = computed(() => jobEvents.value.filter((event): event is Extract<JobEvent, { type: 'check' }> => event.type === 'check' && event.status === 'warn'))
const online = computed(() => health.value?.status === 'ok')
const brokerOnline = computed(() => brokerHealth.value?.status === 'ok')
const companionOnline = computed(() => companion.value !== null)
const companionTarget = computed(() => remoteMode ? (companionUrl.value.trim() || DEFAULT_COMPANION_URL) : window.location.origin)
const remoteConnectionIssue = computed(() => remoteMode && !companionOnline.value
  ? (companionError.value || 'companion 尚未连接。请确认本机 companion 正在运行，并允许浏览器访问本地网络。')
  : '')
const companionOutdated = computed(() => companion.value !== null && isVersionOlder(companion.value.version, COMPANION_MIN_VERSION))
const selectedChatAgent = computed(() => agentRegistry.value.find(agent => agent.id === selectedChatAgentId.value))
const enabledAgentRegistry = computed(() => agentRegistry.value.filter(agent => agent.enabled))
const selectedChatSession = computed(() => chatSessions.value.find(session => session.id === selectedChatSessionId.value))

function markWorkerDirty(): void {
  workerConfigDirty.value = true
  workerConfigMessage.value = ''
}

function markSandboxPreferencesDirty(): void {
  sandboxPreferencesDirty.value = true
  sandboxPreferenceMessage.value = ''
}

async function refreshLive(): Promise<void> {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  const jobs: Promise<void>[] = [
    loadSnapshot().then(result => {
      health.value = result.health
      snapshot.value = result.snapshot
      error.value = ''
      const activeChatTaskId = chatTaskId.value
      if (activeChatTaskId !== null && result.snapshot.tasks.some(task => task.taskId === activeChatTaskId && task.status === 'succeeded')) {
        void finalizeChatTask(activeChatTaskId)
      }
    }).catch(cause => {
      health.value = null
      snapshot.value = null
      error.value = cause instanceof Error ? cause.message : String(cause)
    }),
  ]
  if (['dashboard', 'topics', 'tasks', 'schedules', 'chat'].includes(active.value)) {
    jobs.push(loadTopics().then(result => {
      topics.value = result
      topicsError.value = ''
    }).catch(cause => {
      topics.value = []
      topicsError.value = cause instanceof Error ? cause.message : String(cause)
    }))
  }
  if (['dashboard', 'agents', 'sandboxes', 'chat', 'schedules'].includes(active.value)) {
    jobs.push(loadAgentRegistry().then(result => {
      agentRegistry.value = result
      agentRegistryError.value = ''
      const current = result.find(agent => agent.id === selectedChatAgentId.value)
      if (current === undefined) {
        selectedChatAgentId.value = result.find(agent => agent.enabled)?.id
          ?? result.find(agent => agent.id === 'host:opencode-default')?.id
          ?? ''
        selectedChatSessionId.value = ''
        chatSessionMode.value = 'new'
        void loadChatAgentSessions()
      }
    }).catch(cause => {
      agentRegistry.value = []
      agentRegistryError.value = cause instanceof Error ? cause.message : String(cause)
    }))
  }
  if (['dashboard', 'sandboxes', 'chat'].includes(active.value)) {
    jobs.push(loadSandboxes().then(result => {
      brokerHealth.value = result.health
      sandboxes.value = result.sandboxes
      sandboxError.value = ''
    }).catch(cause => {
      brokerHealth.value = null
      sandboxes.value = []
      sandboxError.value = cause instanceof Error ? cause.message : String(cause)
    }))
  }
  await Promise.allSettled(jobs)
}

async function refresh(): Promise<void> {
  loading.value = true
  const [snapshotResult, topicsResult, sandboxResult, companionResult, coreStatusResult, packageResult, workerConfigResult, preflightResult, agentRuntimeResult, agentRegistryResult, platformResult, autostartResult, sandboxPreferencesResult, workspaceResult] = await Promise.allSettled([
    loadSnapshot(),
    loadTopics(),
    loadSandboxes(),
    loadCompanionHealth(),
    loadCoreStatus(),
    loadPackages(),
    loadWorkerConfig(),
    loadPreflight(),
    loadAgentRuntime(),
    loadAgentRegistry(),
    loadPlatformStatus(),
    loadAutostart(),
    loadSandboxPreferences(),
    loadWorkspaces(),
  ])
  if (snapshotResult.status === 'fulfilled') {
    health.value = snapshotResult.value.health
    snapshot.value = snapshotResult.value.snapshot
    error.value = ''
    const activeChatTaskId = chatTaskId.value
    if (activeChatTaskId !== null && snapshotResult.value.snapshot.tasks.some(task => task.taskId === activeChatTaskId && task.status === 'succeeded')) {
      void finalizeChatTask(activeChatTaskId)
    }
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
    sandboxError.value = ''
  } else {
    brokerHealth.value = null
    sandboxes.value = []
    sandboxError.value = sandboxResult.reason instanceof Error ? sandboxResult.reason.message : String(sandboxResult.reason)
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
    coreError.value = ''
  } else {
    coreStatus.value = null
    coreError.value = coreStatusResult.reason instanceof Error ? coreStatusResult.reason.message : String(coreStatusResult.reason)
  }
  if (packageResult.status === 'fulfilled') {
    packages.value = packageResult.value
    packageError.value = ''
  } else {
    packages.value = []
    packageError.value = packageResult.reason instanceof Error ? packageResult.reason.message : String(packageResult.reason)
  }
  if (preflightResult.status === 'fulfilled') {
    preflight.value = preflightResult.value
    preflightError.value = ''
  } else {
    preflight.value = null
    preflightError.value = preflightResult.reason instanceof Error ? preflightResult.reason.message : String(preflightResult.reason)
  }
  if (agentRuntimeResult.status === 'fulfilled') {
    agentRuntime.value = agentRuntimeResult.value
    agentRuntimeError.value = ''
  } else {
    agentRuntime.value = null
    agentRuntimeError.value = agentRuntimeResult.reason instanceof Error ? agentRuntimeResult.reason.message : String(agentRuntimeResult.reason)
  }
  if (agentRegistryResult.status === 'fulfilled') {
    agentRegistry.value = agentRegistryResult.value
    agentRegistryError.value = ''
    const current = agentRegistryResult.value.find(agent => agent.id === selectedChatAgentId.value)
    if (current === undefined) {
      selectedChatAgentId.value = agentRegistryResult.value.find(agent => agent.enabled)?.id
        ?? agentRegistryResult.value.find(agent => agent.id === 'host:opencode-default')?.id
        ?? ''
      selectedChatSessionId.value = ''
      chatSessionMode.value = 'new'
      void loadChatAgentSessions()
    }
  } else {
    agentRegistry.value = []
    agentRegistryError.value = agentRegistryResult.reason instanceof Error ? agentRegistryResult.reason.message : String(agentRegistryResult.reason)
  }
  if (platformResult.status === 'fulfilled') {
    platformStatus.value = platformResult.value
    platformError.value = ''
  } else {
    platformStatus.value = null
    platformError.value = platformResult.reason instanceof Error ? platformResult.reason.message : String(platformResult.reason)
  }
  if (autostartResult.status === 'fulfilled') {
    autostart.value = autostartResult.value
    autostartError.value = ''
  } else {
    autostart.value = null
    autostartError.value = autostartResult.reason instanceof Error ? autostartResult.reason.message : String(autostartResult.reason)
  }
  if (sandboxPreferencesResult.status === 'fulfilled') {
    sandboxPreferences.value = sandboxPreferencesResult.value
    if (!sandboxPreferencesDirty.value) {
      sandboxPreferenceForm.value = { ...sandboxPreferencesResult.value.config, resources: { ...sandboxPreferencesResult.value.config.resources } }
    }
    if (!sandboxImageSourceInitialized) {
      sandboxDraft.value.imageSource = sandboxPreferencesResult.value.config.imageSource
      sandboxImageSourceInitialized = true
    } else if (!(sandboxPreferencesResult.value.imageSources ?? []).some(source => source.id === sandboxDraft.value.imageSource)) {
      sandboxDraft.value.imageSource = 'official'
    }
    sandboxPreferenceError.value = ''
  } else {
    sandboxPreferences.value = null
    sandboxPreferenceForm.value = null
    sandboxPreferenceError.value = sandboxPreferencesResult.reason instanceof Error ? sandboxPreferencesResult.reason.message : String(sandboxPreferencesResult.reason)
  }
  if (workspaceResult.status === 'fulfilled') {
    sandboxWorkspaceOptions.value = workspaceResult.value.workspaces
    sandboxWorkspaceOptionsError.value = ''
  } else {
    sandboxWorkspaceOptions.value = []
    sandboxWorkspaceOptionsError.value = workspaceResult.reason instanceof Error ? workspaceResult.reason.message : String(workspaceResult.reason)
  }
  if (workerConfigResult.status === 'fulfilled') {
    workerConfigResponse.value = workerConfigResult.value
    if (!workerConfigDirty.value) {
      workerConfig.value = {
        ...workerConfigResult.value.config,
        model: workerConfigResult.value.config.model ?? { providerId: '', modelId: '' },
      }
    }
    workerConfigError.value = ''
  } else {
    workerConfigError.value = workerConfigResult.reason instanceof Error ? workerConfigResult.reason.message : String(workerConfigResult.reason)
  }
  loading.value = false
  void refreshHomeStatus()
}

async function saveWorker(restart: boolean): Promise<void> {
  if (workerConfig.value === null || workerConfigSaving.value) return
  workerConfigSaving.value = true
  workerConfigError.value = ''
  workerConfigMessage.value = ''
  try {
    const { model, ...rest } = workerConfig.value
    const payload: WorkerConfig = {
      ...rest,
      ...(model !== undefined && model.providerId.trim() !== '' && model.modelId.trim() !== ''
        ? { model: { providerId: model.providerId.trim(), modelId: model.modelId.trim(), ...(model.variant === undefined || model.variant.trim() === '' ? {} : { variant: model.variant.trim() }) } }
        : {}),
    }
    workerConfigResponse.value = await saveWorkerConfig(payload)
    workerConfig.value = workerConfigResponse.value.config
    workerConfigDirty.value = false
    if (restart && coreStatus.value?.installed.current !== null) {
      await runCoreAction('restart')
      await refresh()
      if (agentRuntime.value?.health.ok === true) {
        workerConfigMessage.value = `已保存并重启 core；OpenCode health 正常（${agentRuntime.value.health.version ?? 'version unknown'}），worker 已应用配置。`
      } else {
        workerConfigError.value = `已保存并重启 core，但 OpenCode health 失败：${agentRuntime.value?.health.detail ?? 'unknown'}。任务会快速失败，请检查 OpenCode URL、用户名和凭据文件。`
      }
    } else {
      workerConfigMessage.value = '已保存。需要重启 core 后生效。'
    }
    await refresh()
  } catch (cause) {
    workerConfigError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    workerConfigSaving.value = false
  }
}

async function forceReloadLocalPwa(): Promise<void> {
  try {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations()
      await Promise.all(registrations.map(registration => registration.unregister()))
    }
    if ('caches' in window) {
      const keys = await caches.keys()
      await Promise.all(keys.map(key => caches.delete(key)))
    }
  } catch {
    // Reload still helps even if cleanup APIs are unavailable.
  }
  window.location.replace(`${window.location.pathname}?refresh=${Date.now()}`)
}

function applyTopicEditDraft(topic: TopicDetailView): void {
  topicEditDraft.value = {
    title: topic.title,
    workspaceKey: topic.workspaceKey,
    description: topic.description ?? '',
    defaultAgentId: topic.defaultAgentId ?? '',
    concurrencyPolicy: topic.concurrencyPolicy,
    tags: topic.tags?.join(', ') ?? '',
  }
  bindingDraft.value = { conversationKey: '', channel: 'pwa', displayName: '', externalChatId: '' }
  sessionDraft.value = {
    agentId: topic.defaultAgentId ?? 'opencode',
    adapterId: topic.defaultAgentId ?? 'opencode',
    sandboxName: '',
    externalSessionId: '',
    workspaceKey: topic.workspaceKey,
  }
}

async function refreshTopicsOnly(): Promise<void> {
  try {
    topics.value = await loadTopics()
    topicsError.value = ''
  } catch (cause) {
    topicsError.value = cause instanceof Error ? cause.message : String(cause)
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
    if (tab !== 'topics') selectedTopic.value = null
    if (tab !== 'tasks') selectedTaskDetail.value = null
    if (tab === 'topics') selectedTopic.value = null
    if (tab === 'tasks') selectedTaskDetail.value = null
    if (tab === 'schedules') scheduleRouteId.value = ''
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
  if (route.tab === 'topics') {
    if (route.id === undefined) selectedTopic.value = null
    else void openTopic(route.id)
  } else if (route.tab === 'tasks') {
    if (route.id === undefined) selectedTaskDetail.value = null
    else void openTaskDetail(route.id)
  } else if (route.tab === 'schedules') {
    scheduleRouteId.value = route.id ?? ''
  }
}

watch(active, tab => {
  const route = parseHashRoute()
  if (route?.tab !== tab) setRouteHash(tab)
})

async function openTopic(topicId: string): Promise<void> {
  selectedTopicError.value = ''
  try {
    selectedTopic.value = await loadTopic(topicId)
    applyTopicEditDraft(selectedTopic.value)
    topicEditError.value = ''
    setRouteHash('topics', topicId, true)
  } catch (cause) {
    selectedTopic.value = null
    selectedTopicError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function closeTopicDetail(): void {
  selectedTopic.value = null
  setRouteHash('topics', undefined, true)
}

function closeTaskDetail(): void {
  selectedTaskDetail.value = null
  setRouteHash('tasks', undefined, true)
}

function openScheduleFromPanel(scheduleId: string): void {
  scheduleRouteId.value = scheduleId
  setRouteHash('schedules', scheduleId, true)
}

function closeScheduleDetail(): void {
  scheduleRouteId.value = ''
  setRouteHash('schedules', undefined, true)
}

async function openTaskFromSchedule(taskId: string): Promise<void> {
  navigateTo('tasks')
  await openTaskDetail(taskId)
}

async function createTopicAction(): Promise<void> {
  if (topicCreateBusy.value) return
  const title = topicCreateDraft.value.title.trim()
  const workspaceKey = topicCreateDraft.value.workspaceKey.trim()
  if (title === '' || workspaceKey === '') {
    topicCreateError.value = '标题和 workspaceKey 不能为空。'
    return
  }
  topicCreateBusy.value = true
  topicCreateError.value = ''
  try {
    const created = await createTopic({
      title,
      workspaceKey,
      ...(topicCreateDraft.value.description.trim() === '' ? {} : { description: topicCreateDraft.value.description.trim() }),
      ...(topicCreateDraft.value.defaultAgentId.trim() === '' ? {} : { defaultAgentId: topicCreateDraft.value.defaultAgentId.trim() }),
      concurrencyPolicy: topicCreateDraft.value.concurrencyPolicy,
      ...(topicCreateDraft.value.tags.trim() === '' ? {} : { tags: topicCreateDraft.value.tags.split(',').map(tag => tag.trim()).filter(Boolean) }),
    })
    await refreshTopicsOnly()
    selectedTopic.value = created
    applyTopicEditDraft(created)
    topicMutationMessage.value = `已创建 Topic ${created.id}。`
    topicCreateOpen.value = false
    topicCreateDraft.value = { title: '', workspaceKey: 'default', description: '', defaultAgentId: 'opencode', concurrencyPolicy: 'per-session', tags: '' }
  } catch (cause) {
    topicCreateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    topicCreateBusy.value = false
  }
}

async function saveTopicDetails(): Promise<void> {
  if (selectedTopic.value === null || topicEditBusy.value) return
  const title = topicEditDraft.value.title.trim()
  const workspaceKey = topicEditDraft.value.workspaceKey.trim()
  if (title === '' || workspaceKey === '') {
    topicEditError.value = '标题和 workspaceKey 不能为空。'
    return
  }
  topicEditBusy.value = true
  topicEditError.value = ''
  try {
    const updated = await updateTopic(selectedTopic.value.id, {
      title,
      workspaceKey,
      description: topicEditDraft.value.description.trim() === '' ? null : topicEditDraft.value.description.trim(),
      defaultAgentId: topicEditDraft.value.defaultAgentId.trim() === '' ? null : topicEditDraft.value.defaultAgentId.trim(),
      concurrencyPolicy: topicEditDraft.value.concurrencyPolicy,
      tags: topicEditDraft.value.tags.trim() === '' ? null : topicEditDraft.value.tags.split(',').map(tag => tag.trim()).filter(Boolean),
    })
    selectedTopic.value = updated
    applyTopicEditDraft(updated)
    await refreshTopicsOnly()
    topicMutationMessage.value = 'Topic 元数据已保存。'
  } catch (cause) {
    topicEditError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    topicEditBusy.value = false
  }
}

async function setTopicStatus(status: 'active' | 'paused' | 'archived'): Promise<void> {
  if (selectedTopic.value === null) return
  if (status === 'archived' && !window.confirm(`归档 Topic ${selectedTopic.value.id}？历史 task/artifact 不会被删除。`)) return
  topicMutationMessage.value = ''
  try {
    const updated = status === 'archived'
      ? await archiveTopic(selectedTopic.value.id)
      : await updateTopic(selectedTopic.value.id, { status })
    selectedTopic.value = updated
    applyTopicEditDraft(updated)
    await refreshTopicsOnly()
    topicMutationMessage.value = `Topic 状态已设为 ${status}。`
  } catch (cause) {
    topicEditError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function addConversationBinding(): Promise<void> {
  if (selectedTopic.value === null || bindingBusy.value) return
  const conversationKey = bindingDraft.value.conversationKey.trim()
  if (conversationKey === '') {
    bindingError.value = 'conversationKey 不能为空。'
    return
  }
  bindingBusy.value = true
  bindingError.value = ''
  try {
    await createConversationBinding(selectedTopic.value.id, {
      conversationKey,
      channel: bindingDraft.value.channel.trim() || 'unknown',
      ...(bindingDraft.value.displayName.trim() === '' ? {} : { displayName: bindingDraft.value.displayName.trim() }),
      ...(bindingDraft.value.externalChatId.trim() === '' ? {} : { externalChatId: bindingDraft.value.externalChatId.trim() }),
    })
    await openTopic(selectedTopic.value.id)
    await refreshTopicsOnly()
    topicMutationMessage.value = `已绑定 ${conversationKey}。`
  } catch (cause) {
    bindingError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    bindingBusy.value = false
  }
}

async function removeConversationBinding(binding: ConversationBindingView): Promise<void> {
  if (!window.confirm(`解绑 ${binding.conversationKey}？`)) return
  bindingBusy.value = true
  bindingError.value = ''
  try {
    await unbindConversation(binding.id)
    if (selectedTopic.value !== null) await openTopic(selectedTopic.value.id)
    await refreshTopicsOnly()
    topicMutationMessage.value = `已解绑 ${binding.conversationKey}。`
  } catch (cause) {
    bindingError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    bindingBusy.value = false
  }
}

async function addAgentSession(): Promise<void> {
  if (selectedTopic.value === null || sessionBusy.value) return
  const agentId = sessionDraft.value.agentId.trim()
  if (agentId === '') {
    sessionError.value = 'agentId 不能为空。'
    return
  }
  sessionBusy.value = true
  sessionError.value = ''
  try {
    await createAgentSession(selectedTopic.value.id, {
      agentId,
      adapterId: sessionDraft.value.adapterId.trim() || agentId,
      ...(sessionDraft.value.sandboxName.trim() === '' ? {} : { sandboxName: sessionDraft.value.sandboxName.trim() }),
      ...(sessionDraft.value.externalSessionId.trim() === '' ? {} : { externalSessionId: sessionDraft.value.externalSessionId.trim() }),
      ...(sessionDraft.value.workspaceKey.trim() === '' ? {} : { workspaceKey: sessionDraft.value.workspaceKey.trim() }),
      state: 'idle',
    })
    await openTopic(selectedTopic.value.id)
    await refreshTopicsOnly()
    topicMutationMessage.value = `已为 ${agentId} 创建 AgentSession。`
  } catch (cause) {
    sessionError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sessionBusy.value = false
  }
}

async function changeAgentSessionState(session: AgentSessionView, action: 'resume' | 'close'): Promise<void> {
  if (sessionBusy.value) return
  if (action === 'close' && !window.confirm(`关闭 session ${session.id}？历史 task 不会删除。`)) return
  sessionBusy.value = true
  sessionError.value = ''
  try {
    if (action === 'resume') await resumeAgentSession(session.id)
    else await closeAgentSession(session.id)
    if (selectedTopic.value !== null) await openTopic(selectedTopic.value.id)
    topicMutationMessage.value = action === 'resume' ? 'Session 已恢复为 idle。' : 'Session 已关闭。'
  } catch (cause) {
    sessionError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sessionBusy.value = false
  }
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

async function recheckEnvironment(): Promise<void> {
  if (environmentChecking.value) return
  environmentChecking.value = true
  preflightError.value = ''
  try {
    await runJob('doctor')
    const next = await loadPreflight()
    preflight.value = next
    if (next.at === null) {
      preflightError.value = jobError.value || 'companion 返回了空的环境检查结果。'
    }
  } catch (cause) {
    preflightError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    environmentChecking.value = false
  }
}

async function refreshPreflightOnly(): Promise<void> {
  preflightError.value = ''
  try {
    preflight.value = await loadPreflight()
    if (preflight.value.at === null) preflightError.value = '还没有可用的环境检查结果，请先重新检查环境。'
  } catch (cause) {
    preflightError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function copyInstallCommands(): Promise<void> {
  try {
    await navigator.clipboard.writeText(INSTALL_COMMANDS.join('\n'))
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch {
    copied.value = false
  }
}

async function waitForCompanion(timeoutMs = 30_000): Promise<CompanionHealth> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      return await loadCompanionHealth()
    } catch {
      await new Promise(resolvePromise => setTimeout(resolvePromise, 500))
    }
  }
  throw new Error('companion did not become reachable; run start.sh/start.command/start.bat to restart it')
}

async function restartCompanionFromPage(): Promise<void> {
  if (companionActionRunning.value !== '') return
  companionActionRunning.value = 'restart'
  companionMessage.value = ''
  companionUpdateError.value = ''
  try {
    await restartCompanion()
    companion.value = null
    const next = await waitForCompanion()
    companion.value = next
    await refresh()
    companionMessage.value = `Companion 已重启，当前版本 ${next.version}。`
  } catch (cause) {
    companionUpdateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    companionActionRunning.value = ''
  }
}

async function toggleAutostart(enabled: boolean): Promise<void> {
  if (autostartBusy.value) return
  autostartBusy.value = true
  autostartError.value = ''
  companionMessage.value = ''
  try {
    autostart.value = await setAutostart(enabled)
    companionMessage.value = enabled ? '已启用登录自启动。' : '已关闭登录自启动。'
  } catch (cause) {
    autostartError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    autostartBusy.value = false
  }
}

async function shutdownCompanionFromPage(): Promise<void> {
  if (companionActionRunning.value !== '') return
  if (!window.confirm('停止 companion 后，本页面将无法再访问本地 API。可通过已安装的 she-companion 启动器恢复；尚未安装启动器时才需要重新运行一次 start.sh。继续吗？')) return
  companionActionRunning.value = 'shutdown'
  companionMessage.value = ''
  companionUpdateError.value = ''
  try {
    await shutdownCompanion()
    companion.value = null
    companionMessage.value = 'Companion 已停止。可运行已安装的 she-companion/launcher 恢复；尚未安装时再运行一次 start.sh/start.command/start.bat。'
  } catch (cause) {
    companionUpdateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    companionActionRunning.value = ''
  }
}

async function checkCompanionUpdateFromPage(): Promise<void> {
  if (companionActionRunning.value !== '') return
  companionActionRunning.value = 'check-update'
  companionUpdateError.value = ''
  companionMessage.value = ''
  companionUpdateCheck.value = null
  try {
    companionUpdateCheck.value = await checkCompanionUpdate(COMPANION_MANIFEST_URL)
    if (!companionUpdateCheck.value.needsUpdate) companionMessage.value = `Companion 已是 ${companionUpdateCheck.value.current}。`
  } catch (cause) {
    companionUpdateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    companionActionRunning.value = ''
  }
}

async function refreshHomeStatus(): Promise<void> {
  try {
    homeStatus.value = await loadHomeStatus()
    homeMigrationError.value = ''
  } catch (cause) {
    homeMigrationError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function relocateHomeLayout(): Promise<void> {
  if (homeRelocationBusy.value) return
  const target = homeRelocationTarget.value.trim()
  if (target === '') {
    homeMigrationError.value = '请输入新的 SHE_HOME 绝对路径。'
    return
  }
  if (!window.confirm(`将 SHE_HOME 从当前目录复制到 ${target} 并重启？旧目录不会自动删除。继续吗？`)) return
  homeRelocationBusy.value = true
  homeMigrationError.value = ''
  companionMessage.value = ''
  try {
    homeRelocationReport.value = await relocateHome(target)
    companion.value = null
    const next = await waitForCompanion(90_000)
    companion.value = next
    await refresh()
    companionMessage.value = `SHE_HOME 已迁移到 ${homeRelocationReport.value.to}，旧目录仍保留，确认数据无误后可手动删除。`
  } catch (cause) {
    homeMigrationError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    homeRelocationBusy.value = false
  }
}

async function migrateHomeLayout(): Promise<void> {
  if (homeMigrationBusy.value) return
  if (!window.confirm('将旧 companion/config/state 目录复制到 SHE_HOME？不会删除旧目录，完成后需要重启 SHE。继续吗？')) return
  homeMigrationBusy.value = true
  homeMigrationError.value = ''
  try {
    homeMigrationReport.value = await migrateHome()
    await refreshHomeStatus()
    companionMessage.value = '旧目录已复制到 SHE_HOME；请重启 SHE 后使用新布局。'
  } catch (cause) {
    homeMigrationError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    homeMigrationBusy.value = false
  }
}

async function checkAllUpdatesFromPage(): Promise<void> {
  if (updatesStatusLoading.value) return
  updatesStatusLoading.value = true
  companionUpdateError.value = ''
  try {
    updatesStatus.value = await loadUpdatesStatus()
  } catch (cause) {
    companionUpdateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    updatesStatusLoading.value = false
  }
}

async function installCompanionUpdateFromPage(): Promise<void> {
  if (companionActionRunning.value !== '' || companionUpdateCheck.value === null) return
  const target = companionUpdateCheck.value.available
  if (!window.confirm(`安装 companion ${target} 并重启？安装使用 checksum 校验；新进程启动失败时 supervisor 会尝试回滚。`)) return
  companionActionRunning.value = 'apply-update'
  companionUpdateError.value = ''
  companionMessage.value = `正在安装 companion ${target}…`
  try {
    const result = await applyCompanionUpdate(COMPANION_MANIFEST_URL)
    companion.value = null
    const next = await waitForCompanion(45_000)
    companion.value = next
    await refresh()
    companionMessage.value = `Companion 已更新到 ${next.version}。`
    companionUpdateCheck.value = null
    if (result.from === next.version) companionUpdateError.value = '版本未变化，更新可能未生效。'
  } catch (cause) {
    companionUpdateError.value = cause instanceof Error ? cause.message : String(cause)
    companionMessage.value = '更新未确认成功。请检查是否仍运行旧进程；必要时重新运行 launcher。'
  } finally {
    companionActionRunning.value = ''
  }
}

async function waitForCoreReadiness(timeoutMs = 12_000): Promise<CoreStatus | null> {
  const deadline = Date.now() + timeoutMs
  let latest: CoreStatus | null = coreStatus.value
  while (Date.now() < deadline) {
    await new Promise(resolvePromise => setTimeout(resolvePromise, 500))
    try {
      latest = await loadCoreStatus()
      coreStatus.value = latest
      if (latest.controlPlane.reachable && latest.broker.reachable) return latest
    } catch {
      // The companion may still be observing the core transition.
    }
  }
  return latest
}

async function runCoreAction(action: 'start' | 'stop' | 'restart'): Promise<void> {
  if (coreActionRunning.value !== '') return
  coreActionRunning.value = action
  coreError.value = ''
  coreActionMessage.value = action === 'start'
    ? '正在启动 core，通常需要 2–20 秒；请等待 health check 完成…'
    : action === 'stop'
      ? '正在停止 core，若检测到外部 core 会先请求优雅退出…'
      : '正在重启 core，将先停止旧实例再启动，最长可能需要 20 秒…'
  try {
    const result = await coreAction(action)
    coreStatus.value = result.status
    let finalStatus = result.status
    if (action !== 'stop' && !(finalStatus.controlPlane.reachable && finalStatus.broker.reachable)) {
      finalStatus = await waitForCoreReadiness() ?? finalStatus
      coreStatus.value = finalStatus
    }
    await refresh()
    const controlOk = finalStatus.controlPlane.reachable
    const brokerOk = finalStatus.broker.reachable
    if (action === 'stop') {
      if (controlOk) {
        coreError.value = '停止请求完成，但 control plane 仍可达；core 可能仍未退出。'
      } else {
        coreActionMessage.value = 'Core 已停止。'
      }
    } else if (controlOk && brokerOk) {
      coreActionMessage.value = action === 'restart'
        ? 'Core 已重启并通过 control-plane + broker health check。'
        : finalStatus.supervisor.external
          ? '检测到外部 core 正在运行，且 control-plane + broker 可达；点击重启可让 companion 重新接管。'
          : 'Core 已启动并通过 control-plane + broker health check。'
    } else {
      const healthError = result.health.error ?? finalStatus.supervisor.lastError
      const missing = [
        controlOk ? '' : 'control-plane unreachable',
        brokerOk ? '' : 'broker unreachable',
      ].filter(Boolean).join('; ')
      coreError.value = `Core 未通过健康检查：${missing}${healthError ? `；${healthError}` : ''}。请查看下方 core 日志，必要时停止后重新启动。`
    }
  } catch (cause) {
    coreError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    coreActionRunning.value = ''
  }
}

async function runCoreUpdateCheck(): Promise<void> {
  coreUpdateError.value = ''
  coreUpdateCheck.value = null
  try {
    coreUpdateCheck.value = await checkCoreUpdate(coreManifestUrl.value)
  } catch (cause) {
    coreUpdateError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function saveSandboxPreference(): Promise<void> {
  if (sandboxPreferenceForm.value === null || sandboxPreferenceSaving.value) return
  sandboxPreferenceSaving.value = true
  sandboxPreferenceError.value = ''
  sandboxPreferenceMessage.value = ''
  try {
    sandboxPreferences.value = await saveSandboxPreferences(sandboxPreferenceForm.value)
    sandboxPreferenceForm.value = { ...sandboxPreferences.value.config, resources: { ...sandboxPreferences.value.config.resources } }
    sandboxPreferencesDirty.value = false
    sandboxPreferenceMessage.value = 'Sandbox 默认镜像与资源配置已保存；Agent Migration 新计划会使用这些默认值。'
  } catch (cause) {
    sandboxPreferenceError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sandboxPreferenceSaving.value = false
  }
}

async function installCore(): Promise<void> {
  if (jobRunning.value) return
  coreUpdateError.value = ''
  try {
    const check = await checkCoreUpdate(coreManifestUrl.value)
    coreUpdateCheck.value = check
    if (!check.needsUpdate) {
      coreUpdateError.value = check.current === null
        ? 'manifest 没有返回可安装的 Core 版本。'
        : `当前 Core 已是 ${check.current}，无需安装。`
      return
    }
    await applyCoreUpdate()
  } catch (cause) {
    coreUpdateError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function applyCoreUpdate(): Promise<void> {
  coreUpdateError.value = ''
  await runJob('core-update', { manifestUrl: coreManifestUrl.value })
  await refresh()
}

async function loadSandboxRecipes(): Promise<void> {
  try {
    sandboxAgentRecipes.value = await loadSandboxAgentRecipes()
    sandboxAgentRecipeError.value = ''
  } catch (cause) {
    sandboxAgentRecipes.value = []
    sandboxAgentRecipeError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function applySandboxAgentRecipe(): void {
  const recipe = selectedSandboxAgentRecipe.value
  if (recipe === undefined) {
    sandboxAgentVersion.value = ''
    sandboxAgentVersionResolution.value = null
    sandboxDraft.value = {
      ...sandboxDraft.value,
      command: 'sleep infinity',
    }
    return
  }
  sandboxAgentVersion.value = recipe.version
  sandboxAgentVersionResolution.value = null
  sandboxDraft.value = {
    ...sandboxDraft.value,
    agentId: recipe.id,
    image: recipe.image,
    networkMode: recipe.networkMode,
    // The UI disables this field while a recipe is selected. The actual
    // command is resolved from the pinned recipe at submit time.
    command: 'sleep infinity',
  }
}

async function checkSandboxAgentVersion(): Promise<void> {
  const recipe = selectedSandboxAgentRecipe.value
  if (recipe === undefined || sandboxAgentVersionChecking.value) return
  sandboxAgentVersionChecking.value = true
  sandboxCreateError.value = ''
  try {
    sandboxAgentVersionResolution.value = await resolveSandboxAgentVersion(recipe.id, sandboxAgentVersion.value.trim())
    if (sandboxAgentVersionResolution.value.fallback) {
      sandboxAgentVersion.value = sandboxAgentVersionResolution.value.resolved
    }
  } catch (cause) {
    sandboxAgentVersionResolution.value = null
    sandboxCreateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sandboxAgentVersionChecking.value = false
  }
}

async function monitorAgentBootstrap(sandboxName: string, recipe: SandboxAgentRecipe, version: string): Promise<void> {
  sandboxBootstrapStates.value = {
    ...sandboxBootstrapStates.value,
    [sandboxName]: { state: 'installing', message: '等待容器内 Agent 安装…', startedAt: Date.now() },
  }
  // The container installs asynchronously after `docker run -d` returns. Poll
  // the fixed verify command for the full recipe timeout plus startup grace;
  // record only a real success.
  const attempts = sandboxBootstrapPollAttempts(recipe.bootstrap.timeoutMs)
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await new Promise(resolvePromise => setTimeout(resolvePromise, 5_000))
    try {
      const result = await execSandbox(sandboxName, {
        command: [...recipe.verify.command],
        cwd: recipe.verify.cwd,
        timeoutMs: recipe.verify.timeoutMs,
      })
      if (result.exitCode === 0) {
        await recordSandboxAgentInstall({ agentId: recipe.id, version, success: true, sandboxName }).catch(() => undefined)
        sandboxBootstrapStates.value = {
          ...sandboxBootstrapStates.value,
          [sandboxName]: { state: 'verified', message: `${recipe.label}@${version} 已验证`, startedAt: sandboxBootstrapStates.value[sandboxName]?.startedAt ?? Date.now() },
        }
        await loadSandboxRecipes()
        return
      }
      sandboxBootstrapStates.value = {
        ...sandboxBootstrapStates.value,
        [sandboxName]: {
          state: 'installing',
          message: `容器内安装/验证中… (${attempt + 1}/${attempts})`,
          startedAt: sandboxBootstrapStates.value[sandboxName]?.startedAt ?? Date.now(),
        },
      }
    } catch {
      // Keep waiting; the bootstrap may still be installing.
    }
  }
  sandboxBootstrapStates.value = {
    ...sandboxBootstrapStates.value,
    [sandboxName]: {
      state: 'failed',
      message: `Agent ${recipe.label}@${version} 安装验证超时（${Math.round((recipe.bootstrap.timeoutMs + 60_000) / 1000)}s）`,
      startedAt: sandboxBootstrapStates.value[sandboxName]?.startedAt ?? Date.now(),
    },
  }
  sandboxError.value = `Agent ${recipe.label}@${version} 安装验证超时（${Math.round((recipe.bootstrap.timeoutMs + 60_000) / 1000)}s）。`
}

async function submitSandbox(): Promise<void> {
  if (sandboxCreating.value) return
  const draft = sandboxDraft.value
  if (!/^sbx-[a-z0-9][a-z0-9-]{0,59}$/.test(draft.name)) {
    sandboxCreateError.value = 'Sandbox 名称必须匹配 sbx-[a-z0-9-]，例如 sbx-main。'
    return
  }
  sandboxCreating.value = true
  sandboxCreateError.value = ''
  sandboxPullStage.value = ''
  sandboxPullLines.value = []
  sandboxPullElapsedSeconds.value = 0
  if (sandboxPullTimer !== undefined) clearInterval(sandboxPullTimer)
  sandboxPullTimer = setInterval(() => { sandboxPullElapsedSeconds.value += 1 }, 1_000)
  try {
    const baseRecipe = selectedSandboxAgentRecipe.value
    let recipe = baseRecipe
    let resolvedVersion = baseRecipe?.version ?? ''
    if (baseRecipe !== undefined) {
      const resolution = await resolveSandboxAgentVersion(baseRecipe.id, sandboxAgentVersion.value.trim())
      sandboxAgentVersionResolution.value = resolution
      recipe = resolution.recipe
      resolvedVersion = resolution.resolved
      sandboxAgentVersion.value = resolution.resolved
    }
    const selectedWorkspace = draft.workspaceAuthorizationId === ''
      ? undefined
      : sandboxWorkspaceOptions.value.find(item => item.id === draft.workspaceAuthorizationId)
    if (draft.workspaceAuthorizationId !== '' && selectedWorkspace === undefined) {
      throw new Error('所选 Workspace 授权已不存在，请刷新后重新选择。')
    }
    const selectedImageSource = sandboxImageSources.value.find(source => source.id === draft.imageSource)
    const selectedImagePreset = sandboxPreferences.value?.catalog.find(preset => preset.image === draft.image)
    const resolvedImage = resolveSandboxImage(
      recipe?.image ?? draft.image.trim(),
      selectedImageSource,
      recipe === undefined && selectedImagePreset?.localOnly === true,
    )
    if (recipe === undefined && selectedImagePreset?.localOnly === true) {
      const localImages = sandboxPreferences.value?.localImages ?? []
      if (!localImages.includes(resolvedImage)) {
        throw new Error(`本地镜像 ${resolvedImage} 不存在。请先运行 pnpm sandbox:fallback-image，或在 Packages 页面确认镜像。`)
      }
    } else {
      sandboxPullStage.value = `检查/拉取镜像 ${resolvedImage}`
      await pullSandboxImage(resolvedImage, event => {
        if (event.type === 'status') sandboxPullStage.value = event.message
        else if (event.type === 'progress') sandboxPullLines.value = [...sandboxPullLines.value.slice(-40), event.line]
        else if (event.type === 'done') sandboxPullStage.value = event.cached ? '本地镜像已存在' : '镜像拉取完成'
        else if (event.type === 'error') sandboxPullStage.value = `镜像拉取失败：${event.error.message}`
      })
    }
    const createCommand = sandboxCommandForCreate(recipe, draft.command)
    if (draft.command.trim() === SANDBOX_RECIPE_PLACEHOLDER) sandboxDraft.value = { ...sandboxDraft.value, command: 'sleep infinity' }
    sandboxPullStage.value = '创建 sandbox 容器…'
    await createSandbox({
      name: draft.name,
      role: draft.role as 'standalone' | 'main' | 'worker' | 'observer' | 'utility',
      agentId: recipe?.id ?? (draft.agentId.trim() || 'agent'),
      image: resolvedImage,
      networkMode: recipe?.networkMode ?? draft.networkMode as 'none' | 'egress',
      resources: { cpus: draft.cpus, memoryMb: draft.memoryMb, pids: draft.pids },
      allowedCallers: ['main'],
      ...(selectedWorkspace === undefined
        ? {}
        : { hostMounts: [{ source: selectedWorkspace.realPath, target: { kind: 'workspace' as const }, readOnly: selectedWorkspace.mode !== 'read-write' }] }),
      ...(createCommand === undefined ? {} : { command: [...createCommand] }),
      ...(recipe?.runtime === undefined ? {} : {
        agentRuntime: {
          kind: recipe.runtime.kind,
          containerPort: recipe.runtime.containerPort,
          healthPath: recipe.runtime.healthPath,
        },
      }),
    })
    if (recipe !== undefined) void monitorAgentBootstrap(draft.name, recipe, resolvedVersion)
    sandboxCreateOpen.value = false
    await refresh()
  } catch (cause) {
    sandboxCreateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sandboxCreating.value = false
    if (sandboxPullTimer !== undefined) {
      clearInterval(sandboxPullTimer)
      sandboxPullTimer = undefined
    }
  }
}

async function loadStats(name: string): Promise<void> {
  loadingStats.value = name
  try {
    const stats = await loadSandboxStats(name)
    if (stats !== undefined) sandboxStats.value = { ...sandboxStats.value, [name]: stats }
  } catch (cause) {
    sandboxError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loadingStats.value = ''
  }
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
    jobKind.value = ''
  }
}

function jobEventText(event: JobEvent): string {
  if (event.type === 'log') return event.text
  if (event.type === 'system') return event.text
  if (event.type === 'check') return `[${event.status}] ${event.label}: ${event.detail}${event.remediation === undefined ? '' : `\n  → 修复：${event.remediation}`}`
  if (event.type === 'status') return `status: ${event.status}`
  return `done: ${event.status} (exit ${String(event.exitCode)})`
}

function packageStateClass(item: PackageInfo): string {
  if (['missing', 'unsupported', 'not-installed'].includes(item.state)) return 'failed'
  if (item.state.startsWith('ready') || item.state === 'installed') return 'succeeded'
  return 'warn'
}

interface DockerInstallSource {
  readonly id: string
  readonly label: string
  readonly steps: readonly PackageInstallStep[]
}

function dockerInstallSources(install: PackageInstallInfo): readonly DockerInstallSource[] {
  return [
    { id: 'official', label: 'Docker 官方源（download.docker.com）', steps: install.steps ?? [] },
    ...(install.alternatives ?? []).map((alternative, index) => ({
      id: `mirror-${index}`,
      label: alternative.label,
      steps: alternative.steps,
    })),
  ]
}

function selectedDockerInstallSource(install: PackageInstallInfo): DockerInstallSource {
  const sources = dockerInstallSources(install)
  return sources.find(source => source.id === selectedDockerSource.value) ?? sources[0]!
}

function displayInstallSteps(item: PackageInfo): readonly PackageInstallStep[] {
  const install = packageInstall(item)
  if (item.id === 'docker-runtime') return selectedDockerInstallSource(install).steps
  return install.steps ?? []
}

function selectedPlatformDockerSteps(): readonly PackageInstallStep[] {
  const install = platformStatus.value?.docker.install
  return install === undefined ? [] : selectedDockerInstallSource(install).steps
}

function packageInstall(item: PackageInfo): PackageInstallInfo {
  return item.install ?? {
    mode: item.management,
    title: '安装/修复说明',
    commands: [],
    note: `当前本地 companion ${companion.value?.version ?? 'unknown'} 低于 PWA 期望的 ${COMPANION_MIN_VERSION}，因此 /api/packages 没有返回 install 字段。旧进程仍在运行；升级文件并不会自动替换它。`,
  }
}

async function copyInstallAlternative(key: string, alternative: PackageInstallAlternative): Promise<void> {
  try {
    await navigator.clipboard.writeText(alternative.steps.map(step => step.command).join('\n'))
    copiedInstallAlternative.value = key
    setTimeout(() => {
      if (copiedInstallAlternative.value === key) copiedInstallAlternative.value = ''
    }, 1500)
  } catch {
    copiedInstallAlternative.value = ''
  }
}

async function copyDockerGuideCommands(): Promise<void> {
  const steps = selectedPlatformDockerSteps()
  const commands = steps.length > 0 ? steps.map(step => step.command) : (platformStatus.value?.docker.install?.commands ?? [])
  if (commands.length === 0) return
  try {
    await navigator.clipboard.writeText(commands.join('\n'))
    copiedDockerGuide.value = true
    setTimeout(() => { copiedDockerGuide.value = false }, 1500)
  } catch {
    copiedDockerGuide.value = false
  }
}

async function copyPackageCommands(item: PackageInfo): Promise<void> {
  try {
    const steps = displayInstallSteps(item)
    await navigator.clipboard.writeText((steps.length > 0 ? steps.map(step => step.command) : packageInstall(item).commands).join('\n'))
    copiedPackageId.value = item.id
    setTimeout(() => {
      if (copiedPackageId.value === item.id) copiedPackageId.value = ''
    }, 1500)
  } catch {
    copiedPackageId.value = ''
  }
}

function relativeTime(at?: number): string {
  if (at === undefined) return '-'
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (seconds < 60) return `${String(seconds)}s ago`
  if (seconds < 3600) return `${String(Math.round(seconds / 60))}m ago`
  return `${String(Math.round(seconds / 3600))}h ago`
}

const SANDBOX_AGENT_DOCKERFILE = `# 示例：预构建一个带 Node agent 的 sandbox 镜像
# 必须锁定 agent 版本；不要把飞书/模型 secret 写进镜像。
FROM node:24-bookworm

# 基础工具：按 agent 实际需求增减
RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# 示例占位：替换成你要用的 agent 包与固定版本
RUN npm install -g your-agent-package@1.2.3

# 容器内使用非 root 用户；workspace 由 broker 挂载到 /workspace
RUN useradd --create-home --uid 1000 agent
USER agent
WORKDIR /workspace

# 保持容器运行；由 SHE 或 docker exec 启动具体 agent
CMD ["sleep", "infinity"]
`

async function copySandboxAgentDockerfile(): Promise<void> {
  try {
    await navigator.clipboard.writeText(SANDBOX_AGENT_DOCKERFILE)
    sandboxRecipeCopied.value = true
    setTimeout(() => { sandboxRecipeCopied.value = false }, 1500)
  } catch {
    sandboxRecipeCopied.value = false
  }
}

function openWorkerVerification(): void {
  chatInput.value = '请只输出当前工作目录和 worker-ok；不要修改任何文件。'
  active.value = 'chat'
}

function useDetectedOpenCode(): void {
  const detected = workerConfigResponse.value?.detectedOpenCode
  if (workerConfig.value === null || detected === undefined || detected.detected !== true) return
  workerConfig.value = {
    ...workerConfig.value,
    opencodeUrl: detected.url,
    opencodeUsername: detected.username,
    opencodePasswordFile: detected.credentialFile,
  }
  workerConfigError.value = ''
  workerConfigMessage.value = '已填入检测到的 OpenCode 服务；点击“保存并重启 core”应用。'
}

function useDetectedModel(): void {
  if (workerConfig.value === null || detectedModelKey.value === '') return
  const detected = workerConfigResponse.value?.detectedOpenCode
  const model = detected?.models.find(item => `${item.providerID}/${item.modelID}` === detectedModelKey.value)
  if (model === undefined) return
  workerConfig.value = {
    ...workerConfig.value,
    model: { providerId: model.providerID, modelId: model.modelID },
  }
  workerConfigError.value = ''
  workerConfigMessage.value = `已选择 ${model.name ?? model.modelID}（${model.providerID}/${model.modelID}）；保存并重启 core 后用于任务。`
}

function openAgentRuntimeDetails(): void {
  active.value = 'agents'
}

async function redetectOpenCode(): Promise<void> {
  workerConfigError.value = ''
  workerConfigMessage.value = '正在重新检测 OpenCode 服务…'
  try {
    const response = await loadWorkerConfig()
    workerConfigResponse.value = response
    const detected = response.detectedOpenCode
    if (detected?.detected) {
      workerConfigMessage.value = `已重新检测：${detected.url} · health ${detected.health.ok ? (detected.health.version ?? 'ok') : (detected.health.detail ?? 'unavailable')} · ${detected.models.length} 个模型`
    } else {
      workerConfigMessage.value = `未检测到 OpenCode 服务：${detected?.health.detail ?? 'service.json not found'}`
    }
  } catch (cause) {
    workerConfigError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return '-'
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`
}

function renderIntentText(intents: readonly RenderIntent[] | undefined): string {
  if (intents === undefined || intents.length === 0) return ''
  return intents.map(intent => {
    if (intent.kind === 'text') return intent.text
    if (intent.kind === 'progress') return intent.label ?? intent.stage
    if (intent.kind === 'status') return intent.label
    if (intent.kind === 'card') return intent.title ?? 'SHE card'
    if (intent.kind === 'approval') return intent.title
    if (intent.kind === 'form') return intent.title
    if (intent.kind === 'file') return `file: ${intent.artifact.fileName}`
    return ''
  }).filter(Boolean).join('\n')
}

function appendChat(role: ChatMessage['role'], text: string): string {
  const id = crypto.randomUUID()
  chatMessages.value.push({ id, role, text, at: Date.now() })
  return id
}

function appendChatDelta(text: string): void {
  if (text === '') return
  let id = chatStreamMessageId.value
  if (id === null) {
    id = appendChat('assistant', text)
    chatStreamMessageId.value = id
    return
  }
  const message = chatMessages.value.find(item => item.id === id)
  if (message === undefined) {
    chatStreamMessageId.value = appendChat('assistant', text)
    return
  }
  message.text += text
}

async function refreshChatArtifacts(taskId: string): Promise<void> {
  try {
    chatArtifacts.value = await loadTaskArtifacts(taskId)
  } catch {
    // Artifact listing is auxiliary; the task result remains usable without it.
  }
}

async function finalizeChatTask(taskId: string): Promise<void> {
  if (chatFinalizedTaskId.value === taskId || chatFinalizingTaskId.value === taskId) return
  chatFinalizingTaskId.value = taskId
  chatStreamMessageId.value = null
  let artifacts: readonly ArtifactListItem[] = []
  try {
    artifacts = await loadTaskArtifacts(taskId)
    chatArtifacts.value = artifacts
  } catch {
    // The report fallback is best effort; completion still needs to be visible.
  }
  try {
    if (!chatTextDeltaTaskIds.has(taskId)) {
      const report = artifacts.find(item => item.fileName.toLowerCase().endsWith('.md'))
      if (report !== undefined) {
        const text = extractAgentReportText(await loadArtifactText(report.id))
        if (text !== '') {
          appendChat('assistant', text)
          appendChat('system', '实时 agent 文本事件未到达；本回复已从任务报告 artifact 回填。')
        } else {
          appendChat('system', '任务已完成，但任务报告为空。请检查 OpenCode 输出与 Agents 页的 lastError。')
        }
      } else {
        appendChat('system', '任务已完成，但没有收到 agent 文本，也没有可读取的任务报告。请检查 event stream、worker 和 OpenCode 状态。')
      }
    }
    appendChat('system', '任务完成')
    chatFinalizedTaskId.value = taskId
  } catch (cause) {
    appendChat('system', `任务已完成，但读取最终回复失败：${cause instanceof Error ? cause.message : String(cause)}`)
    chatFinalizedTaskId.value = taskId
  } finally {
    chatFinalizingTaskId.value = null
    if (chatTaskId.value === taskId) chatTaskId.value = null
  }
}

function handleGatewayEvent(event: GatewayServerEvent): void {
  if (event.type === 'render') {
    const key = `render:${event.render.renderId}:${String(event.render.sequence)}`
    if (seenGatewayEvents.has(key)) return
    seenGatewayEvents.add(key)
    const text = renderIntentText([event.render])
    if (text !== '') appendChatDelta(text)
    return
  }
  if (event.type !== 'task') return
  const taskEvent = event.event
  if (seenGatewayEvents.has(`event:${taskEvent.eventId}`)) return
  seenGatewayEvents.add(`event:${taskEvent.eventId}`)
  if (chatTaskId.value !== null && taskEvent.taskId !== chatTaskId.value) return
  if (taskEvent.type === 'agent.delta') {
    // The task may already have been finalized from the persisted report after
    // a dropped event stream. Do not append late duplicate text in that case.
    if (chatFinalizedTaskId.value === taskEvent.taskId) return
    if (taskEvent.channel === 'text') chatTextDeltaTaskIds.add(taskEvent.taskId)
    appendChatDelta(taskEvent.text)
    return
  }
  if (taskEvent.type === 'tool.call') {
    appendChat('system', `tool ${taskEvent.toolName}: ${taskEvent.status}`)
    return
  }
  if (taskEvent.type === 'artifact.created') {
    const artifact = { ...taskEvent.artifact, downloadPath: artifactDownloadUrl(taskEvent.artifact.id) }
    chatArtifacts.value = [...chatArtifacts.value.filter(item => item.id !== artifact.id), artifact]
    return
  }
  if (taskEvent.type === 'task.completed') {
    void finalizeChatTask(taskEvent.taskId)
    return
  }
  if (taskEvent.type === 'task.failed') {
    const failedTaskId = taskEvent.taskId
    chatStreamMessageId.value = null
    chatFinalizedTaskId.value = failedTaskId
    chatLastFailure.value = { taskId: failedTaskId, message: taskEvent.error.message }
    appendChat('system', `任务失败（${failedTaskId}）：${taskEvent.error.message}`)
    void refreshChatArtifacts(failedTaskId)
    chatTaskId.value = null
  }
}

async function openTaskDetail(taskId: string): Promise<void> {
  taskDetailError.value = ''
  taskActionBusy.value = taskId
  try {
    selectedTaskDetail.value = await loadTaskDetail(taskId)
    setRouteHash('tasks', taskId, true)
  } catch (cause) {
    selectedTaskDetail.value = null
    taskDetailError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    taskActionBusy.value = ''
  }
}

async function cancelTaskAction(taskId: string): Promise<void> {
  if (!window.confirm(`取消任务 ${taskId}？`)) return
  taskActionBusy.value = taskId
  taskDetailError.value = ''
  try {
    selectedTaskDetail.value = await cancelTaskRequest(taskId, { reason: 'PWA cancel' })
    await refresh()
  } catch (cause) {
    taskDetailError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    taskActionBusy.value = ''
  }
}

async function retryTaskAction(task: TaskDetailView['task']): Promise<void> {
  const promptText = window.prompt('重试为新任务。确认或修改 prompt：', task.excerpt)
  if (promptText === null || promptText.trim() === '') return
  taskActionBusy.value = task.taskId
  taskDetailError.value = ''
  try {
    const result = await retryTaskRequest(task.taskId, { request: promptText.trim(), sessionMode: 'new' })
    await refresh()
    await openTaskDetail(result.task.taskId)
  } catch (cause) {
    taskDetailError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    taskActionBusy.value = ''
  }
}

function taskCanCancel(status: string): boolean {
  return ['queued', 'dispatching', 'submitted', 'running'].includes(status)
}

function taskCanRetry(status: string): boolean {
  return ['succeeded', 'failed', 'interrupted', 'needs_attention', 'cancelled'].includes(status)
}

function jsonPreview(value: unknown): string {
  try {
    const text = JSON.stringify(value)
    return text.length > 500 ? `${text.slice(0, 500)}…` : text
  } catch {
    return String(value)
  }
}

async function refreshAgentRegistryOnly(): Promise<void> {
  try {
    agentRegistry.value = await loadAgentRegistry()
    agentRegistryError.value = ''
  } catch (cause) {
    agentRegistryError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function toggleAgentEnabled(agent: AgentInstanceView): Promise<void> {
  if (agentRegistryBusy.value !== '') return
  agentRegistryBusy.value = agent.id
  try {
    await updateAgentRegistration(agent.id, { enabled: !agent.enabled })
    await refreshAgentRegistryOnly()
  } catch (cause) {
    agentRegistryError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    agentRegistryBusy.value = ''
  }
}

async function openAgentDiagnostics(agent: AgentInstanceView): Promise<void> {
  if (agentRegistryBusy.value !== '') return
  agentRegistryBusy.value = agent.id
  agentDiagnosticsError.value = ''
  try {
    selectedAgentDiagnostics.value = await loadAgentDiagnostics(agent.id)
  } catch (cause) {
    selectedAgentDiagnostics.value = null
    agentDiagnosticsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    agentRegistryBusy.value = ''
  }
}

async function testAgentHealth(agent: AgentInstanceView): Promise<void> {
  if (agentRegistryBusy.value !== '') return
  agentRegistryBusy.value = agent.id
  try {
    const updated = await refreshAgentHealth(agent.id)
    agentRegistry.value = agentRegistry.value.map(item => item.id === updated.id ? updated : item)
    agentRegistryError.value = ''
  } catch (cause) {
    agentRegistryError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    agentRegistryBusy.value = ''
  }
}

async function renameAgentInstance(agent: AgentInstanceView): Promise<void> {
  if (agentRegistryBusy.value !== '') return
  const displayName = window.prompt('Agent 显示名（留空恢复默认）', agent.displayName)
  if (displayName === null) return
  agentRegistryBusy.value = agent.id
  try {
    await updateAgentRegistration(agent.id, { displayName: displayName.trim() === '' ? null : displayName.trim() })
    await refreshAgentRegistryOnly()
  } catch (cause) {
    agentRegistryError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    agentRegistryBusy.value = ''
  }
}

async function loadChatAgentSessions(): Promise<void> {
  if (selectedChatAgentId.value === '') {
    chatSessions.value = []
    return
  }
  chatSessionsLoading.value = true
  try {
    chatSessions.value = await loadAgentSessions(selectedChatAgentId.value, undefined, 'pwa:local')
    if (selectedChatSessionId.value !== '' && !chatSessions.value.some(session => session.id === selectedChatSessionId.value)) {
      selectedChatSessionId.value = ''
      chatSessionMode.value = 'new'
    }
  } catch (cause) {
    chatSessions.value = []
    chatError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    chatSessionsLoading.value = false
  }
}

function changeChatAgent(): void {
  selectedChatSessionId.value = ''
  chatSessionMode.value = 'new'
  void loadChatAgentSessions()
}

function changeChatSession(): void {
  const session = selectedChatSession.value
  if (session === undefined) {
    chatSessionMode.value = 'new'
    return
  }
  chatSessionMode.value = session.state === 'closed' || session.state === 'failed' ? 'resume' : 'reuse'
}

function useSandboxAgentInChat(sandbox: SandboxView): void {
  const runtime = sandbox.agentRuntime
  if (runtime === undefined) return
  const agentId = `sandbox:${sandbox.name}:${runtime.kind}`
  if (!agentRegistry.value.some(agent => agent.id === agentId)) return
  selectedChatAgentId.value = agentId
  selectedChatSessionId.value = ''
  chatSessionMode.value = 'new'
  active.value = 'chat'
  void loadChatAgentSessions()
}

async function submitChat(): Promise<void> {
  const text = chatInput.value.trim()
  if (text === '' || chatSending.value) return
  chatSending.value = true
  chatError.value = ''
  chatLastFailure.value = null
  chatInput.value = ''
  appendChat('user', text)
  chatStreamMessageId.value = null
  chatTaskId.value = null
  chatFinalizedTaskId.value = null
  chatFinalizingTaskId.value = null
  chatArtifacts.value = []
  try {
    if (selectedChatAgentId.value === '') throw new Error('请先选择一个可用 Agent。')
    const result = await submitTaskToTarget({
      request: text,
      conversationKey: 'pwa:local',
      workspaceKey: 'pwa',
      agentId: selectedChatAgentId.value,
      sessionMode: chatSessionMode.value,
      ...(selectedChatSessionId.value === '' ? {} : { agentSessionId: selectedChatSessionId.value }),
    })
    if (chatFinalizedTaskId.value === null) chatTaskId.value = result.task.taskId
    if (result.agentSessionId !== undefined) {
      selectedChatSessionId.value = result.agentSessionId
      chatSessionMode.value = 'reuse'
      void loadChatAgentSessions()
    }
    const target = selectedChatAgent.value?.displayName ?? selectedChatAgentId.value
    appendChat('assistant', `Task queued: ${result.task.taskId} · target: ${target}`)
  } catch (cause) {
    chatError.value = cause instanceof Error ? cause.message : String(cause)
    appendChat('system', `发送失败：${chatError.value}`)
  } finally {
    chatSending.value = false
  }
}

async function chatEventLoop(signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      for await (const event of subscribeGatewayEvents(signal)) handleGatewayEvent(event)
    } catch (cause) {
      if (signal.aborted) return
      chatError.value = cause instanceof Error ? cause.message : String(cause)
      await new Promise(resolvePromise => setTimeout(resolvePromise, 2_000))
    }
  }
}

onMounted(() => {
  void refresh().then(() => applyHashRoute())
  void loadSandboxRecipes()
  timer = setInterval(() => void refreshLive(), 5000)
  document.addEventListener('visibilitychange', handleVisibilityChange)
  window.addEventListener('popstate', handleHistoryNavigation)
  window.addEventListener('hashchange', handleHistoryNavigation)
  chatAbortController = new AbortController()
  void chatEventLoop(chatAbortController.signal)
})
onBeforeUnmount(() => {
  if (timer !== undefined) clearInterval(timer)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  window.removeEventListener('popstate', handleHistoryNavigation)
  window.removeEventListener('hashchange', handleHistoryNavigation)
  chatAbortController?.abort()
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

      <section v-if="active === 'dashboard'" class="dashboard-page">
        <div v-if="!health" class="card offline-card">
          <p class="eyebrow">CONTROL PLANE OFFLINE</p>
          <h2>{{ companionOnline ? 'Companion 在线，但控制面还没启动' : '先启动 SHE companion' }}</h2>
          <p class="muted">
            {{ companionOnline
              ? '可以进入 Install & Doctor 检查环境并启动/修复服务。'
              : 'GitHub Pages 只是静态 PWA。安装、sandbox、agent 和本地控制面都在你的电脑上运行。' }}
          </p>
          <div class="hero-actions">
            <button v-if="companionOnline && coreStatus?.installed.current === null" class="primary" :disabled="jobRunning" @click="installCore">
              {{ jobRunning ? '安装中…' : '安装 Core' }}
            </button>
            <button class="primary" @click="active = 'setup'">打开 Install & Doctor</button>
            <button v-if="remoteMode && !companionOnline" class="secondary" :disabled="loading" @click="connectCompanion">重试连接本地 companion</button>
            <a class="secondary" :href="REPO_URL" target="_blank" rel="noreferrer">打开 GitHub 仓库</a>
          </div>
          <p v-if="remoteMode && !companionOnline && companionError" class="error-text">连接错误：{{ companionError }}</p>
          <p v-if="error" class="error-text">错误：{{ error }}</p>
        </div>

        <div v-else class="grid">
          <article class="card metric">
            <span>Tasks</span>
            <strong>{{ tasks.length }}</strong>
            <small>{{ runningTasks }} active · {{ failedTasks }} attention</small>
          </article>
          <article class="card metric">
            <span>Protocol</span>
            <strong>{{ health.protocolVersion }}</strong>
            <small>capabilities: {{ health.capabilities.values.length }}</small>
          </article>
          <article class="card metric">
            <span>Snapshot</span>
            <strong>{{ snapshot?.cursor ?? 'empty' }}</strong>
            <small>generated {{ relativeTime(snapshot?.generatedAt) }}</small>
          </article>
          <article class="card metric">
            <span>Sandboxes</span>
            <strong>{{ sandboxes.length }}</strong>
            <small>{{ sandboxes.filter(item => item.status === 'running').length }} running</small>
          </article>
          <article class="card wide">
            <h2>Recent tasks</h2>
            <p v-if="tasks.length === 0" class="muted">No tasks yet. Submit via `/she submit` or CLI.</p>
            <ul v-else class="task-list">
              <li v-for="task in tasks.slice(0, 8)" :key="task.taskId">
                <span :class="['pill', task.status]">{{ task.status }}</span>
                <div>
                  <strong>{{ task.excerpt }}</strong>
                  <small>#{{ task.seq }} · {{ task.taskId }} · {{ relativeTime(task.updatedAt) }}</small>
                </div>
              </li>
            </ul>
          </article>
        </div>
      </section>


      <section v-else-if="active === 'topics'" class="card">
        <div class="section-head">
          <div>
            <h2>Topics / 项目</h2>
            <p class="muted">Topic 是项目容器。这里可创建/编辑 Topic、绑定 conversation、创建/恢复/关闭 AgentSession，并查看 tasks。</p>
          </div>
          <div class="job-actions">
            <button class="primary" @click="topicCreateOpen = !topicCreateOpen">{{ topicCreateOpen ? '收起新建表单' : '新建 Topic' }}</button>
            <button class="secondary" :disabled="loading" @click="refresh">刷新 Topics</button>
          </div>
        </div>
        <p v-if="topicsError" class="error-text">{{ topicsError }}</p>
        <p v-if="topicMutationMessage" class="success-text">{{ topicMutationMessage }}</p>

        <div v-if="topicCreateOpen" class="topic-editor">
          <h3>新建 Topic</h3>
          <div class="settings-grid">
            <label>标题<input v-model="topicCreateDraft.title" placeholder="例如：论文项目" /></label>
            <label>Workspace key<input v-model="topicCreateDraft.workspaceKey" placeholder="default" /></label>
            <label>默认 Agent<input v-model="topicCreateDraft.defaultAgentId" placeholder="opencode" /></label>
            <label>并发策略
              <select v-model="topicCreateDraft.concurrencyPolicy">
                <option value="serial">serial（Topic 串行）</option>
                <option value="per-agent">per-agent</option>
                <option value="per-session">per-session（推荐）</option>
                <option value="parallel">parallel（高风险）</option>
              </select>
            </label>
            <label>标签（逗号分隔）<input v-model="topicCreateDraft.tags" placeholder="research, writing" /></label>
            <label>描述<input v-model="topicCreateDraft.description" placeholder="项目目标、范围或备注" /></label>
          </div>
          <p class="muted small-note">per-session 允许不同 AgentSession 并行，同一 session 仍然串行；parallel 仅适合明确知道写入冲突风险的项目。</p>
          <p v-if="topicCreateError" class="error-text">{{ topicCreateError }}</p>
          <div class="job-actions">
            <button class="primary" :disabled="topicCreateBusy" @click="createTopicAction">{{ topicCreateBusy ? '创建中…' : '创建 Topic' }}</button>
            <button class="secondary" :disabled="topicCreateBusy" @click="topicCreateOpen = false">取消</button>
          </div>
        </div>

        <p v-if="topics.length === 0 && !topicCreateOpen" class="muted">还没有 Topic。点击右上角“新建 Topic”开始。</p>
        <table v-else-if="topics.length > 0">
          <thead><tr><th>Topic</th><th>Workspace</th><th>Agents / Sessions</th><th>Tasks</th><th>Updated</th></tr></thead>
          <tbody>
            <tr v-for="topic in topics" :key="topic.id">
              <td>
                <button class="link-button" @click="openTopic(topic.id)"><strong>{{ topic.title }}</strong></button>
                <br /><small>{{ topic.id }} · {{ topic.status }} · {{ topic.concurrencyPolicy }}</small>
              </td>
              <td><code>{{ topic.workspaceKey }}</code></td>
              <td>{{ topic.counts.agents }} agents / {{ topic.counts.sessions }} sessions</td>
              <td>{{ topic.counts.tasks }} total · {{ topic.counts.runningTasks }} running</td>
              <td>{{ relativeTime(topic.updatedAt) }}</td>
            </tr>
          </tbody>
        </table>

        <p v-if="selectedTopicError" class="error-text">{{ selectedTopicError }}</p>
        <div v-if="selectedTopic" class="topic-detail">
          <div class="section-head">
            <div>
              <h3>{{ selectedTopic.title }}</h3>
              <p class="muted"><code>{{ selectedTopic.id }}</code> · <span :class="['pill', selectedTopic.status]">{{ selectedTopic.status }}</span> · {{ selectedTopic.concurrencyPolicy }}</p>
            </div>
            <div class="job-actions">
              <button v-if="selectedTopic.status !== 'active'" class="secondary" @click="setTopicStatus('active')">恢复为 active</button>
              <button v-if="selectedTopic.status === 'active'" class="secondary" @click="setTopicStatus('paused')">暂停</button>
              <button class="secondary" :disabled="selectedTopic.status === 'archived'" @click="setTopicStatus('archived')">归档</button>
              <button class="secondary" @click="closeTopicDetail">关闭详情</button>
            </div>
          </div>

          <article class="card wide topic-editor">
            <h3>Topic 设置</h3>
            <div class="settings-grid">
              <label>标题<input v-model="topicEditDraft.title" /></label>
              <label>Workspace key<input v-model="topicEditDraft.workspaceKey" /></label>
              <label>默认 Agent<input v-model="topicEditDraft.defaultAgentId" placeholder="留空表示未指定" /></label>
              <label>并发策略
                <select v-model="topicEditDraft.concurrencyPolicy">
                  <option value="serial">serial</option>
                  <option value="per-agent">per-agent</option>
                  <option value="per-session">per-session</option>
                  <option value="parallel">parallel</option>
                </select>
              </label>
              <label>标签（逗号分隔）<input v-model="topicEditDraft.tags" /></label>
              <label>描述<input v-model="topicEditDraft.description" /></label>
            </div>
            <p v-if="topicEditError" class="error-text">{{ topicEditError }}</p>
            <div class="job-actions">
              <button class="primary" :disabled="topicEditBusy" @click="saveTopicDetails">{{ topicEditBusy ? '保存中…' : '保存设置' }}</button>
            </div>
          </article>

          <div class="grid">
            <article class="card">
              <h3>Conversation bindings</h3>
              <p v-if="selectedTopic.bindings.length === 0" class="muted">尚未绑定外部会话。</p>
              <ul v-else class="task-list">
                <li v-for="binding in selectedTopic.bindings" :key="binding.id">
                  <span :class="['pill', binding.active ? 'succeeded' : 'stopped']">{{ binding.active ? binding.channel : 'inactive' }}</span>
                  <div style="flex: 1">
                    <strong>{{ binding.conversationKey }}</strong><br />
                    <small>{{ binding.displayName ?? binding.externalChatId ?? '-' }} · {{ relativeTime(binding.lastSeenAt) }}</small>
                  </div>
                  <button v-if="binding.active" class="secondary" :disabled="bindingBusy" @click="removeConversationBinding(binding)">解绑</button>
                </li>
              </ul>
              <div class="topic-inline-form">
                <input v-model="bindingDraft.conversationKey" placeholder="conversationKey，例如 feishu:chat-1" />
                <input v-model="bindingDraft.channel" placeholder="channel，例如 feishu / pwa / cli" />
                <input v-model="bindingDraft.displayName" placeholder="显示名（可选）" />
                <input v-model="bindingDraft.externalChatId" placeholder="externalChatId（可选）" />
                <button class="secondary" :disabled="bindingBusy" @click="addConversationBinding">{{ bindingBusy ? '绑定中…' : '绑定 conversation' }}</button>
              </div>
              <p v-if="bindingError" class="error-text">{{ bindingError }}</p>
            </article>

            <article class="card">
              <h3>Agent sessions</h3>
              <p v-if="selectedTopic.sessions.length === 0" class="muted">尚未创建 agent session。</p>
              <ul v-else class="task-list">
                <li v-for="session in selectedTopic.sessions" :key="session.id">
                  <span :class="['pill', session.state]">{{ session.state }}</span>
                  <div style="flex: 1">
                    <strong>{{ session.agentId }} · {{ session.id }}</strong><br />
                    <small>{{ session.externalSessionId ?? 'no external session' }} · {{ session.sandboxName ?? 'host' }} · {{ relativeTime(session.updatedAt) }}</small>
                  </div>
                  <button v-if="session.state === 'closed' || session.state === 'failed'" class="secondary" :disabled="sessionBusy" @click="changeAgentSessionState(session, 'resume')">恢复</button>
                  <button v-if="session.state !== 'closed' && session.state !== 'busy' && session.state !== 'starting'" class="secondary" :disabled="sessionBusy" @click="changeAgentSessionState(session, 'close')">关闭</button>
                </li>
              </ul>
              <div class="topic-inline-form">
                <input v-model="sessionDraft.agentId" placeholder="agentId，例如 opencode" />
                <input v-model="sessionDraft.adapterId" placeholder="adapterId（默认同 agentId）" />
                <input v-model="sessionDraft.sandboxName" placeholder="sandboxName（可选）" />
                <input v-model="sessionDraft.externalSessionId" placeholder="externalSessionId（可选）" />
                <button class="secondary" :disabled="sessionBusy" @click="addAgentSession">{{ sessionBusy ? '创建中…' : '创建 AgentSession' }}</button>
              </div>
              <p v-if="sessionError" class="error-text">{{ sessionError }}</p>
            </article>

            <article class="card wide">
              <h3>Tasks</h3>
              <p v-if="selectedTopic.tasks.length === 0" class="muted">Topic 下还没有 task。</p>
              <ul v-else class="task-list">
                <li v-for="task in selectedTopic.tasks" :key="task.taskId">
                  <span :class="['pill', task.status]">{{ task.status }}</span>
                  <div>
                    <strong>#{{ task.seq }} {{ task.excerpt }}</strong><br />
                    <small>{{ task.taskId }} · {{ task.agentId ?? 'agent?' }} · {{ task.sandboxName ?? 'no sandbox' }}</small>
                  </div>
                </li>
              </ul>
            </article>
          </div>
        </div>
      </section>

      <section v-else-if="active === 'tasks'" class="card">
        <div v-if="!health" class="offline-card compact">
          <h2>Tasks 需要控制面</h2>
          <p class="muted">先连接 companion 并启动 control plane。</p>
          <button class="primary" @click="active = 'setup'">打开 Install &amp; Doctor</button>
        </div>
        <template v-else>
          <div class="section-head">
            <div>
              <h2>Tasks</h2>
              <p class="muted">查看 target、AgentSession、lane、artifact 与持久化事件时间线，并可取消失败/运行中任务或重试为新任务。</p>
            </div>
            <button class="secondary" :disabled="loading" @click="refresh">刷新</button>
          </div>
          <table>
            <thead><tr><th>Status</th><th>Task</th><th>Target / Lane</th><th>Updated</th><th>Actions</th></tr></thead>
            <tbody>
              <tr v-for="task in tasks" :key="task.taskId">
                <td><span :class="['pill', task.status]">{{ task.status }}</span></td>
                <td>
                  <button class="link-button" @click="openTaskDetail(task.taskId)"><strong>{{ task.excerpt }}</strong></button><br /><small>{{ task.taskId }}</small>
                  <p v-if="task.error" class="error-text small-note">错误：{{ task.error.message }} <span class="muted">({{ String((task.error.details as any)?.domainCode ?? task.error.code) }})</span></p>
                </td>
                <td><small>{{ task.agentId ?? '-' }}<br />{{ task.sandboxName ?? 'no sandbox' }} · {{ task.laneKey ?? 'serial' }}</small></td>
                <td>{{ relativeTime(task.updatedAt) }}</td>
                <td>
                  <div class="job-actions">
                    <button class="secondary" @click="openTaskDetail(task.taskId)">详情</button>
                    <button v-if="taskCanCancel(task.status)" class="secondary" :disabled="taskActionBusy === task.taskId" @click="cancelTaskAction(task.taskId)">取消</button>
                    <button v-if="taskCanRetry(task.status)" class="secondary" :disabled="taskActionBusy === task.taskId" @click="retryTaskAction(task)">重试</button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="taskDetailError" class="error-text">{{ taskDetailError }}</p>
          <div v-if="selectedTaskDetail" class="topic-detail">
            <div class="section-head">
              <div>
                <h3>{{ selectedTaskDetail.task.excerpt }}</h3>
                <p class="muted"><code>{{ selectedTaskDetail.task.taskId }}</code> · {{ selectedTaskDetail.task.status }} · {{ selectedTaskDetail.task.agentId ?? 'agent?' }}</p>
              </div>
              <button class="secondary" @click="closeTaskDetail">关闭详情</button>
            </div>
            <div class="grid">
              <article class="card wide">
                <h3>执行目标</h3>
                <div class="health-grid">
                  <div><span>topic</span><b>{{ selectedTaskDetail.topic?.title ?? '-' }} · {{ selectedTaskDetail.topic?.id ?? '-' }}</b></div>
                  <div><span>agent</span><b>{{ selectedTaskDetail.task.agentId ?? '-' }}</b></div>
                  <div><span>sandbox</span><b>{{ selectedTaskDetail.task.sandboxName ?? '-' }}</b></div>
                  <div><span>session</span><b>{{ selectedTaskDetail.task.agentSessionId ?? '-' }}</b></div>
                  <div><span>external session</span><b>{{ selectedTaskDetail.session?.externalSessionId ?? '-' }}</b></div>
                  <div><span>session state</span><b>{{ selectedTaskDetail.session?.state ?? '-' }}</b></div>
                  <div><span>lane</span><b><code>{{ selectedTaskDetail.task.laneKey ?? 'serial' }}</code></b></div>
                  <div><span>mode</span><b>{{ selectedTaskDetail.task.sessionMode ?? '-' }}</b></div>
                  <div><span>started / finished</span><b>{{ relativeTime(selectedTaskDetail.task.startedAt) }} / {{ relativeTime(selectedTaskDetail.task.finishedAt) }}</b></div>
                </div>
                <div class="job-actions">
                  <button v-if="taskCanCancel(selectedTaskDetail.task.status)" class="secondary" @click="cancelTaskAction(selectedTaskDetail.task.taskId)">取消任务</button>
                  <button v-if="taskCanRetry(selectedTaskDetail.task.status)" class="secondary" @click="retryTaskAction(selectedTaskDetail.task)">重试为新任务</button>
                </div>
              </article>
              <article class="card">
                <h3>Artifacts</h3>
                <p v-if="selectedTaskDetail.artifacts.length === 0" class="muted">没有 artifact。</p>
                <ul v-else class="task-list">
                  <li v-for="artifact in selectedTaskDetail.artifacts" :key="artifact.id">
                    <a :href="artifactDownloadUrl(artifact.id)" target="_blank" rel="noreferrer">{{ artifact.fileName }}</a>
                    <small>{{ formatBytes(artifact.bytes) }}</small>
                  </li>
                </ul>
              </article>
              <article class="card wide">
                <h3>事件时间线</h3>
                <p v-if="selectedTaskDetail.events.length === 0" class="muted">没有持久化事件。</p>
                <ul v-else class="task-list">
                  <li v-for="event in selectedTaskDetail.events" :key="event.eventId">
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

      <section v-else-if="active === 'agents'" class="agents-page">
        <div v-if="agentRuntimeError" class="alert">
          <strong>Agent 运行时状态不可用</strong>
          <p>{{ agentRuntimeError }}</p>
          <button class="primary" @click="active = 'setup'">打开 Install &amp; Doctor</button>
        </div>
        <div v-if="agentRuntime" class="grid">
          <article class="card wide">
            <div class="section-head">
              <div>
                <p class="eyebrow">ROUTABLE AGENT INSTANCES</p>
                <h2>可路由 Agent 实例</h2>
                <p class="muted">Agent kind 相同不代表同一个实例；本机 OpenCode 与每个 sandbox 中的 OpenCode 使用不同稳定 ID。</p>
              </div>
              <span class="pill">{{ enabledAgentRegistry.length }} enabled</span>
            </div>
            <p v-if="agentRegistryError" class="error-text">{{ agentRegistryError }}</p>
            <div class="support-table-wrap">
              <table class="support-table">
                <thead><tr><th>ID</th><th>Runtime</th><th>Endpoint / Sandbox</th><th>Health</th><th>Version</th><th>Workspace</th><th>Actions</th></tr></thead>
                <tbody>
                  <tr v-for="agent in agentRegistry" :key="agent.id">
                    <td><code>{{ agent.id }}</code><br /><small>{{ agent.displayName }}</small><br /><small v-if="agent.detail" class="error-text">{{ agent.detail }}</small></td>
                    <td>{{ agent.runtime }}</td>
                    <td><code>{{ agent.endpoint ?? '-' }}</code><br /><small>{{ agent.sandboxName ?? 'host' }}</small></td>
                    <td><span :class="['pill', agent.enabled ? 'succeeded' : 'failed']">{{ agent.enabled ? agent.health : 'disabled' }}</span></td>
                    <td>{{ agent.version ?? '-' }}</td>
                    <td><code>{{ agent.workspaceKey ?? '-' }}</code></td>
                    <td>
                      <div class="job-actions">
                        <button class="secondary" :disabled="agentRegistryBusy !== ''" @click="openAgentDiagnostics(agent)">诊断</button>
                        <button class="secondary" :disabled="agentRegistryBusy !== ''" @click="testAgentHealth(agent)">测健康</button>
                        <button class="secondary" :disabled="agentRegistryBusy !== ''" @click="toggleAgentEnabled(agent)">{{ agent.enabled ? '禁用' : '启用' }}</button>
                        <button class="secondary" :disabled="agentRegistryBusy !== ''" @click="renameAgentInstance(agent)">重命名</button>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p v-if="agentDiagnosticsError" class="error-text">{{ agentDiagnosticsError }}</p>
            <div v-if="selectedAgentDiagnostics" class="agent-diagnostics">
              <div class="section-head">
                <div>
                  <h3>Agent 诊断 · {{ selectedAgentDiagnostics.agent.displayName }}</h3>
                  <p class="muted">
                    {{ selectedAgentDiagnostics.agent.id }} ·
                    credential {{ selectedAgentDiagnostics.credentialAvailable ? 'readable' : 'unavailable' }} ·
                    {{ selectedAgentDiagnostics.models.length }} models
                  </p>
                </div>
                <button class="secondary" @click="selectedAgentDiagnostics = null">关闭诊断</button>
              </div>
              <ul class="task-list">
                <li v-for="check in selectedAgentDiagnostics.checks" :key="check.id">
                  <span :class="['pill', check.status === 'ok' ? 'succeeded' : check.status === 'warn' ? 'warn' : 'failed']">{{ check.status }}</span>
                  <div>
                    <strong>{{ check.label }}</strong>
                    <small v-if="check.detail">{{ check.detail }}</small>
                  </div>
                </li>
              </ul>
              <div v-if="selectedAgentDiagnostics.models.length > 0">
                <h4>可用模型</h4>
                <div class="support-table-wrap">
                  <table class="support-table">
                    <thead><tr><th>Provider</th><th>Model</th><th>Name</th><th>Variants</th></tr></thead>
                    <tbody>
                      <tr v-for="model in selectedAgentDiagnostics.models.slice(0, 100)" :key="`${model.providerId}/${model.modelId}`">
                        <td><code>{{ model.providerId }}</code></td>
                        <td><code>{{ model.modelId }}</code></td>
                        <td>{{ model.name ?? '-' }}</td>
                        <td>{{ model.variants.join(', ') || '-' }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
              <div v-if="selectedAgentDiagnostics.agent.runtime === 'sandbox'" class="container-setting-explain">
                <p><b>Sandbox 配置位置</b>：OpenCode 配置和凭据只存在于该 sandbox 的持久 home 中。容器内路径：</p>
                <pre><code>配置: /home/agent/.config/opencode/opencode.jsonc
凭据: /home/agent/.local/share/opencode/auth.json
模型缓存/登录态: /home/agent/.local/share/opencode/</code></pre>
                <p class="muted small-note">
                  SHE 不复制宿主 OpenCode 的 auth，也不在 PWA/日志中展示 secret。配置后重启该 sandbox 的 agent 服务，再点“测健康”和“诊断”。
                  当前 sandbox 只会使用自己的 OpenCode 配置，不再被宿主 model 覆盖。
                </p>
              </div>
            </div>
            <p class="muted small-note">
              <strong>默认布局建议：一个 sandbox 只运行一个 agent。</strong>
              这样 workspace、凭据、CPU/内存和任务并发边界清晰；需要多个 agent 时优先创建多个 sandbox，再由 Topic 和 SHE 统一协同。
            </p>
          </article>

          <article class="card wide">
            <div class="section-head">
              <div>
                <p class="eyebrow">AGENT RUNTIME</p>
                <h2>{{ agentRuntime.displayName }} · {{ agentRuntime.adapterId }}</h2>
                <p class="muted">只读状态来自 control plane，不在 PWA 维护第二状态源。</p>
              </div>
              <span :class="['pill', agentRuntime.health.ok ? 'succeeded' : 'failed']">
                {{ agentRuntime.health.ok ? 'healthy' : 'unavailable' }}
              </span>
            </div>
            <div class="health-grid">
              <div><span>configured</span><b>{{ agentRuntime.configured ? 'yes' : 'no' }}</b></div>
              <div><span>worker</span><b>{{ health?.worker?.state ?? 'unknown' }} · {{ health?.worker?.enabled ? 'enabled' : 'disabled' }}</b></div>
              <div><span>OpenCode URL</span><b>{{ agentRuntime.url }}</b></div>
              <div><span>username</span><b>{{ agentRuntime.username }}</b></div>
              <div><span>credential file</span><b><code>{{ agentRuntime.credentialFile }}</code>（仅路径，不读取内容）</b></div>
              <div><span>version</span><b>{{ agentRuntime.health.version ?? '-' }}</b></div>
              <div><span>checked</span><b>{{ relativeTime(agentRuntime.health.checkedAt) }}</b></div>
              <div><span>model</span><b>{{ agentRuntime.model ? `${agentRuntime.model.providerId} / ${agentRuntime.model.modelId}${agentRuntime.model.variant ? ` / ${agentRuntime.model.variant}` : ''}` : 'not configured' }}</b></div>
              <div v-if="agentRuntime.health.detail"><span>detail</span><b class="error-text">{{ agentRuntime.health.detail }}</b></div>
              <div v-if="health?.worker?.lastTaskId"><span>last task</span><b>{{ health.worker.lastTaskId }}</b></div>
              <div v-if="health?.worker?.lastError"><span>last error</span><b class="error-text">{{ health.worker.lastError }}</b></div>
            </div>
            <p class="muted small-note">
              worker state 为 <code>idle</code> 表示当前没有任务在执行；任务处理中应显示 <code>running</code>。
              如果任务失败后回到 idle，请看 last error / last task，而不是把 idle 当成“任务未被处理”。
            </p>
            <div v-if="!agentRuntime.configured || !agentRuntime.health.ok" class="alert">
              <strong>Agent runtime 尚未就绪</strong>
              <p>{{ agentRuntime.configured ? `OpenCode 健康检查失败：${agentRuntime.health.detail ?? 'unavailable'}。请确认服务已启动，并检查 Settings 中的 URL、用户名与凭据文件路径。` : 'Worker 未启用。请在 Settings 配置 OpenCode 和 worker，然后保存并重启 core。' }}</p>
              <button class="primary" @click="active = 'settings'">打开 Settings</button>
            </div>
          </article>

          <article class="card wide">
            <div class="section-head">
              <div>
                <h2>Workspace 授权（只读）</h2>
                <p class="muted">当前 worker 使用单一 workspace；只显示配置来源、真实路径和当前用户访问权限。</p>
              </div>
              <span :class="['pill', agentRuntime.workspace.leafAuthorized && agentRuntime.workspace.writable ? 'succeeded' : 'warn']">
                {{ agentRuntime.workspace.leafAuthorized ? (agentRuntime.workspace.writable ? 'read-write' : 'read-only') : 'needs attention' }}
              </span>
            </div>
            <div class="health-grid">
              <div><span>source</span><b>{{ agentRuntime.workspace.source }}</b></div>
              <div><span>path</span><b><code>{{ agentRuntime.workspace.path }}</code></b></div>
              <div><span>real path</span><b><code>{{ agentRuntime.workspace.realPath ?? '-' }}</code></b></div>
              <div><span>exists</span><b>{{ agentRuntime.workspace.exists ? 'yes' : 'no' }}</b></div>
              <div><span>directory</span><b>{{ agentRuntime.workspace.isDirectory ? 'yes' : 'no' }}</b></div>
              <div><span>read / write / execute</span><b>{{ agentRuntime.workspace.readable ? 'r' : '-' }}{{ agentRuntime.workspace.writable ? 'w' : '-' }}{{ agentRuntime.workspace.executable ? 'x' : '-' }}</b></div>
              <div><span>leaf authorized</span><b>{{ agentRuntime.workspace.leafAuthorized ? 'yes' : 'no' }}</b></div>
              <div><span>readOnly</span><b>{{ agentRuntime.workspace.readOnly ? 'yes' : 'no' }}</b></div>
            </div>
            <div v-for="warning in agentRuntime.workspace.warnings" :key="warning" class="warn-text">! {{ warning }}</div>
            <p class="muted small-note">
              这是只读视图，不会修改 workspace 权限。目录授权编辑与叶子目录白名单将在 T6.5 继续接入。
            </p>
          </article>
        </div>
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
        <div class="card sandbox-policy-note">
          <strong>默认推荐：一个 sandbox 只运行一个 agent。</strong>
          <p class="muted">
            每个 agent 使用独立 sandbox，可以隔离 workspace、模型凭据、CPU/内存配额和会话状态。
            多个 agent 的协同由 SHE 的 Topic、Task、AgentSession 统一编排，而不是共享同一个容器。
            OpenCode recipe 会自动启动 agent 服务；健康后即可在 Chat 顶部选择该 sandbox agent。
          </p>
        </div>
        <div v-if="sandboxError" class="alert">
          <strong>Sandbox broker 不可用</strong>
          <p>{{ sandboxError }}</p>
          <pre><code>{{ BROKER_COMMANDS.join('\n') }}</code></pre>
          <button class="primary" @click="active = 'setup'">打开 Install & Doctor</button>
        </div>
        <div class="card">
          <div class="section-head">
            <div>
              <h2>Sandboxes</h2>
              <p class="muted">
                {{ brokerHealth ? `broker ${brokerHealth.status} · ${brokerHealth.version}` : 'broker offline' }}
              </p>
            </div>
            <div class="job-actions">
              <button class="primary" @click="sandboxCreateOpen = !sandboxCreateOpen">{{ sandboxCreateOpen ? '取消创建' : '新建 Sandbox' }}</button>
              <button class="secondary" :disabled="loading" @click="refresh">Refresh</button>
            </div>
          </div>
          <div v-if="sandboxCreateOpen" class="sandbox-create-form">
            <p class="muted">创建会调用 broker 的 `POST /v1/sandboxes`，需要 Docker/rootless Docker 可用。选择 OpenCode recipe 后，容器启动时会安装 agent 到 <code>/home/agent/.local</code> 并启动 <code>opencode serve --service</code>；broker 只在宿主 127.0.0.1 发布随机端口。推荐一个 sandbox 只放一个 agent。</p>
            <div class="settings-grid">
              <label>
                Runtime 一级：Agent / 系统
                <select v-model="sandboxAgentRecipeId" @change="applySandboxAgentRecipe">
                  <option value="">系统镜像（不预装 Agent）</option>
                  <optgroup label="Agent">
                    <option v-for="recipe in sandboxAgentRecipes" :key="recipe.id" :value="recipe.id">
                      {{ recipe.label }} — {{ recipe.packageName }}
                    </option>
                  </optgroup>
                </select>
              </label>
              <label v-if="selectedSandboxAgentRecipe">
                Agent 二级：版本（可手填）
                <input v-model="sandboxAgentVersion" list="create-agent-version-options" :placeholder="selectedSandboxAgentRecipe.version" />
                <datalist id="create-agent-version-options">
                  <option v-for="item in selectedSandboxAgentRecipe.knownVersions" :key="`known-${item}`" :value="item">内置推荐版本</option>
                  <option v-for="item in selectedSandboxAgentRecipe.installedVersions ?? []" :key="`installed-${item.version}`" :value="item.version">已成功安装</option>
                  <option :value="selectedSandboxAgentRecipe.version">默认</option>
                </datalist>
              </label>
              <label>名称<input v-model="sandboxDraft.name" placeholder="sbx-main" /></label>
              <label>角色
                <select v-model="sandboxDraft.role">
                  <option value="utility">utility</option>
                  <option value="main">main</option>
                  <option value="worker">worker</option>
                  <option value="observer">observer</option>
                  <option value="standalone">standalone</option>
                </select>
              </label>
              <label>Agent ID<input v-model="sandboxDraft.agentId" placeholder="opencode" /></label>
              <label class="wide-label">项目 Workspace（可选）
                <select v-model="sandboxDraft.workspaceAuthorizationId">
                  <option value="">不绑定长期项目：/workspace 使用 sandbox 临时 scratch</option>
                  <option v-for="workspace in sandboxWorkspaceOptions" :key="workspace.id" :value="workspace.id">
                    {{ workspace.label }} — {{ workspace.realPath }}（{{ workspace.mode }}）
                  </option>
                </select>
              </label>
              <label>镜像源
                <select v-model="sandboxDraft.imageSource" :disabled="selectedSandboxImagePreset?.localOnly === true">
                  <option v-for="source in sandboxImageSources" :key="source.id" :value="source.id">{{ source.label }}</option>
                </select>
              </label>
              <label>镜像预设
                <select v-model="sandboxDraft.image" :disabled="selectedSandboxAgentRecipe !== undefined">
                  <optgroup label="Docker / 系统镜像">
                    <option v-for="preset in sandboxPreferences?.catalog ?? []" :key="preset.id" :value="preset.image">{{ preset.label }} — {{ preset.image }}</option>
                  </optgroup>
                  <option v-if="sandboxPreferences && !sandboxPreferences.catalog.some(preset => preset.image === sandboxDraft.image)" :value="sandboxDraft.image">自定义：{{ sandboxDraft.image }}</option>
                </select>
              </label>
              <label>自定义镜像<input v-model="sandboxDraft.image" :disabled="selectedSandboxAgentRecipe !== undefined" placeholder="node:24-bookworm 或 your-agent:1.0.0" /></label>
              <label>网络
                <select v-model="sandboxDraft.networkMode">
                  <option value="egress">egress（Docker bridge，仅出站）</option>
                  <option value="none">none（完全离线）</option>
                </select>
              </label>
              <label>启动命令（shell 语法）<input v-model="sandboxDraft.command" :disabled="selectedSandboxAgentRecipe !== undefined" :placeholder="selectedSandboxAgentRecipe ? '由 Agent recipe 生成：安装后启动 agent 服务' : 'sleep infinity 或 sh -lc \'exec ...\''" /></label>
              <label>CPUs<input v-model.number="sandboxDraft.cpus" type="number" min="0.1" max="64" step="0.1" /></label>
              <label>Memory MB<input v-model.number="sandboxDraft.memoryMb" type="number" min="128" max="131072" /></label>
              <label>PIDs<input v-model.number="sandboxDraft.pids" type="number" min="16" max="16384" /></label>
            </div>
            <p v-if="sandboxPreferences" class="muted small-note">
              {{ sandboxPreferences.catalog.find(preset => preset.image === sandboxDraft.image)?.description ?? '自定义镜像：其 shell、Node、git、curl 和 agent runtime 均由镜像提供。' }}
            </p>
            <p v-if="selectedSandboxImagePreset?.localOnly === true" class="muted small-note">
              实际镜像：<code>{{ sandboxResolvedImage }}</code>。这是本地 Docker 镜像，不经过 registry，也不会被镜像源重写。
            </p>
            <p v-else-if="selectedSandboxImageSource" class="muted small-note">
              实际镜像：<code>{{ sandboxResolvedImage }}</code>。{{ selectedSandboxImageSource.description }}
            </p>
            <p v-if="selectedSandboxImagePreset?.localOnly !== true && selectedSandboxImageSource && selectedSandboxImageSource.id !== 'official' && sandboxDraft.image !== sandboxResolvedImage" class="warn-text small-note">
              第三方镜像源可能缓存或改变镜像内容；敏感任务请使用官方源、私有 registry 或锁定 digest。仅 Docker Hub 镜像会被镜像源重写，ghcr.io/... 等其他 registry 保持原样。
            </p>
            <p v-if="sandboxAgentRecipeError" class="warn-text small-note">Agent recipe 目录不可用：{{ sandboxAgentRecipeError }}</p>
            <p v-if="sandboxWorkspaceOptionsError" class="warn-text small-note">Workspace 授权列表不可用：{{ sandboxWorkspaceOptionsError }}。仍可不绑定 workspace 创建 sandbox。</p>
            <p v-else-if="sandboxWorkspaceOptions.length === 0" class="muted small-note">还没有已授权的项目目录。可先到 Workspaces 页面添加；不添加也可以创建仅使用 scratch/inbox/outbox 的 worker。</p>
            <div v-if="selectedSandboxAgentRecipe" class="agent-recipe-help">
              <p><b>{{ selectedSandboxAgentRecipe.label }}</b> · <code>{{ selectedSandboxAgentRecipe.packageName }}@{{ selectedSandboxAgentRecipe.version }}</code></p>
              <p>{{ selectedSandboxAgentRecipe.description }}</p>
              <p class="muted small-note">版本目录：<code>/home/agent/.agents/{{ selectedSandboxAgentRecipe.id }}/&lt;version&gt;</code>；当前链接：<code>/home/agent/.local/bin/{{ selectedSandboxAgentRecipe.binary }}</code>。创建后可在 Sandboxes 卡片里执行验证命令。</p>
              <ul>
                <li v-for="requirement in selectedSandboxAgentRecipe.requirements" :key="requirement">{{ requirement }}</li>
              </ul>
              <p v-if="selectedSandboxAgentRecipe.installedVersions?.length" class="muted small-note">
                本机成功安装过：
                {{ selectedSandboxAgentRecipe.installedVersions.map(item => item.version).join(', ') }}
              </p>
              <div class="job-actions">
                <button class="secondary" :disabled="sandboxAgentVersionChecking" @click="checkSandboxAgentVersion">
                  {{ sandboxAgentVersionChecking ? '校验中…' : '校验版本是否存在' }}
                </button>
              </div>
              <p v-if="sandboxAgentVersionResolution" class="muted small-note">
                请求 {{ sandboxAgentVersionResolution.requested }} → 使用 <b>{{ sandboxAgentVersionResolution.resolved }}</b>
                <span :class="['pill', sandboxAgentVersionResolution.exact ? 'succeeded' : 'warn']">{{ sandboxAgentVersionResolution.exact ? 'exact' : 'fallback' }}</span>
                <span :class="['pill', sandboxAgentVersionResolution.verified ? 'succeeded' : 'warn']">{{ sandboxAgentVersionResolution.verified ? 'registry verified' : 'registry unavailable' }}</span>
              </p>
              <p v-if="sandboxAgentVersionResolution?.warning" class="warn-text small-note">{{ sandboxAgentVersionResolution.warning }}</p>
            </div>
            <div class="container-setting-explain">
              <p><b>Workspace 与 Sandbox</b>：Sandbox 的 home/cache/inbox/outbox/logs 是运行时存储；不绑定项目时，<code>/workspace</code> 只是 sandbox 本地 scratch。需要长期维护项目时，请选择已在 Workspaces 页面授权的目录，broker 会把它显式挂载为 <code>/workspace</code>。worker 也可以只用 inbox/outbox 交付，不必拥有长期 workspace。</p>
              <p><b>启动命令</b>：追加在镜像之后，不经过宿主 shell。`sleep infinity` 只保持容器运行；要执行 shell 脚本，写 `sh -lc "..."` 并显式加引号。留空表示使用镜像自己的 ENTRYPOINT/CMD。</p>
              <p><b>CPUs 1.5</b>：Docker 的 CPU 配额，表示最多使用 1.5 个 CPU 核的算力（150%），不是“必须占用 1.5 核”。1 核建议给单个轻量 agent，编译任务可给 2–4。</p>
              <p><b>Memory</b>：cgroup 内存上限；超过会 OOM kill。Node agent + 浏览器/构建工具通常至少 1 GiB，开发构建建议 2–4 GiB。</p>
              <p><b>PIDs</b>：容器内允许存在的最大进程/线程数（Docker `--pids-limit`），用于防止 fork bomb。256 适合单 Node agent；需要多 worker、编译器或 Chrome 时可提高到 512–2048。太小会出现 `fork: Resource temporarily unavailable`。</p>
              <p><b>egress / bridge</b>：容器可主动访问模型 API 和网络。OpenCode recipe 会声明 agentRuntime，broker 只把该端口发布到宿主 127.0.0.1 的随机端口，不暴露公网；`none` 则完全无网络，不能作为 agent worker。</p>
            </div>
            <details class="agent-recipe-help">
              <summary>如何让 sandbox “自带 agent”？</summary>
              <p>推荐做法是预先构建一个版本锁定的 agent 镜像，再到 Sandboxes 选择该镜像。不要每次启动都在只读 rootfs 里 apt/npm 安装；也不要把 secret 写进镜像。</p>
              <button class="secondary" @click="copySandboxAgentDockerfile">{{ sandboxRecipeCopied ? '已复制' : '复制示例 Dockerfile' }}</button>
              <pre><code>{{ SANDBOX_AGENT_DOCKERFILE }}</code></pre>
              <p class="muted small-note">Node 24 full 和 Ubuntu 24.04 都有 bash；`node:24-bookworm` 还带 Node/npm、git、curl 等常用工具。Alpine 默认只有 sh/busybox，很多 agent 脚本会失败，除非 recipe 明确适配 musl。详细的 Agent Runtime Recipe 设计见 docs/AGENT-RUNTIME-RECIPES.md。</p>
            </details>
            <p v-if="sandboxCreateError" class="error-text">{{ sandboxCreateError }}</p>
            <div v-if="sandboxCreating || sandboxPullLines.length > 0" class="sandbox-pull-progress">
              <p><b>{{ sandboxPullStage || '准备中…' }}</b> <span class="muted">· {{ sandboxPullElapsedSeconds }}s</span></p>
              <pre v-if="sandboxPullLines.length > 0"><code>{{ sandboxPullLines.slice(-20).join('\n') }}</code></pre>
            </div>
            <div class="job-actions">
              <button class="primary" :disabled="sandboxCreating || !brokerOnline" @click="submitSandbox">{{ sandboxCreating ? (sandboxPullStage || '创建中…') : '创建 Sandbox' }}</button>
            </div>
            <p v-if="!brokerOnline" class="warn-text">broker 离线，无法创建 Sandbox。</p>
          </div>
          <p v-if="sandboxes.length === 0" class="muted">还没有 sandbox。点击上方“新建 Sandbox”创建第一个容器。</p>
          <div v-else class="sandbox-grid">
            <article v-for="sandbox in sandboxes" :key="sandbox.name" class="sandbox-card">
              <div class="sandbox-head">
                <div>
                  <strong>{{ sandbox.name }}</strong>
                  <small>{{ sandbox.agentId }} · {{ sandbox.role }}</small>
                </div>
                <span :class="['pill', sandbox.status]">{{ sandbox.status }}</span>
              </div>
              <div class="sandbox-meta">
                <span>health <b>{{ sandbox.health ?? 'unknown' }}</b></span>
                <span>image <b>{{ sandbox.image ?? '-' }}</b></span>
                <span>started <b>{{ relativeTime(sandbox.startedAt) }}</b></span>
                <span v-if="sandbox.agentRuntime">agent <b>{{ sandbox.agentRuntime.kind }} · {{ sandbox.agentRuntime.state }}</b></span>
                <span v-if="sandbox.agentRuntime?.endpoint">endpoint <b><code>{{ sandbox.agentRuntime.endpoint }}</code></b></span>
              </div>
              <div v-if="sandboxStats[sandbox.name]" class="sandbox-stats">
                <span>CPU <b>{{ sandboxStats[sandbox.name]?.cpuPercent?.toFixed(1) ?? '-' }}%</b></span>
                <span>MEM <b>{{ formatBytes(sandboxStats[sandbox.name]?.memoryBytes) }}</b></span>
                <span>PIDs <b>{{ sandboxStats[sandbox.name]?.pids ?? '-' }}</b></span>
              </div>
              <div v-if="sandboxBootstrapStates[sandbox.name]" class="sandbox-bootstrap-status">
                <span :class="['pill', sandboxBootstrapStates[sandbox.name]?.state === 'verified' ? 'succeeded' : sandboxBootstrapStates[sandbox.name]?.state === 'failed' ? 'failed' : 'running']">
                  {{ sandboxBootstrapStates[sandbox.name]?.state }}
                </span>
                <span>{{ sandboxBootstrapStates[sandbox.name]?.message }}</span>
                <small class="muted">since {{ relativeTime(sandboxBootstrapStates[sandbox.name]?.startedAt) }}</small>
              </div>
              <div class="job-actions">
                <button class="secondary" :disabled="loadingStats === sandbox.name" @click="loadStats(sandbox.name)">
                  {{ loadingStats === sandbox.name ? 'Loading…' : 'Load stats' }}
                </button>
                <button v-if="sandbox.agentRuntime?.endpoint" class="primary" @click="useSandboxAgentInChat(sandbox)">
                  在 Chat 中使用该 Agent
                </button>
              </div>
              <SandboxToolsPanel :sandbox="sandbox" :broker-online="brokerOnline" />
            </article>
          </div>
        </div>
      </section>

      <section v-else-if="active === 'chat'" class="chat-page">
        <div class="card chat-card">
          <div class="section-head">
            <div>
              <h2>Agent Chat</h2>
              <p class="muted">
                conversation: <code>pwa:local</code> ·
                worker: {{ health?.worker?.state ?? 'unknown' }}
              </p>
            </div>
            <span :class="['pill', health?.worker?.state === 'running' ? 'running' : health?.worker?.state === 'idle' ? 'succeeded' : 'failed']">
              {{ health?.worker?.enabled ? health.worker.state : 'worker disabled' }}
            </span>
          </div>

          <div class="chat-target">
            <label>执行 Agent
              <select v-model="selectedChatAgentId" @change="changeChatAgent">
                <option value="" disabled>选择 Agent</option>
                <option v-for="agent in agentRegistry" :key="agent.id" :value="agent.id" :disabled="!agent.enabled">
                  {{ agent.displayName }} · {{ agent.runtime }} · {{ agent.health }}
                </option>
              </select>
            </label>
            <label>AgentSession
              <select v-model="selectedChatSessionId" @change="changeChatSession" :disabled="chatSessionsLoading || selectedChatAgentId === ''">
                <option value="">新建 session（sessionMode=new）</option>
                <option v-for="session in chatSessions" :key="session.id" :value="session.id">
                  {{ session.id }} · {{ session.state }} · {{ session.externalSessionId ?? 'not started' }}
                </option>
              </select>
            </label>
            <div class="chat-target-meta">
              <span :class="['pill', selectedChatAgent?.health === 'healthy' ? 'succeeded' : selectedChatAgent?.health === 'unknown' ? 'unknown' : 'failed']">
                {{ selectedChatAgent?.health ?? 'no agent' }}
              </span>
              <span class="pill">{{ chatSessionMode }}</span>
              <small v-if="selectedChatAgent?.sandboxName">sandbox: <code>{{ selectedChatAgent.sandboxName }}</code> · workspace: <code>/workspace</code></small>
              <small v-else-if="selectedChatAgent">host endpoint: <code>{{ selectedChatAgent.endpoint ?? '-' }}</code></small>
            </div>
            <p v-if="agentRegistryError" class="error-text">{{ agentRegistryError }}</p>
            <p class="muted small-note">
              推荐一个 sandbox 只运行一个 agent 实例，使不同 agent 的 workspace、凭据和资源互不干扰，再由 SHE 统一路由与协同。
              新建 session 会创建独立的 AgentSession；选择现有 session 会复用/恢复同一个 OpenCode 会话。
            </p>
          </div>

          <div v-if="!health" class="alert">
            <strong>需要先启动 control plane</strong>
            <p>Chat 通过 control plane 提交任务并订阅 agent 事件。</p>
            <button class="primary" @click="active = 'setup'">打开 Install &amp; Doctor</button>
          </div>
          <div v-else-if="!health.worker?.enabled" class="alert">
            <strong>Worker 未启用</strong>
            <p>
              任务可以提交并排队，但不会执行。请用 OpenCode 配置启动 control plane worker：
              <code>SHE_WORKER_ENABLED=1</code>、<code>SHE_OPENCODE_URL</code>、<code>SHE_OPENCODE_PASSWORD_FILE</code>、
              <code>SHE_WORKSPACE_PATH</code>。
            </p>
          </div>
          <div v-if="chatLastFailure" class="alert">
            <strong>最近一次任务执行失败</strong>
            <p>
              {{ chatLastFailure.taskId }}：{{ chatLastFailure.message }}
            </p>
            <p class="muted small-note">
              worker 显示 idle 只表示它当前没有在轮询/等待新任务，不表示任务没有被处理。
              请到 Agents 查看 OpenCode health 和 last error；认证失败通常说明 Settings 中的 URL
              或密码文件与正在运行的 OpenCode 服务不一致。
            </p>
            <button class="secondary" @click="openAgentRuntimeDetails">打开 Agents 查看 OpenCode 状态</button>
          </div>
          <div class="chat-messages">
            <p v-if="chatMessages.length === 0" class="muted">
              先选择执行 Agent 和 AgentSession，再在下方输入任务。SHE 会写入 topic/task target，并按所选 sandbox agent 执行。
            </p>
            <div v-for="message in chatMessages" :key="message.id" :class="['chat-message', message.role]">
              <span>{{ message.role }}</span>
              <p>{{ message.text }}</p>
            </div>
          </div>
          <div v-if="chatArtifacts.length > 0" class="chat-artifacts">
            <div class="section-head">
              <h3>报告与产物</h3>
              <span class="pill">{{ chatArtifacts.length }}</span>
            </div>
            <a v-for="artifact in chatArtifacts" :key="artifact.id" :href="artifactDownloadUrl(artifact.id)" target="_blank" rel="noreferrer">
              {{ artifact.fileName }} · {{ formatBytes(artifact.bytes) }} ↗
            </a>
          </div>
          <p v-if="chatError" class="error-text">{{ chatError }}</p>
          <div class="chat-compose">
            <textarea v-model="chatInput" rows="4" placeholder="描述要交给 agent 的工作…" @keydown.ctrl.enter.prevent="submitChat"></textarea>
            <button class="primary" :disabled="chatSending || chatInput.trim() === ''" @click="submitChat">
              {{ chatSending ? 'Sending…' : '布置任务' }}
            </button>
          </div>
          <p class="muted small-note">Ctrl/Cmd + Enter 发送。agent 输出优先来自 task.agent_event → gateway event 流；若实时事件缺失，任务完成时会自动从持久化 report artifact 回填最终回复。</p>
        </div>
      </section>

      <section v-else-if="active === 'migrate'">
        <AgentMigrationPanel :broker-online="brokerOnline" />
      </section>

      <section v-else-if="active === 'setup'" class="setup-page">
        <div v-if="!companion" class="onboarding">
          <div class="hero card">
            <div class="hero-icon">S</div>
            <div>
              <p class="eyebrow">LOCAL-FIRST AGENT CONTROL PLANE</p>
              <h2>先把 SHE companion 跑起来</h2>
              <p class="muted">
                GitHub Pages 上的是静态 PWA。安装、sandbox、agent、软件包和本地控制面都在你的电脑上运行；
                浏览器通过 <code>127.0.0.1</code> 连接本机 companion。
              </p>
              <div class="hero-actions">
                <a class="primary" :href="REPO_URL" target="_blank" rel="noreferrer">打开 GitHub 仓库</a>
                <a class="secondary" href="https://github.com/pancong0711/she#readme" target="_blank" rel="noreferrer">查看安装说明</a>
              </div>
            </div>
          </div>

          <div class="steps">
            <article class="card step">
              <span class="step-no">01</span>
              <h3>获取 SHE</h3>
              <p>克隆仓库或下载 GitHub Release。</p>
            </article>
            <article class="card step">
              <span class="step-no">02</span>
              <h3>启动本地 companion</h3>
              <p>运行 PWA host，它会把控制面和 broker API 暴露给这个页面。</p>
            </article>
            <article class="card step">
              <span class="step-no">03</span>
              <h3>连接并开始使用</h3>
              <p>保持 companion 运行，然后点击环境检查、安装依赖、构建 PWA。</p>
            </article>
          </div>

          <div class="card download-card">
            <h3>下载安装包</h3>
            <p class="muted">首次使用需要在电脑上运行一次启动脚本，它会安装稳定的 launcher。之后的 companion 升级可在 Install & Doctor → 版本与更新中完成，也可以关闭后重新运行 she-companion / 登录自启动：launcher 默认会检查发布 manifest 并更新到新版本。不需要重新下载启动脚本。所有下载均校验 SHA-256，且不请求 root。</p>
            <div class="hero-actions">
              <a class="primary" href="./start.bat" download>Windows 一键启动 start.bat</a>
              <a class="primary" href="./start.command" download>macOS 一键启动 start.command</a>
              <a class="secondary" href="./start.sh" download>macOS/Linux start.sh</a>
              <a class="secondary" :href="COMPANION_INSTALLER_URL" target="_blank" rel="noreferrer">高级：install-companion.sh</a>
            </div>
            <p class="muted small-note">
              <a :href="COMPANION_BUNDLE_URL" target="_blank" rel="noreferrer">bundle</a> ·
              <a :href="COMPANION_MANIFEST_URL" target="_blank" rel="noreferrer">SHA/manifest</a> ·
              <a :href="COMPANION_RELEASE_URL" target="_blank" rel="noreferrer">Release</a>
            </p>
            <p class="muted small-note">
              安装命令（示例，具体 SHA 以 manifest 为准）：<br />
              <code>bash install-companion.sh she-companion-${COMPANION_RELEASE_VERSION}.tar.gz --sha256 &lt;hash&gt;</code>
            </p>
            <a class="repo-link" :href="COMPANION_RELEASE_URL" target="_blank" rel="noreferrer">Release 页面 ↗</a>
          </div>

          <div class="card install-card">
            <div class="install-head">
              <div>
                <h3>本机启动命令</h3>
                <p class="muted">需要 Node.js 22.19+ 与 pnpm 11.22+。首次启动仍需要一次本机操作。</p>
              </div>
              <button class="secondary" @click="copyInstallCommands">{{ copied ? '已复制' : '复制命令' }}</button>
            </div>
            <pre><code>{{ INSTALL_COMMANDS.join('\n') }}</code></pre>
          </div>

          <div class="card connect-card">
            <h3>连接本地 companion</h3>
            <div class="connect-row">
              <input v-model="companionUrl" placeholder="http://127.0.0.1:8787" />
              <button class="primary" :disabled="loading" @click="connectCompanion">连接</button>
            </div>
            <p v-if="companionError" class="error-text">连接失败：{{ companionError }}</p>
          </div>
        </div>

        <div v-else class="setup-grid">
          <div class="card wide-card update-center-card">
            <div class="section-head">
              <div>
                <p class="eyebrow">UPDATE CENTER</p>
                <h2>版本与更新</h2>
                <p class="muted">App Shell、Core、PWA 和 launcher 的版本检查与更新操作集中在这里。Settings 只保留运行配置和生命周期操作。</p>
              </div>
              <span class="pill">SHA-256 verified</span>
            </div>
            <div class="health-grid">
              <div><span>PWA build</span><b>{{ PWA_BUILD_VERSION }}</b></div>
              <div><span>App Shell</span><b>{{ companion?.version ?? 'offline' }}</b></div>
              <div><span>App available</span><b>{{ updatesStatus?.app.available ?? companionUpdateCheck?.available ?? '-' }}</b></div>
              <div><span>Core current</span><b>{{ coreStatus?.installed.current ?? 'not installed' }}</b></div>
              <div><span>Core available</span><b>{{ updatesStatus?.core.available ?? coreUpdateCheck?.available ?? '-' }}</b></div>
              <div><span>launcher</span><b>{{ companion?.launcherVersion ?? '-' }} · {{ companion?.launcherInstalled ? 'installed' : 'legacy' }}</b></div>
            </div>
            <p v-if="updatesStatus" class="muted small-note">
              App：{{ updatesStatus.app.current ?? '-' }} → {{ updatesStatus.app.available ?? '-' }}
              · Core：{{ updatesStatus.core.current ?? 'not installed' }} → {{ updatesStatus.core.available ?? '-' }}
            </p>
            <p v-if="updatesStatus?.app.error" class="warn-text small-note">App check: {{ updatesStatus.app.error }}</p>
            <p v-if="updatesStatus?.core.error" class="warn-text small-note">Core check: {{ updatesStatus.core.error }}</p>
            <div class="job-actions">
              <button class="secondary" :disabled="updatesStatusLoading" @click="checkAllUpdatesFromPage">
                {{ updatesStatusLoading ? '检查中…' : '检查全部更新' }}
              </button>
              <button class="secondary" :disabled="companionActionRunning !== '' || !companion?.supervised" @click="checkCompanionUpdateFromPage">
                {{ companionActionRunning === 'check-update' ? '检查中…' : '检查 App Shell 更新' }}
              </button>
              <button
                v-if="companionUpdateCheck?.needsUpdate"
                class="primary"
                :disabled="companionActionRunning !== ''"
                @click="installCompanionUpdateFromPage"
              >{{ companionActionRunning === 'apply-update' ? '安装并重启中…' : `安装 App Shell ${companionUpdateCheck.available} 并重启` }}</button>
              <button class="secondary" :disabled="jobRunning" @click="runCoreUpdateCheck">
                {{ jobRunning && jobKind === 'core-update' ? '检查中…' : '检查 Core 更新' }}
              </button>
              <button v-if="coreUpdateCheck?.needsUpdate" class="primary" :disabled="jobRunning" @click="applyCoreUpdate">
                {{ coreUpdateCheck.current === null ? '安装 Core' : `更新 Core ${coreUpdateCheck.available}` }}
              </button>
              <button class="secondary" @click="forceReloadLocalPwa">强制刷新 PWA</button>
            </div>
            <p v-if="companionMessage" class="success-text">{{ companionMessage }}</p>
            <p v-if="companionUpdateError" class="error-text">{{ companionUpdateError }}</p>
            <p v-if="coreUpdateError" class="error-text">{{ coreUpdateError }}</p>
            <label for="update-core-manifest">Core Release manifest URL</label>
            <div class="connect-row">
              <input id="update-core-manifest" v-model="coreManifestUrl" placeholder="https://…/release-manifest.json" />
            </div>
            <div class="container-setting-explain">
              <p><b>App Shell / Companion</b>：安装在 <code>{{ companion?.installRoot ?? 'SHE_HOME/app' }}</code>，由 launcher/supervisor 重启和回滚。更新入口只在这里。</p>
              <p><b>Core</b>：control-plane + broker bundle，版本目录在 <code>SHE_HOME/core/versions</code>，当前 {{ coreStatus?.installed.current ?? '未安装' }}。</p>
              <p><b>PWA</b>：当前页面来自 {{ companion?.sourceCheckout ? '源码/本地构建' : 'companion bundle 或 Pages' }}。PWA 静态文件更新由 companion/PWA release 一起发布；强制刷新用于清理旧 service worker。</p>
              <p><b>Launcher / start 脚本</b>：稳定 launcher 位于 <code>SHE_HOME/app/launcher.mjs</code>，通常不需要手动更新。只有 launcher 损坏或从旧安装迁移时，才重新运行或下载 start 脚本。</p>
            </div>
            <div class="hero-actions">
              <a class="secondary" href="./start.bat" download>Windows start.bat</a>
              <a class="secondary" href="./start.command" download>macOS start.command</a>
              <a class="secondary" href="./start.sh" download>macOS/Linux start.sh</a>
            </div>
          </div>
          <div class="card companion-card">
            <p class="eyebrow">COMPANION ONLINE</p>
            <h2>安装、调试与环境检查</h2>
            <div v-if="companionOutdated" class="alert companion-outdated-alert">
              <strong>Companion 版本过低</strong>
              <p>
                当前 PWA 构建：<b>{{ PWA_BUILD_VERSION }}</b> ·
                当前 companion API：<b>{{ companion.version }}</b> ·
                最低要求：<b>{{ COMPANION_MIN_VERSION }}</b>。
              </p>
              <p>
                这里是 127.0.0.1 本地 companion 提供的页面/API；GitHub Pages 更新不会自动替换本机正在运行的 companion。
                请在 Install & Doctor → 版本与更新中安装新 App Shell。稳定 launcher 会处理重启和失败回滚；
                start.sh / start.command / start.bat 只用于首次安装或启动器缺失时的恢复。
              </p>
              <div class="hero-actions">
                <button class="primary" @click="active = 'setup'">打开更新中心</button>
                <button class="secondary" @click="forceReloadLocalPwa">强制刷新本地 PWA</button>
              </div>
            </div>
            <div class="health-grid">
              <div><span>PID</span><b>{{ companion.pid }}</b></div>
              <div><span>版本</span><b>{{ companion.version }}</b></div>
              <div><span>repo</span><b>{{ companion.repoRoot }}</b></div>
              <div><span>control socket</span><b>{{ companion.controlSocketPath }}</b></div>
              <div><span>broker socket</span><b>{{ companion.brokerSocketPath }}</b></div>
            </div>
            <div class="job-actions">
              <button class="primary" :disabled="jobRunning" @click="runJob('doctor')">环境检查</button>
              <button class="secondary" :disabled="jobRunning" @click="runJob('bootstrap')">用户级环境准备（不请求 root）</button>
            </div>
            <details v-if="companion?.sourceCheckout !== false" class="developer-tools">
              <summary>开发者工具（仅源码仓库使用）</summary>
              <p class="muted small-note">
                这些按钮执行 pnpm 脚本，只用于 SHE 源码开发/调试。正常安装用户不需要点击；
                安装版 companion 不包含完整源码目录。
              </p>
              <div class="job-actions">
                <button class="secondary" :disabled="jobRunning" @click="runJob('install')">安装源码依赖</button>
                <button class="secondary" :disabled="jobRunning" @click="runJob('build')">构建 PWA 前端</button>
                <button class="secondary" :disabled="jobRunning" @click="runJob('build-all')">构建 TypeScript 包</button>
                <button class="secondary" :disabled="jobRunning" @click="runJob('test')">运行测试</button>
              </div>
            </details>
            <p v-else class="muted small-note">当前运行的是安装版 companion bundle，不包含 pnpm workspace；源码构建/测试工具已隐藏。Core 运行时请使用 Core 安装/更新。</p>
            <p v-if="jobError" class="error-text">{{ jobError }}</p>
            <p v-if="job" class="muted">last job: {{ job.kind }} · {{ job.status }} · {{ job.id }}</p>
            <p v-if="jobWarnings.length > 0" class="warn-text">
              任务已完成，但有 {{ jobWarnings.length }} 个环境能力 warning；job 成功只代表该动作执行成功，不代表 Docker 等可选能力已就绪。
            </p>
          </div>

          <div class="card wide-card environment-card">
            <div class="section-head">
              <div>
                <h2>环境能力摘要</h2>
                <p class="muted">基础工具链与容器能力分开判断；Docker 缺失不会阻止 companion/core 启动，但会使 Sandbox、Agent Migration 和 broker 容器不可用。</p>
              </div>
              <span v-if="preflight?.at" :class="['pill', preflight.ok ? (preflight.sandboxReady ? 'succeeded' : 'warn') : 'failed']">
                {{ preflight.ok ? (preflight.sandboxReady ? 'full' : 'partial') : 'blocked' }}
              </span>
              <span v-else class="pill">not checked</span>
            </div>
            <p v-if="preflight?.at" class="muted small-note">last checked: {{ new Date(preflight.at).toLocaleString() }}</p>
            <div v-if="!preflight?.at && !preflightError" class="alert">
              <strong>还没有环境检查结果</strong>
              <p>点击“重新检查环境”获取 Node/pnpm/Docker/socket 的逐项能力判断。</p>
              <button class="primary" :disabled="environmentChecking || jobRunning" @click="recheckEnvironment">{{ environmentChecking ? '检查中…' : '重新检查环境' }}</button>
              <button class="secondary" :disabled="jobRunning" @click="refreshPreflightOnly">仅刷新结果</button>
            </div>
            <p v-if="preflightError" class="error-text">环境检查接口不可用：{{ preflightError }}</p>
            <template v-if="preflight?.at">
              <div class="health-grid">
                <div><span>基础工具链</span><b>{{ preflight.ok ? 'ready' : 'blocked' }}</b></div>
                <div><span>Sandbox / Docker</span><b>{{ preflight.sandboxReady ? 'ready' : 'unavailable' }}</b></div>
                <div><span>headless persistence</span><b>{{ preflight.persistenceReady ? 'ready' : 'needs attention' }}</b></div>
                <div><span>warnings</span><b>{{ preflight.summary?.warnings ?? preflight.warnings?.length ?? 0 }}</b></div>
                <div><span>failures</span><b>{{ preflight.summary?.failures ?? 0 }}</b></div>
              </div>
              <div class="job-actions environment-actions">
                <button class="secondary" :disabled="environmentChecking || jobRunning || !companionOnline" @click="recheckEnvironment">{{ environmentChecking ? '检查中…' : '重新检查环境' }}</button>
                <button class="secondary" :disabled="jobRunning" @click="refreshPreflightOnly">仅刷新结果</button>
              </div>
              <div v-if="preflight.persistenceReady === false" class="alert environment-warning">
                <strong>后台常驻/无登录运行未完全就绪</strong>
                <p>
                  rootless Docker、companion、OpenCode 和 feishu4dsh 若在部署机上长期运行，应使用用户级 systemd service，并启用 linger。
                  仅手工运行 start.sh 或退出 SSH 后，用户服务可能停止。
                </p>
                <ul>
                  <li v-for="warning in (preflight.warnings ?? []).filter(item => item.feature === 'persistence')" :key="warning.label">
                    <b>{{ warning.label }}</b>：{{ warning.detail }}
                    <span v-if="warning.remediation"><br />修复：{{ warning.remediation }}</span>
                  </li>
                </ul>
                <div class="package-actions">
                  <button class="primary" @click="active = 'settings'">打开 Companion 自启动设置</button>
                  <button class="secondary" @click="active = 'packages'">查看 rootless Docker 持久化步骤</button>
                </div>
              </div>
              <div v-if="preflight.sandboxReady === false" class="alert environment-warning">
                <strong>未检测到可用的 Docker sandbox runtime</strong>
                <p>
                  这不影响 companion、core、Tasks 和普通 Chat；但 Sandboxes、Agent Migration 以及 broker 容器能力暂时不可用。
                  用户级环境准备只安装 pnpm，不会安装 Docker，也不会执行 sudo。
                </p>
                <p v-for="warning in (preflight.warnings ?? []).filter(item => item.feature === 'sandbox')" :key="warning.label">
                  {{ warning.detail }}<br />
                  <span v-if="warning.remediation">修复：{{ warning.remediation }}</span>
                </p>
                <div class="package-actions">
                  <button class="primary" @click="active = 'packages'">打开 Packages 查看安装命令</button>
                  <a class="secondary" href="https://docs.docker.com/engine/install/" target="_blank" rel="noreferrer">Docker 官方安装文档 ↗</a>
                </div>
              </div>
              <details v-if="(preflight.warnings?.length ?? 0) > 0" class="preflight-details">
                <summary>查看全部 {{ preflight.warnings?.length }} 个 warning</summary>
                <ul>
                  <li v-for="warning in preflight.warnings" :key="warning.label">
                    <b>{{ warning.label }}</b>：{{ warning.detail }}
                    <span v-if="warning.remediation"><br />修复：{{ warning.remediation }}</span>
                  </li>
                </ul>
              </details>
            </template>
          </div>

          <div class="card wide-card platform-card">
            <div class="section-head">
              <div>
                <h2>平台能力与支持矩阵</h2>
                <p class="muted">明确当前平台、Docker 模式和已验证/未验证能力，不把未验收平台伪装成 production-ready。</p>
              </div>
              <span v-if="platformStatus" class="pill">{{ platformStatus.runtime.platform }} / {{ platformStatus.runtime.arch }}</span>
              <span v-else class="pill">unavailable</span>
            </div>
            <p v-if="platformError" class="error-text">{{ platformError }}（旧 companion 可能未提供 `/api/platform`，升级 companion 后会显示。）</p>
            <template v-if="platformStatus">
              <div class="health-grid">
                <div><span>distro</span><b>{{ platformStatus.runtime.distro ?? 'unknown' }}</b></div>
                <div><span>Node</span><b>{{ platformStatus.runtime.node }}</b></div>
                <div><span>shell</span><b>{{ platformStatus.runtime.shell }}</b></div>
                <div><span>uid</span><b>{{ platformStatus.runtime.uid ?? 'n/a' }}</b></div>
                <div><span>WSL</span><b>{{ platformStatus.runtime.wsl ? 'yes' : 'no' }}</b></div>
                <div><span>Docker</span><b>{{ platformStatus.docker.available ? platformStatus.docker.mode : 'unavailable' }}{{ platformStatus.docker.version ? ` · ${platformStatus.docker.version}` : '' }}</b></div>
                <div><span>unix socket</span><b>{{ platformStatus.capabilities.unixSocket ? 'supported' : 'not supported' }}</b></div>
              </div>
              <details v-if="!platformStatus.docker.available && platformStatus.docker.install" class="docker-install-guide">
                <summary>{{ platformStatus.docker.install.title }}</summary>
                <p class="muted small-note">{{ platformStatus.docker.install.note }}</p>
                <label v-if="platformStatus.docker.install.alternatives?.length" class="install-source-select">
                  Docker 安装源
                  <select v-model="selectedDockerSource">
                    <option v-for="source in dockerInstallSources(platformStatus.docker.install)" :key="source.id" :value="source.id">{{ source.label }}</option>
                  </select>
                </label>
                <div v-if="selectedPlatformDockerSteps().length" class="package-install-steps">
                  <div v-for="(step, index) in selectedPlatformDockerSteps()" :key="`docker-${index}`" class="package-install-step">
                    <div class="package-install-step-head">
                      <span class="step-number">{{ index + 1 }}</span>
                      <code>{{ step.command }}</code>
                    </div>
                    <p>{{ step.explanation }}</p>
                    <div class="install-step-badges">
                      <span v-if="step.requiresRoot" class="pill warn">需要管理员权限</span>
                      <span v-if="step.optional" class="pill">可选</span>
                    </div>
                    <p v-if="step.note" class="muted small-note">{{ step.note }}</p>
                  </div>
                </div>
                <pre v-else class="package-commands"><code>{{ platformStatus.docker.install.commands.join('\n') }}</code></pre>
                <div class="package-actions">
                  <button class="secondary" @click="copyDockerGuideCommands">{{ copiedDockerGuide ? '已复制' : '复制 Docker 安装命令' }}</button>
                  <a class="secondary" :href="platformStatus.docker.install.url" target="_blank" rel="noreferrer">Docker 官方文档 ↗</a>
                  <button class="primary" @click="active = 'packages'">打开 Packages</button>
                </div>
              </details>
              <div class="support-table-wrap">
                <table class="support-table">
                  <thead><tr><th>能力</th><th>Linux</th><th>macOS</th><th>Windows</th></tr></thead>
                  <tbody>
                    <tr v-for="row in platformStatus.supportMatrix" :key="row.feature">
                      <td>{{ row.feature }}</td>
                      <td><span :class="['pill', row.linux === 'verified' ? 'succeeded' : row.linux === 'unsupported' ? 'failed' : 'warn']">{{ row.linux }}</span></td>
                      <td><span :class="['pill', row.macos === 'verified' ? 'succeeded' : row.macos === 'unsupported' ? 'failed' : 'warn']">{{ row.macos }}</span></td>
                      <td><span :class="['pill', row.windows === 'verified' ? 'succeeded' : row.windows === 'unsupported' ? 'failed' : 'warn']">{{ row.windows }}</span></td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <ul class="platform-notes">
                <li v-for="note in platformStatus.notes" :key="note">{{ note }}</li>
              </ul>
              <p class="muted small-note">
                支持矩阵与平台探测文档：<a href="https://github.com/pancong0711/she/blob/main/docs/PLATFORM-SUPPORT.md" target="_blank" rel="noreferrer">docs/PLATFORM-SUPPORT.md ↗</a>
              </p>
            </template>
          </div>

          <div class="card core-card">
            <p class="eyebrow">CORE RUNTIME</p>
            <h2>Core 安装、版本与更新</h2>
            <p v-if="coreError" class="error-text">{{ coreError }}</p>
            <p v-if="coreActionMessage" class="success-text">{{ coreActionMessage }}</p>
            <div v-if="coreStatus?.supervisor.external" class="alert environment-warning">
              <strong>检测到外部运行的 Core</strong>
              <p>当前 control socket 可达，但 core 不是由这个 companion 进程作为子进程启动的。停止/重启会先调用受认证的 admin shutdown；旧 core 不支持该接口时，会回退到 Linux /proc socket-owner 检测并发送 SIGTERM，然后由当前 companion 重新接管。</p>
            </div>
            <div v-if="coreStatus && coreStatus.installed.current === null" class="alert core-install-alert">
              <strong>Core 尚未安装</strong>
              <p>Companion 只是本地宿主。Tasks、Chat、control-plane 和 broker 需要 Core bundle；请使用本页顶部“版本与更新”安装。</p>
            </div>
            <div class="health-grid">
              <div><span>supervisor</span><b>{{ coreStatus?.supervisor.state ?? 'unknown' }}</b></div>
              <div><span>pid</span><b>{{ coreStatus?.supervisor.pid ?? '-' }}</b></div>
              <div><span>current</span><b>{{ coreStatus?.installed.current ?? 'not installed' }}</b></div>
              <div><span>previous</span><b>{{ coreStatus?.installed.previous ?? '-' }}</b></div>
              <div><span>control</span><b>{{ coreStatus?.controlPlane.reachable ? 'reachable' : 'offline' }}</b></div>
              <div><span>broker</span><b>{{ coreStatus?.broker.reachable ? 'reachable' : 'offline' }}</b></div>
              <div><span>last update</span><b>{{ coreStatus?.lastUpdate?.status ?? '-' }}</b></div>
            </div>
            <div class="job-actions">
              <button class="secondary" :disabled="coreActionRunning !== '' || coreStatus?.installed.current === null" @click="runCoreAction('start')">{{ coreActionRunning === 'start' ? 'Starting…' : '启动 core' }}</button>
              <button class="secondary" :disabled="coreActionRunning !== '' || coreStatus?.installed.current === null" @click="runCoreAction('stop')">{{ coreActionRunning === 'stop' ? 'Stopping…' : '停止 core' }}</button>
              <button class="secondary" :disabled="coreActionRunning !== '' || coreStatus?.installed.current === null" @click="runCoreAction('restart')">{{ coreActionRunning === 'restart' ? 'Restarting…' : '重启 core' }}</button>
            </div>
            <p class="muted small-note">Core 的版本检查、安装、更新和回滚按钮已统一到本页顶部“版本与更新”区域；这里只显示运行状态和生命周期操作。</p>
            <p class="muted small-note">
              更新流程会下载并校验 bundle，停止旧 core，切换 current，启动新 core，并做 health check；
              失败时自动尝试回滚到 previous。全过程日志显示在右侧面板。
              companion 自身不会由 core 更新替换；companion 升级必须使用新的 checksum-verified 安装器和 release。
            </p>
          </div>

          <div class="card console-card">
            <div class="console-head">
              <h2>实时安装/调试日志</h2>
              <span :class="['pill', jobRunning ? 'running' : jobWarnings.length > 0 ? 'warn' : job?.status ?? 'stopped']">
                {{ jobRunning ? `${jobKind} running` : jobWarnings.length > 0 ? `${job?.status ?? 'done'} · ${jobWarnings.length} warnings` : job?.status ?? 'idle' }}
              </span>
            </div>
            <p v-if="jobEvents.length === 0" class="muted">点击左侧按钮后，命令输出会实时显示在这里。</p>
            <pre v-else class="job-console"><code><div v-for="(event, index) in jobEvents" :key="index" :class="['job-line', event.type, event.type === 'check' ? event.status : '']">{{ jobEventText(event) }}</div></code></pre>
          </div>

          <div class="card wide-card policy-note">
            <h3>Root / sudo 策略</h3>
            <p>
              SHE companion 不执行 sudo，不申请 root，也不会自动安装需要特权的系统组件。
              “用户级环境准备”只会在当前用户目录安装 pnpm 等无需管理员权限的组件。
              如果环境检查提示 Docker/rootless Docker/系统依赖需要管理员权限，请由用户自己按官方说明完成；
              完成后再回到这里点击“环境检查”。
            </p>
            <p class="muted">
              SHE 自身、control plane、broker、agent 和 sandbox 数据都应在当前普通用户下运行。
              Docker 访问若依赖 docker 组，可能是 root-equivalent，SHE 会显示 warning，不把它伪装成 rootless 安全边界。
            </p>
          </div>

          <div class="card wide-card">
            <h3>当前限制</h3>
            <p class="muted">
              当前 PWA 可以触发已白名单化的本地检查、依赖安装、构建和测试，并实时显示日志。
              软件包目录、系统级安装/更新、启动/停止 systemd 服务与回滚将在 T6.4 继续接入。
            </p>
            <pre><code>{{ BROKER_COMMANDS.join('\n') }}</code></pre>
          </div>
        </div>
      </section>

      <section v-else-if="active === 'packages'" class="packages-page">
        <div v-if="companionOutdated" class="alert companion-outdated-alert">
          <strong>Packages 数据来自旧 companion，安装方法不可用</strong>
          <p>
            当前本地 companion：<b>{{ companion?.version ?? 'unknown' }}</b>，
            PWA 期望至少：<b>{{ COMPANION_MIN_VERSION }}</b>。
            Docker/Node 等卡片的安装命令需要新版 companion 的 <code>/api/packages</code> 返回 <code>install</code> 字段。
          </p>
          <p>
            优先在 Install & Doctor → 版本与更新中检查并安装 App Shell。稳定 launcher 会切换到新版本并回滚启动失败的新版本。
            只有在页面内更新不可用（例如首次从很旧的直接启动方式迁移）时，才需要停止旧 companion 后运行一次新版 <code>start.sh</code>。
          </p>
          <div class="package-actions">
            <button class="primary" @click="active = 'setup'">打开更新中心</button>
            <button class="secondary" :disabled="loading" @click="refresh">重新连接并刷新</button>
          </div>
        </div>
        <div v-if="packageError" class="alert">
          <strong>Package catalog 不可用</strong>
          <p>{{ packageError }}</p>
        </div>
        <div class="card">
          <div class="section-head">
            <div>
              <h2>软件包、运行时与依赖</h2>
              <p class="muted">
                依赖分为 SHE 托管组件、基础运行时、sandbox/agent 运行时。除已白名单化的 pnpm/core 操作外，
                下方命令只展示安装方法，由你本人确认后执行；SHE 不执行 sudo，不请求 root。
              </p>
            </div>
            <button class="secondary" :disabled="loading" @click="refresh">Refresh</button>
          </div>
          <div class="package-grid">
            <article v-for="item in packages" :key="item.id" :class="['package-card', { 'package-missing': ['missing', 'unsupported', 'not-installed'].includes(item.state) }]">
              <div class="sandbox-head">
                <div>
                  <strong>{{ item.name }}</strong>
                  <small>{{ item.kind }} · {{ item.requirement }} · {{ item.management }}</small>
                </div>
                <span :class="['pill', packageStateClass(item)]">{{ item.state }}</span>
              </div>
              <div class="sandbox-meta">
                <span>installed <b>{{ item.installedVersion ?? 'not detected' }}</b></span>
                <span v-if="item.previousVersion">previous <b>{{ item.previousVersion }}</b></span>
              </div>
              <p class="muted small-note">用于：{{ (item.requiredFor ?? []).join(' · ') || '—' }}</p>
              <p class="muted small-note">{{ item.note }}</p>
              <div class="package-install">
                <div class="package-install-head">
                  <strong>{{ packageInstall(item).title }}</strong>
                  <span class="pill">{{ packageInstall(item).mode }}</span>
                </div>
                <p class="muted small-note">{{ packageInstall(item).note }}</p>
                <label v-if="item.id === 'docker-runtime' && packageInstall(item).alternatives?.length" class="install-source-select">
                  Docker 安装源
                  <select v-model="selectedDockerSource">
                    <option v-for="source in dockerInstallSources(packageInstall(item))" :key="source.id" :value="source.id">{{ source.label }}</option>
                  </select>
                </label>
                <div v-if="displayInstallSteps(item).length" class="package-install-steps">
                  <div v-for="(step, index) in displayInstallSteps(item)" :key="`${item.id}-${index}`" class="package-install-step">
                    <div class="package-install-step-head">
                      <span class="step-number">{{ index + 1 }}</span>
                      <code>{{ step.command }}</code>
                    </div>
                    <p>{{ step.explanation }}</p>
                    <div class="install-step-badges">
                      <span v-if="step.requiresRoot" class="pill warn">需要管理员权限</span>
                      <span v-if="step.optional" class="pill">可选</span>
                    </div>
                    <p v-if="step.note" class="muted small-note">{{ step.note }}</p>
                  </div>
                </div>
                <pre v-else-if="packageInstall(item).commands.length > 0" class="package-commands"><code>{{ packageInstall(item).commands.join('\n') }}</code></pre>
                <div class="package-actions">
                  <button v-if="packageInstall(item).commands.length > 0" class="secondary" @click="copyPackageCommands(item)">
                    {{ copiedPackageId === item.id ? '已复制' : '复制安装命令' }}
                  </button>
                  <a v-if="packageInstall(item).url" class="secondary" :href="packageInstall(item).url" target="_blank" rel="noreferrer">官方文档 ↗</a>
                  <template v-if="item.management === 'launcher'">
                    <a class="secondary" href="./start.bat" download>Windows launcher</a>
                    <a class="secondary" href="./start.command" download>macOS launcher</a>
                    <a class="secondary" href="./start.sh" download>Linux launcher</a>
                  </template>
                  <button v-else-if="item.management === 'core-update' && coreStatus?.installed.current === null" class="primary" :disabled="jobRunning" @click="installCore">{{ jobRunning ? '安装中…' : '安装 Core' }}</button>
                  <button v-else-if="item.management === 'core-update'" class="primary" @click="active = 'setup'">打开 Core 更新</button>
                  <button v-else-if="item.management === 'bootstrap'" class="primary" :disabled="jobRunning" @click="runJob('bootstrap')">用户级准备 pnpm</button>
                </div>
                <p v-if="item.management === 'instructions-only'" class="muted small-note package-manual-note">
                  系统/运行时安装由你本人执行；SHE 只做检测和说明，不调用 sudo。
                </p>
              </div>
            </article>
          </div>
        </div>

        <div class="card sandbox-preferences-card">
          <div class="section-head">
            <div>
              <h2>Sandbox 镜像与默认资源</h2>
              <p class="muted">这里是 Packages 中的 sandbox runtime 配置入口。Agent Migration 新计划会使用这里的默认镜像、网络和资源配置。</p>
            </div>
            <span class="pill">{{ sandboxPreferences?.localImages.length ?? 0 }} local images</span>
          </div>
          <p v-if="sandboxPreferenceError" class="error-text">{{ sandboxPreferenceError }}</p>
          <p v-if="sandboxPreferenceMessage" class="success-text">{{ sandboxPreferenceMessage }}</p>
          <div v-if="sandboxPreferenceForm && sandboxPreferences" class="sandbox-preferences-form" @input="markSandboxPreferencesDirty" @change="markSandboxPreferencesDirty">
            <label>
              默认镜像预设
              <select v-model="sandboxPreferenceForm.defaultImage">
                <option v-for="preset in sandboxPreferences.catalog" :key="preset.id" :value="preset.image">
                  {{ preset.label }} — {{ preset.image }}
                </option>
                <option v-if="!sandboxPreferences.catalog.some(preset => preset.image === sandboxPreferenceForm?.defaultImage)" :value="sandboxPreferenceForm.defaultImage">
                  自定义：{{ sandboxPreferenceForm.defaultImage }}
                </option>
              </select>
            </label>
            <label>
              自定义镜像
              <input v-model="sandboxPreferenceForm.defaultImage" placeholder="node:24-bookworm 或 your-agent:1.0.0" />
            </label>
            <label>
              默认镜像源
              <select v-model="sandboxPreferenceForm.imageSource">
                <option v-for="source in sandboxImageSources" :key="source.id" :value="source.id">{{ source.label }}</option>
              </select>
            </label>
            <label>
              默认网络
              <select v-model="sandboxPreferenceForm.networkMode">
                <option value="egress">egress（访问模型/API）</option>
                <option value="none">none（离线）</option>
              </select>
            </label>
            <label>CPUs<input v-model.number="sandboxPreferenceForm.resources.cpus" type="number" min="0.1" max="64" step="0.1" /></label>
            <label>Memory MB<input v-model.number="sandboxPreferenceForm.resources.memoryMb" type="number" min="128" max="131072" /></label>
            <label>PIDs<input v-model.number="sandboxPreferenceForm.resources.pids" type="number" min="16" max="16384" /></label>
          </div>
          <p v-if="sandboxPreferences && sandboxPreferenceForm" class="muted small-note">
            实际镜像：<code>{{ resolvedPreferenceImage }}</code>。
            当前镜像{{ sandboxPreferences.localImages.includes(resolvedPreferenceImage) ? '已存在于本机' : '尚未在本机检测到' }}。
            拉取命令：<code>docker pull {{ resolvedPreferenceImage }}</code>
          </p>
          <p v-if="selectedPreferenceImageSource && selectedPreferenceImageSource.id !== 'official'" class="muted small-note">
            {{ selectedPreferenceImageSource.description }} 仅 Docker Hub 镜像会被重写。
          </p>
          <p v-if="sandboxPreferences" class="muted small-note">config: <code>{{ sandboxPreferences.path }}</code></p>
          <div class="job-actions">
            <p v-if="sandboxPreferencesDirty" class="warn-text">有未保存的 Sandbox 默认配置；页面自动刷新不会覆盖。</p>
            <button class="primary" :disabled="sandboxPreferenceSaving || sandboxPreferenceForm === null" @click="saveSandboxPreference">{{ sandboxPreferenceSaving ? '保存中…' : '保存 Sandbox 默认配置' }}</button>
            <button class="secondary" :disabled="loading" @click="refresh">刷新镜像列表</button>
          </div>
        </div>
      </section>

      <section v-else-if="active === 'gateway'">
        <GatewayPanel />
      </section>

      <section v-else-if="active === 'settings'" class="card settings-card">
        <h2>本地 companion</h2>
        <p class="muted">当前页面通过 companion 访问本机 SHE control plane 和 sandbox broker。</p>
        <label for="companion">Companion URL</label>
        <div class="connect-row">
          <input id="companion" v-model="companionUrl" placeholder="http://127.0.0.1:8787" />
          <button class="primary" :disabled="loading" @click="connectCompanion">保存并测试</button>
        </div>
        <div class="status-box">
          <span :class="['dot', companionOnline ? 'ok' : 'bad']"></span>
          <span>companion {{ companionOnline ? '已连接' : '未连接' }}</span>
          <span :class="['dot', online ? 'ok' : 'bad']"></span>
          <span>control {{ online ? '已连接' : '未连接' }}</span>
          <span :class="['dot', brokerOnline ? 'ok' : 'bad']"></span>
          <span>broker {{ brokerOnline ? '已连接' : '未连接' }}</span>
        </div>
        <p v-if="companionError" class="error-text">{{ companionError }}</p>
        <div class="companion-lifecycle">
          <div class="section-head">
            <div>
              <h2>Companion 版本与生命周期</h2>
              <p class="muted">关闭、重启和更新由本地 supervisor 管理；PWA 不会直接杀死或覆盖运行中的进程。</p>
            </div>
            <span :class="['pill', companion?.supervised ? 'succeeded' : 'warn']">
              {{ companion?.supervised ? 'supervised' : 'direct/dev mode' }}
            </span>
          </div>
          <div class="health-grid">
            <div><span>PWA build</span><b>{{ PWA_BUILD_VERSION }}</b></div>
            <div><span>companion current</span><b>{{ companion?.version ?? 'offline' }}</b></div>
            <div><span>minimum</span><b>{{ COMPANION_MIN_VERSION }}</b></div>
            <div><span>install root</span><b><code>{{ companion?.installRoot ?? '-' }}</code></b></div>
            <div><span>supervised</span><b>{{ companion?.supervised ? 'yes' : 'no' }}</b></div>
            <div><span>source checkout</span><b>{{ companion?.sourceCheckout === true ? 'yes' : companion?.sourceCheckout === false ? 'no (installed bundle)' : 'unknown' }}</b></div>
            <div><span>launcher</span><b>{{ companion?.launcherVersion ?? '-' }} · {{ companion?.launcherInstalled ? 'installed' : 'legacy supervisor' }}</b></div>
          </div>
          <p v-if="!companion?.supervised" class="warn-text">
            当前 companion 不是由稳定 launcher/supervisor 启动，页面内重启和更新不可用。
            运行一次最新启动脚本安装 stable launcher，之后即可在页面内更新；日常升级不需要重新下载启动脚本。
          </p>
          <div class="job-actions">
            <button class="secondary" :disabled="companionActionRunning !== '' || !companion?.supervised" @click="restartCompanionFromPage">
              {{ companionActionRunning === 'restart' ? '重启中…' : '重启 companion' }}
            </button>
            <button class="secondary" :disabled="companionActionRunning !== '' || !companion?.supervised" @click="shutdownCompanionFromPage">
              {{ companionActionRunning === 'shutdown' ? '停止中…' : '停止 companion' }}
            </button>
            <button class="secondary" @click="active = 'setup'">打开更新中心</button>
          </div>

          <div class="autostart-block">
            <div class="section-head">
              <div>
                <h3>SHE_HOME 布局</h3>
                <p class="muted small-note">新安装统一使用 SHE_HOME；旧 companion/config/state 可安全复制迁移，旧目录不会被删除。</p>
              </div>
            </div>
            <div class="job-actions">
              <button class="secondary" :disabled="homeMigrationBusy || homeRelocationBusy" @click="refreshHomeStatus">刷新 SHE_HOME 状态</button>
              <button
                v-if="homeStatus?.migration.some(item => item.needed)"
                class="primary"
                :disabled="homeMigrationBusy || homeRelocationBusy"
                @click="migrateHomeLayout"
              >{{ homeMigrationBusy ? '迁移中…' : '复制旧目录到 SHE_HOME' }}</button>
            </div>
            <div class="gateway-form">
              <label>
                新的 SHE_HOME（绝对路径；目标必须不存在或为空）
                <input v-model="homeRelocationTarget" placeholder="/home/me/Applications/SHE" />
              </label>
            </div>
            <div class="job-actions">
              <button class="primary" :disabled="homeRelocationBusy" @click="relocateHomeLayout">
                {{ homeRelocationBusy ? '复制并重启中…' : '更改 SHE_HOME 并自动迁移' }}
              </button>
            </div>
            <p class="muted small-note">迁移会先停止 Core，复制 app/core/config/state/workspaces/sandboxes 等持久数据，不复制 run/staging；旧目录不会自动删除。</p>
            <p v-if="homeMigrationError" class="error-text">{{ homeMigrationError }}</p>
            <div v-if="homeStatus" class="health-grid">
              <div><span>SHE_HOME</span><b><code>{{ homeStatus.sheHome }}</code></b></div>
              <div v-for="item in homeStatus.migration" :key="item.name">
                <span>{{ item.name }}</span>
                <b>{{ item.needed ? `${item.from} → ${item.to}` : item.targetExists ? 'unified target exists' : 'no legacy source' }}</b>
              </div>
            </div>
            <div v-if="homeMigrationReport" class="health-grid">
              <div><span>copied</span><b>{{ homeMigrationReport.copied.map(item => item.name).join(', ') || '-' }}</b></div>
              <div><span>skipped</span><b>{{ homeMigrationReport.skipped.map(item => item.name).join(', ') || '-' }}</b></div>
            </div>
            <div v-if="homeRelocationReport" class="health-grid">
              <div><span>relocated</span><b><code>{{ homeRelocationReport.from }} → {{ homeRelocationReport.to }}</code></b></div>
              <div><span>pointer</span><b><code>{{ homeRelocationReport.pointerPath }}</code></b></div>
            </div>
          </div>

          <div class="autostart-block">
            <div class="section-head">
              <div>
                <h3>登录自启动</h3>
                <p class="muted small-note">用户级自启动，不安装系统服务，不请求 root。Linux 使用 systemd --user 或 XDG autostart；macOS 使用 LaunchAgent；Windows 使用 Startup 文件夹。</p>
              </div>
              <span :class="['pill', autostart?.enabled ? 'succeeded' : 'warn']">{{ autostart?.enabled ? 'enabled' : 'disabled' }}</span>
            </div>
            <div v-if="autostart" class="health-grid">
              <div><span>mode</span><b>{{ autostart.mode }}</b></div>
              <div><span>path</span><b><code>{{ autostart.path ?? '-' }}</code></b></div>
              <div><span>note</span><b>{{ autostart.note }}</b></div>
            </div>
            <p v-if="autostartError" class="error-text">{{ autostartError }}</p>
            <div class="job-actions">
              <button v-if="!autostart?.enabled" class="primary" :disabled="autostartBusy || !companion?.supervised" @click="toggleAutostart(true)">{{ autostartBusy ? '启用中…' : '启用登录自启动' }}</button>
              <button v-else class="secondary" :disabled="autostartBusy || !companion?.supervised" @click="toggleAutostart(false)">{{ autostartBusy ? '关闭中…' : '关闭登录自启动' }}</button>
              <button class="secondary" :disabled="loading" @click="refresh">刷新状态</button>
            </div>
            <p class="muted small-note">Linux 的 systemd --user 通常随桌面登录启动；如果需要在未登录时启动，需要管理员配置 linger，SHE 不会代你执行。</p>
          </div>
        </div>
        <p class="muted">
          普通用户应优先直接打开 <code>http://127.0.0.1:8787</code>，同源模式无需额外配置 CORS。
        </p>

        <div class="worker-settings">
          <h2>Agent Worker / OpenCode</h2>
          <p class="muted">
            worker 是 core 内的任务执行循环，不是 sandbox。启用 worker 表示 core 会从队列 claim 任务，
            然后调用这里配置的外部 OpenCode HTTP 服务；任务实际使用的 workspace 是下面的 Workspace path。
            sandbox 与 worker 目前还没有自动绑定。这里只保存 OpenCode 凭据文件路径，不保存密码内容；修改后需要重启 core。
          </p>
          <div class="container-setting-explain">
            <p><b>启用 worker 意味着什么</b>：关闭时任务仍可提交并排队，但不会执行；启用后 core 启动 worker loop，按 poll interval 拉取 queued 任务。</p>
            <p><b>不在 sandbox 里</b>：当前 worker 和 OpenCode 服务都运行在宿主用户空间。Sandbox 页面创建的是独立执行环境，暂未成为 worker 的 runtime。</p>
            <p><b>快速验证</b>：保存并重启 core 后，打开 Chat 发一个只读验证任务（例如输出 cwd 和 `worker-ok`），观察 agent 事件与最终 report。</p>
            <p><b>状态</b>：当前 worker {{ health?.worker?.enabled ? health.worker.state : 'disabled' }}<span v-if="health?.worker?.lastError">；last error: {{ health.worker.lastError }}</span></p>
          </div>
          <div v-if="workerConfigResponse?.detectedOpenCode" class="opencode-detection">
            <div class="section-head">
              <div>
                <h3>检测到的本机 OpenCode 服务</h3>
                <p class="muted small-note">
                  读取 OpenCode `--service` 写出的 state 文件；只显示 URL、路径和 health，不显示密码。
                </p>
              </div>
              <span :class="['pill', workerConfigResponse.detectedOpenCode.health.ok ? 'succeeded' : workerConfigResponse.detectedOpenCode.detected ? 'warn' : 'failed']">
                {{ workerConfigResponse.detectedOpenCode.health.ok ? 'healthy' : workerConfigResponse.detectedOpenCode.detected ? 'detected / unhealthy' : 'not found' }}
              </span>
            </div>
            <div class="health-grid">
              <div><span>url</span><b>{{ workerConfigResponse.detectedOpenCode.url }}</b></div>
              <div><span>source</span><b>{{ workerConfigResponse.detectedOpenCode.source }}</b></div>
              <div><span>state file</span><b><code>{{ workerConfigResponse.detectedOpenCode.stateFile }}</code></b></div>
              <div><span>credential file</span><b><code>{{ workerConfigResponse.detectedOpenCode.credentialFile }}</code>（只显示路径）</b></div>
              <div><span>health</span><b :class="workerConfigResponse.detectedOpenCode.health.ok ? 'success-text' : 'error-text'">{{ workerConfigResponse.detectedOpenCode.health.ok ? (workerConfigResponse.detectedOpenCode.health.version ?? 'ok') : (workerConfigResponse.detectedOpenCode.health.detail ?? 'unavailable') }}</b></div>
            </div>
            <div class="settings-grid" v-if="workerConfigResponse.detectedOpenCode.models.length > 0">
              <label>
                检测到的模型（可直接用于快速验证）
                <select v-model="detectedModelKey">
                  <option value="">选择模型…</option>
                  <option v-for="model in workerConfigResponse.detectedOpenCode.models" :key="`${model.providerID}/${model.modelID}`" :value="`${model.providerID}/${model.modelID}`">
                    {{ model.name ?? model.modelID }} — {{ model.providerID }}/{{ model.modelID }}{{ model.name?.toLowerCase().includes('free') ? '（免费）' : '' }}
                  </option>
                </select>
              </label>
              <div class="job-actions">
                <button class="secondary" :disabled="detectedModelKey === '' || workerConfig === null" @click="useDetectedModel">使用此模型</button>
              </div>
            </div>
            <div class="job-actions">
              <button class="secondary" :disabled="!workerConfigResponse.detectedOpenCode.detected || workerConfig === null" @click="useDetectedOpenCode">使用检测到的服务</button>
              <button class="secondary" :disabled="loading" @click="redetectOpenCode">重新检测</button>
            </div>
            <p class="muted small-note">检测时间：{{ relativeTime(workerConfigResponse.detectedOpenCode.checkedAt) }}；检测到 {{ workerConfigResponse.detectedOpenCode.models.length }} 个模型。</p>
            <p class="muted small-note">
              如果这里显示 `49374`，而当前配置仍是 `49375`，任务会送到错误端口或错误认证。
              使用检测值后点击“保存并重启 core”。
            </p>
          </div>
          <p v-if="workerConfigError" class="error-text">{{ workerConfigError }}</p>
          <p v-if="workerConfigMessage" class="success-text">{{ workerConfigMessage }}</p>
          <p v-if="workerConfigDirty" class="warn-text">有未保存的 worker 配置；页面自动刷新不会覆盖正在编辑的内容。</p>
          <div v-if="workerConfig" class="settings-grid" @input="markWorkerDirty" @change="markWorkerDirty">
            <label class="check-row"><input v-model="workerConfig.enabled" type="checkbox" /> 启用 worker</label>
            <label>OpenCode URL<input v-model="workerConfig.opencodeUrl" placeholder="http://127.0.0.1:49375" /></label>
            <label>OpenCode username<input v-model="workerConfig.opencodeUsername" /></label>
            <label>Password file（只保存路径）<input v-model="workerConfig.opencodePasswordFile" placeholder="/home/user/.config/opencode/service.json" /></label>
            <label>Workspace path<input v-model="workerConfig.workspacePath" placeholder="/home/user/projects/my-workspace" /></label>
            <label>Model provider<input v-model="workerConfig.model!.providerId" placeholder="opencode-go" /></label>
            <label>Model ID<input v-model="workerConfig.model!.modelId" placeholder="deepseek-v4.1-flash" /></label>
            <label>Model variant<input v-model="workerConfig.model!.variant" placeholder="high（可选）" /></label>
            <label>Poll interval (ms)<input v-model.number="workerConfig.pollIntervalMs" type="number" min="100" /></label>
            <label>Lease TTL (ms)<input v-model.number="workerConfig.leaseTtlMs" type="number" min="1000" /></label>
            <label>Worker concurrency<input v-model.number="workerConfig.concurrency" type="number" min="1" max="32" /></label>
          </div>
          <p class="muted small-note">concurrency 是并行 claim loop 数量；同一 AgentSession 仍被 lane 强制串行，不同 session 可按 Topic 的 per-session 策略并行。</p>
          <p v-if="workerConfigResponse?.path" class="muted small-note">config file: {{ workerConfigResponse.path }}</p>
          <div class="job-actions">
            <button class="secondary" :disabled="workerConfigSaving || workerConfig === null" @click="saveWorker(false)">保存</button>
            <button class="primary" :disabled="workerConfigSaving || workerConfig === null || coreStatus?.installed.current === null" @click="saveWorker(true)">保存并重启 core</button>
            <button class="secondary" :disabled="health?.worker?.enabled !== true" @click="openWorkerVerification">打开 Chat 快速验证</button>
          </div>
        </div>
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

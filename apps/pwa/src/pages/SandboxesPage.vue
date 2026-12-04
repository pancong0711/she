<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type {
  SandboxAgentImagePin,
  SandboxBrokerHealth,
  SandboxDiagnosticsView,
  SandboxImageSource,
  SandboxPreferences,
  SandboxPreferencesResponse,
  SandboxSpec,
  SandboxModelProxyAuditEventView,
  SandboxLogView,
  SandboxModelProxyHealthView,
  SandboxStats,
  SandboxView,
  HostCredentialMetadata,
  WorkspaceAuthorization,
} from '../api'
import {
  BROKER_COMMANDS,
  checkSandboxAgentImage,
  checkSandboxModelProxyHealth,
  convertSandboxToModelProxy,
  createSandbox,
  destroySandbox,
  execSandbox,
  loadHostCredentials,
  loadSandboxAgentRecipes,
  loadSandboxDiagnostics,
  loadSandboxModelProxyAudit,
  loadSandboxPreferences,
  loadSandboxLogs,
  loadSandboxes,
  loadSandboxStats,
  loadWorkspaces,
  pullSandboxImage,
  recordSandboxAgentInstall,
  recreateSandbox,
  repairSandbox,
  resolveSandboxAgentVersion,
  resolveSandboxImage,
  restartSandbox,
  rotateSandboxModelProxy,
  startJob,
  startSandbox,
  stopSandbox,
  streamJobEvents,
  type JobEvent,
  type SandboxAgentRecipe,
  type SandboxAgentVersionResolution,
} from '../api'
import {
  SANDBOX_RECIPE_PLACEHOLDER,
  sandboxBootstrapPollAttempts,
  sandboxCommandForCreate,
} from '../sandbox'
import { formatBytes, relativeTime } from '../format'
import SandboxToolsPanel from '../components/SandboxToolsPanel.vue'

const emit = defineEmits<{
  openChatAgent: [agentId: string]
  openSetup: []
  openModelAccess: []
}>()

const sandboxes = ref<readonly SandboxView[]>([])
const brokerHealth = ref<SandboxBrokerHealth | null>(null)
const brokerOnline = computed(() => brokerHealth.value?.status === 'ok')
const sandboxStats = ref<Record<string, SandboxStats>>({})
const sandboxError = ref('')
const refreshing = ref(false)
const sandboxCreateOpen = ref(false)
const sandboxLifecycleBusy = ref('')
const sandboxDeleteTarget = ref('')
const sandboxDeletePurge = ref(false)
const sandboxCreating = ref(false)
const sandboxCreateError = ref('')
const sandboxConvertTarget = ref('')
const sandboxConverting = ref(false)
const sandboxConvertError = ref('')
const sandboxRecreateTarget = ref('')
const sandboxRecreating = ref(false)
const sandboxRecreateError = ref('')
const sandboxRecreateDraft = ref({ image: '', expectedBinary: '', expectedImageId: '' })
const sandboxConvertDraft = ref({
  credentialId: '',
  upstreamPreset: 'openai',
  upstream: 'https://api.openai.com/v1',
  headers: [{ name: '', value: '' }],
  models: '',
  maxRequests: 1000,
  maxTotalTokens: 0,
  maxEstimatedCostUsd: 0,
  autoConfigureAgent: true,
  expectedBinary: '',
})
const sandboxPullStage = ref('')
const sandboxPullLines = ref<string[]>([])
const sandboxPullElapsedSeconds = ref(0)
const sandboxBootstrapStates = ref<Record<string, { state: 'installing' | 'verified' | 'failed'; message: string; startedAt: number }>>({})
const sandboxModelProxyHealth = ref<Record<string, SandboxModelProxyHealthView>>({})
const sandboxModelProxyAudit = ref<Record<string, readonly SandboxModelProxyAuditEventView[]>>({})
const sandboxModelProxyAuditOpen = ref<Record<string, boolean>>({})
const sandboxLogs = ref<Record<string, SandboxLogView>>({})
const sandboxLogsOpen = ref<Record<string, boolean>>({})
const sandboxDiagnostics = ref<Record<string, SandboxDiagnosticsView>>({})
const sandboxDiagnosticsOpen = ref<Record<string, boolean>>({})
const loadingSandboxDiagnostics = ref('')
const repairingSandbox = ref('')
const sandboxRepairActions = ref<Record<string, readonly string[]>>({})
const loadingSandboxLogs = ref('')
const loadingModelProxyAudit = ref('')
const loadingStats = ref('')
let modelProxyHealthTimer: ReturnType<typeof setInterval> | undefined
const sandboxRecipeCopied = ref(false)
const agentImageBuilding = ref(false)
const agentImageBuildMessage = ref('')
const agentImageBuildLines = ref<string[]>([])
const agentImageCheckMessage = ref('')
const agentImageChecking = ref(false)
let sandboxPullTimer: ReturnType<typeof setInterval> | undefined

const sandboxDraft = ref({
  name: `sbx-${crypto.randomUUID().slice(0, 8)}`,
  agentRole: 'worker',
  agentId: 'opencode',
  image: 'node:24-bookworm',
  imageSource: 'official',
  networkMode: 'egress',
  cpus: 2,
  memoryMb: 4096,
  pids: 1024,
  command: 'sleep infinity',
  workspaceAuthorizationId: '',
  modelProxyCredentialId: '',
  modelProxyCredentialIds: [] as string[],
  modelProxyUpstream: 'https://api.openai.com/v1',
  modelProxyUpstreamPreset: 'openai',
  modelProxyHeaders: [{ name: '', value: '' }],
  modelProxyModels: '',
  modelProxyAllowedPaths: '/v1/',
  modelProxyMaxRequests: 1000,
  modelProxyMaxTotalTokens: 0,
  modelProxyMaxEstimatedCostUsd: 0,
  modelProxyAutoConfigureAgent: true,
  agentPreinstalled: false,
})

const sandboxPreferences = ref<SandboxPreferencesResponse | null>(null)
const sandboxWorkspaceOptions = ref<readonly WorkspaceAuthorization[]>([])
const sandboxWorkspaceOptionsError = ref('')
const sandboxHostCredentials = ref<readonly HostCredentialMetadata[]>([])
const sandboxModelProxyCredentialError = ref('')
const sandboxAgentRecipes = ref<readonly SandboxAgentRecipe[]>([])
const sandboxAgentRecipeError = ref('')
const sandboxAgentRecipeId = ref('')
const sandboxAgentVersion = ref('')
const sandboxAgentVersionResolution = ref<SandboxAgentVersionResolution | null>(null)
const sandboxAgentVersionChecking = ref(false)
const selectedSandboxAgentRecipe = computed(() => sandboxAgentRecipes.value.find(item => item.id === sandboxAgentRecipeId.value))
const selectedSandboxModelProxyCredential = computed(() =>
  sandboxHostCredentials.value.find(item => item.id === sandboxDraft.value.modelProxyCredentialId))
const selectedSandboxModelProxyCredentials = computed(() =>
  sandboxDraft.value.modelProxyCredentialIds
    .map(id => sandboxHostCredentials.value.find(item => item.id === id))
    .filter((item): item is NonNullable<typeof item> => item !== undefined))
const selectedSandboxConvertCredential = computed(() =>
  sandboxHostCredentials.value.find(item => item.id === sandboxConvertDraft.value.credentialId))

const MODEL_PROXY_UPSTREAM_OPTIONS = [
  { id: 'opencode-go', label: 'OpenCode Go（需要 x-opencode-session）', url: 'https://opencode.ai/inference/go/openai/v1' },
  { id: 'opencode', label: 'OpenCode Zen', url: 'https://opencode.ai/zen/v1' },
  { id: 'deepseek', label: 'DeepSeek', url: 'https://api.deepseek.com/v1' },
  { id: 'aliyun', label: '阿里云 DashScope（OpenAI compatible）', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { id: 'zhipu', label: '智谱 GLM', url: 'https://open.bigmodel.cn/api/paas/v4' },
  { id: 'kimi', label: 'Kimi / Moonshot', url: 'https://api.moonshot.cn/v1' },
  { id: 'openai', label: 'OpenAI', url: 'https://api.openai.com/v1' },
  { id: 'custom', label: '自定义（手动输入）', url: '' },
] as const

const MODEL_PROXY_CREDENTIAL_PRESETS: Readonly<Record<string, string>> = {
  'opencode-go': 'opencode-go',
  opencode: 'opencode',
  deepseek: 'deepseek',
  aliyun: 'aliyun',
  dashscope: 'aliyun',
  zhipu: 'zhipu',
  bigmodel: 'zhipu',
  kimi: 'kimi',
  moonshot: 'kimi',
  openai: 'openai',
}

function ensureOpenCodeGoSessionHeader(): void {
  const headers = [...sandboxDraft.value.modelProxyHeaders]
  const existing = headers.find(header => header.name.trim().toLowerCase() === 'x-opencode-session' && header.value.trim() !== '')
  if (existing !== undefined) return
  const empty = headers.find(header => header.name.trim() === '' && header.value.trim() === '')
  const next = { name: 'x-opencode-session', value: crypto.randomUUID() }
  if (empty === undefined) headers.push(next)
  else Object.assign(empty, next)
  sandboxDraft.value = { ...sandboxDraft.value, modelProxyHeaders: headers }
}

function addModelProxyHeader(): void {
  sandboxDraft.value = {
    ...sandboxDraft.value,
    modelProxyHeaders: [...sandboxDraft.value.modelProxyHeaders, { name: '', value: '' }],
  }
}

function removeModelProxyHeader(index: number): void {
  sandboxDraft.value = {
    ...sandboxDraft.value,
    modelProxyHeaders: sandboxDraft.value.modelProxyHeaders.filter((_header, itemIndex) => itemIndex !== index),
  }
}

function applyModelProxyCredentialPreset(): void {
  const credential = selectedSandboxModelProxyCredential.value
  const presetId = credential === undefined ? undefined : MODEL_PROXY_CREDENTIAL_PRESETS[credential.provider.toLowerCase()]
  const preset = MODEL_PROXY_UPSTREAM_OPTIONS.find(option => option.id === presetId)
  if (preset === undefined) return
  sandboxDraft.value = {
    ...sandboxDraft.value,
    modelProxyUpstreamPreset: preset.id,
    ...(preset.url === '' ? {} : { modelProxyUpstream: preset.url }),
  }
  if (preset.id === 'opencode-go') ensureOpenCodeGoSessionHeader()
}

function applyModelProxyUpstreamPreset(): void {
  const preset = MODEL_PROXY_UPSTREAM_OPTIONS.find(option => option.id === sandboxDraft.value.modelProxyUpstreamPreset)
  if (preset === undefined || preset.url === '') return
  sandboxDraft.value = { ...sandboxDraft.value, modelProxyUpstream: preset.url }
  if (preset.id === 'opencode-go') ensureOpenCodeGoSessionHeader()
}

function markModelProxyUpstreamCustom(): void {
  sandboxDraft.value = { ...sandboxDraft.value, modelProxyUpstreamPreset: 'custom' }
}

function ensureConvertOpenCodeGoSessionHeader(): void {
  const headers = [...sandboxConvertDraft.value.headers]
  const existing = headers.find(header => header.name.trim().toLowerCase() === 'x-opencode-session' && header.value.trim() !== '')
  if (existing !== undefined) return
  const empty = headers.find(header => header.name.trim() === '' && header.value.trim() === '')
  const next = { name: 'x-opencode-session', value: crypto.randomUUID() }
  if (empty === undefined) headers.push(next)
  else Object.assign(empty, next)
  sandboxConvertDraft.value = { ...sandboxConvertDraft.value, headers }
}

function applyConvertModelProxyCredentialPreset(): void {
  const credential = selectedSandboxConvertCredential.value
  const presetId = credential === undefined ? undefined : MODEL_PROXY_CREDENTIAL_PRESETS[credential.provider.toLowerCase()]
  const preset = MODEL_PROXY_UPSTREAM_OPTIONS.find(option => option.id === presetId)
  if (preset === undefined) return
  sandboxConvertDraft.value = {
    ...sandboxConvertDraft.value,
    upstreamPreset: preset.id,
    ...(preset.url === '' ? {} : { upstream: preset.url }),
  }
  if (preset.id === 'opencode-go') ensureConvertOpenCodeGoSessionHeader()
}

function applyConvertModelProxyUpstreamPreset(): void {
  const preset = MODEL_PROXY_UPSTREAM_OPTIONS.find(option => option.id === sandboxConvertDraft.value.upstreamPreset)
  if (preset === undefined || preset.url === '') return
  sandboxConvertDraft.value = { ...sandboxConvertDraft.value, upstream: preset.url }
  if (preset.id === 'opencode-go') ensureConvertOpenCodeGoSessionHeader()
}

function addConvertModelProxyHeader(): void {
  sandboxConvertDraft.value = {
    ...sandboxConvertDraft.value,
    headers: [...sandboxConvertDraft.value.headers, { name: '', value: '' }],
  }
}

function removeConvertModelProxyHeader(index: number): void {
  sandboxConvertDraft.value = {
    ...sandboxConvertDraft.value,
    headers: sandboxConvertDraft.value.headers.filter((_header, itemIndex) => itemIndex !== index),
  }
}

function openSandboxConvert(sandbox: SandboxView): void {
  if (sandbox.status === 'running') {
    sandboxError.value = '请先 Stop sandbox，再执行 model-proxy 转换。'
    return
  }
  const recipe = sandboxAgentRecipes.value.find(item => item.id === sandbox.agentId)
  sandboxConvertTarget.value = sandbox.name
  sandboxConvertError.value = ''
  sandboxConvertDraft.value = {
    credentialId: sandboxHostCredentials.value[0]?.id ?? '',
    upstreamPreset: 'openai',
    upstream: 'https://api.openai.com/v1',
    headers: [{ name: '', value: '' }],
    models: '',
    maxRequests: 1000,
    maxTotalTokens: 0,
    maxEstimatedCostUsd: 0,
    autoConfigureAgent: true,
    expectedBinary: recipe?.binary ?? '',
  }
}

function buildConvertModelProxySpec(): NonNullable<SandboxSpec['modelProxy']> {
  const form = sandboxConvertDraft.value
  const credential = selectedSandboxConvertCredential.value
  if (credential === undefined) throw new Error('转换必须选择一个宿主 credential。请先在 Model Access 页面保存 API key。')
  const routeMetadata = credential.modelRoute
  const upstream = (routeMetadata?.baseUrl ?? form.upstream).trim()
  if (!/^https?:\/\//.test(upstream)) throw new Error('model-proxy upstream 必须是 http(s) URL。')
  const routeModels = routeMetadata?.allowedModels?.length
    ? [...routeMetadata.allowedModels]
    : (routeMetadata?.models ?? []).map(model => model.id)
  const models = routeModels.length > 0
    ? routeModels
    : form.models.split(',').map(value => value.trim()).filter(value => value !== '')
  const maxRequests = Number(form.maxRequests)
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 0) throw new Error('model-proxy max requests 必须是非负整数（0 表示不限制）。')
  const maxTotalTokens = Number(form.maxTotalTokens)
  if (!Number.isSafeInteger(maxTotalTokens) || maxTotalTokens < 0) throw new Error('model-proxy max total tokens 必须是非负整数。')
  const maxEstimatedCostUsd = Number(form.maxEstimatedCostUsd)
  if (!Number.isFinite(maxEstimatedCostUsd) || maxEstimatedCostUsd < 0) throw new Error('model-proxy max estimated cost USD 必须是非负数。')
  const upstreamHeaders: Record<string, string> = { ...(routeMetadata?.upstreamHeaders ?? {}) }
  for (const header of form.headers) {
    const name = header.name.trim().toLowerCase()
    const value = header.value.trim()
    if (name === '' && value === '') continue
    if (name === '' || value === '') throw new Error('model-proxy 请求头必须同时填写名称和值。')
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]{1,128}$/.test(name)) throw new Error(`model-proxy 请求头名称不合法：${header.name}`)
    if (['authorization', 'host', 'content-length', 'transfer-encoding', 'connection', 'cookie', 'set-cookie', 'te', 'trailer', 'upgrade'].includes(name) || name.startsWith('proxy-')) {
      throw new Error(`model-proxy 不允许覆盖请求头：${name}`)
    }
    if (value.length > 1_024 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`model-proxy 请求头值不合法：${name}`)
    if (upstreamHeaders[name] !== undefined) throw new Error(`model-proxy 请求头重复：${name}`)
    upstreamHeaders[name] = value
  }
  if (form.upstreamPreset === 'opencode-go' && upstreamHeaders['x-opencode-session'] === undefined) {
    throw new Error('OpenCode Go 预设需要 x-opencode-session 请求头。请填写 session id 或重新选择预设自动生成。')
  }
  if (form.autoConfigureAgent && models.length === 0) {
    throw new Error('自动配置 Agent provider 需要至少一个 allowed model。')
  }
  return {
    provider: credential.provider,
    credentialId: credential.id,
    upstreamBaseUrl: upstream,
    routes: [{
      id: credential.id,
      provider: credential.provider,
      credentialId: credential.id,
      upstreamBaseUrl: upstream,
      ...(models.length === 0 ? {} : { allowedModels: models }),
      ...((routeMetadata?.models?.length ?? 0) === 0 ? {} : { models: routeMetadata!.models!.filter(model => models.includes(model.id)) }),
      ...(Object.keys(upstreamHeaders).length === 0 ? {} : { upstreamHeaders }),
    }],
    defaultRouteId: credential.id,
    ...(models[0] === undefined ? {} : { defaultModelId: models[0] }),
    ...(models.length === 0 ? {} : { allowedModels: models }),
    ...(Object.keys(upstreamHeaders).length === 0 ? {} : { upstreamHeaders }),
    ...(maxRequests === 0 ? {} : { maxRequests }),
    ...(maxTotalTokens === 0 ? {} : { maxTotalTokens }),
    ...(maxEstimatedCostUsd === 0 ? {} : { maxEstimatedCostUsd }),
    autoConfigureAgent: form.autoConfigureAgent,
  }
}

async function confirmSandboxConvert(sandbox: SandboxView): Promise<void> {
  if (sandboxLifecycleBusy.value !== '' || sandboxConverting.value) return
  sandboxConvertError.value = ''
  let modelProxy: NonNullable<SandboxSpec['modelProxy']>
  try {
    modelProxy = buildConvertModelProxySpec()
  } catch (cause) {
    sandboxConvertError.value = cause instanceof Error ? cause.message : String(cause)
    return
  }
  const warning = `将停止并替换 ${sandbox.name} 的容器和网络为 model-proxy internal network？home/cache/workspace/inbox/outbox 会保留，旧 egress 容器删除；失败时会尝试恢复旧容器。`
  if (!window.confirm(warning)) return
  sandboxConverting.value = true
  sandboxLifecycleBusy.value = `convert:${sandbox.name}`
  try {
    const expectedBinary = sandboxConvertDraft.value.expectedBinary.trim()
    await convertSandboxToModelProxy(sandbox.name, {
      modelProxy,
      ...(expectedBinary === '' ? {} : { expectedBinary }),
    })
    sandboxConvertTarget.value = ''
    await refresh()
    await Promise.allSettled([checkModelProxyHealth(sandbox)])
  } catch (cause) {
    sandboxConvertError.value = cause instanceof Error ? cause.message : String(cause)
    await refresh()
  } finally {
    sandboxConverting.value = false
    sandboxLifecycleBusy.value = ''
  }
}
function openSandboxRecreate(sandbox: SandboxView): void {
  if (sandbox.status === 'running') {
    sandboxError.value = '请先 Stop sandbox，再重建容器。'
    return
  }
  const recipe = sandboxAgentRecipes.value.find(item => item.id === sandbox.agentId)
  sandboxRecreateTarget.value = sandbox.name
  sandboxRecreateError.value = ''
  sandboxRecreateDraft.value = {
    image: sandbox.image ?? '',
    expectedBinary: recipe?.binary ?? '',
    expectedImageId: '',
  }
}

async function confirmSandboxRecreate(sandbox: SandboxView): Promise<void> {
  if (sandboxLifecycleBusy.value !== '' || sandboxRecreating.value) return
  const image = sandboxRecreateDraft.value.image.trim()
  if (image === '') {
    sandboxRecreateError.value = '镜像不能为空。'
    return
  }
  const warning = `用当前镜像 ${image} 重建 ${sandbox.name} 的容器？home/cache/workspace、capability、credential 分配都会保留；旧容器会先改名保留，失败时自动回滚。`
  if (!window.confirm(warning)) return
  sandboxRecreating.value = true
  sandboxLifecycleBusy.value = `recreate:${sandbox.name}`
  sandboxRecreateError.value = ''
  try {
    const expectedBinary = sandboxRecreateDraft.value.expectedBinary.trim()
    const expectedImageId = sandboxRecreateDraft.value.expectedImageId.trim()
    if (expectedImageId !== '' && !/^sha256:[a-f0-9]{64}$/.test(expectedImageId)) {
      throw new Error('固定 image ID 必须匹配 sha256:<64 lowercase hex>。')
    }
    await recreateSandbox(sandbox.name, {
      image,
      ...(expectedBinary === '' ? {} : { expectedBinary }),
      ...(expectedImageId === '' ? {} : {
        agentImage: {
          expectedImageId,
          ...(sandbox.agentImage?.imageDigest === undefined || sandbox.agentImage.imageId !== expectedImageId
            ? {}
            : { expectedImageDigest: sandbox.agentImage.imageDigest }),
          ...(sandbox.agentImage?.agentId === undefined ? {} : { expectedAgentId: sandbox.agentImage.agentId }),
          ...(sandbox.agentImage?.agentVersion === undefined ? {} : { expectedVersion: sandbox.agentImage.agentVersion }),
        } satisfies SandboxAgentImagePin,
      }),
    })
    sandboxRecreateTarget.value = ''
    await refresh()
    await loadCreateContext()
  } catch (cause) {
    sandboxRecreateError.value = cause instanceof Error ? cause.message : String(cause)
    await refresh()
  } finally {
    sandboxRecreating.value = false
    sandboxLifecycleBusy.value = ''
  }
}

let sandboxImageSourceInitialized = false

const sandboxImageSources = computed<readonly SandboxImageSource[]>(() => sandboxPreferences.value?.imageSources ?? [{
  id: 'official',
  label: 'Docker Hub 官方源',
  registryPrefix: null,
  description: '直接使用 docker.io；需要能访问 registry-1.docker.io。',
}])
const selectedSandboxImageSource = computed(() => sandboxImageSources.value.find(source => source.id === sandboxDraft.value.imageSource))
const selectedSandboxImagePreset = computed(() => sandboxPreferences.value?.catalog.find(preset => preset.image === sandboxDraft.value.image))
const preinstalledAgentNeedsBuild = computed(() => {
  const recipe = selectedSandboxAgentRecipe.value
  return recipe !== undefined
    && sandboxDraft.value.agentPreinstalled
    && sandboxDraft.value.image.trim() === recipe.image
})

const sandboxResolvedImage = computed(() => resolveSandboxImage(
  sandboxDraft.value.image,
  selectedSandboxImageSource.value,
  selectedSandboxImagePreset.value?.localOnly === true,
))

const SANDBOX_AGENT_DOCKERFILE = `# 示例：预构建一个带 Node agent 的 sandbox 镜像
# 必须锁定 agent 版本；不要把飞书/模型 secret 写进镜像。
FROM node:24-bookworm

# 基础工具：按 agent 实际需求增减
RUN apt-get update \\
 && apt-get install -y --no-install-recommends git curl ca-certificates \\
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

async function refresh(): Promise<void> {
  refreshing.value = true
  try {
    const result = await loadSandboxes()
    brokerHealth.value = result.health
    sandboxes.value = result.sandboxes
    sandboxError.value = ''
  } catch (cause) {
    brokerHealth.value = null
    sandboxes.value = []
    sandboxError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    refreshing.value = false
  }
}

async function loadRecipes(): Promise<void> {
  try {
    sandboxAgentRecipes.value = await loadSandboxAgentRecipes()
    sandboxAgentRecipeError.value = ''
  } catch (cause) {
    sandboxAgentRecipes.value = []
    sandboxAgentRecipeError.value = cause instanceof Error ? cause.message : String(cause)
  }
}

async function loadCreateContext(): Promise<void> {
  const [preferences, workspaces, credentials] = await Promise.allSettled([loadSandboxPreferences(), loadWorkspaces(), loadHostCredentials()])
  if (preferences.status === 'fulfilled') {
    sandboxPreferences.value = preferences.value
    if (!sandboxImageSourceInitialized) {
      sandboxDraft.value.imageSource = preferences.value.config.imageSource
      sandboxImageSourceInitialized = true
    } else if (!(preferences.value.imageSources ?? []).some(source => source.id === sandboxDraft.value.imageSource)) {
      sandboxDraft.value.imageSource = 'official'
    }
  } else {
    sandboxPreferences.value = null
  }
  if (workspaces.status === 'fulfilled') {
    sandboxWorkspaceOptions.value = workspaces.value.workspaces
    sandboxWorkspaceOptionsError.value = ''
  } else {
    sandboxWorkspaceOptions.value = []
    sandboxWorkspaceOptionsError.value = workspaces.reason instanceof Error ? workspaces.reason.message : String(workspaces.reason)
  }
  if (credentials.status === 'fulfilled') {
    sandboxHostCredentials.value = credentials.value.credentials
    sandboxModelProxyCredentialError.value = ''
    if (sandboxDraft.value.modelProxyCredentialId === '' && credentials.value.credentials.length > 0) {
      sandboxDraft.value.modelProxyCredentialId = credentials.value.credentials[0]!.id
    }
    if (sandboxDraft.value.modelProxyCredentialIds.length === 0 && credentials.value.credentials.length > 0) {
      sandboxDraft.value.modelProxyCredentialIds = [credentials.value.credentials[0]!.id]
    }
  } else {
    sandboxHostCredentials.value = []
    sandboxModelProxyCredentialError.value = credentials.reason instanceof Error ? credentials.reason.message : String(credentials.reason)
  }
}

function applySandboxAgentRecipe(): void {
  const recipe = selectedSandboxAgentRecipe.value
  if (recipe === undefined) {
    sandboxAgentVersion.value = ''
    sandboxAgentVersionResolution.value = null
    sandboxDraft.value = { ...sandboxDraft.value, command: 'sleep infinity' }
    return
  }
  sandboxAgentVersion.value = recipe.version
  sandboxAgentVersionResolution.value = null
  sandboxDraft.value = {
    ...sandboxDraft.value,
    agentId: recipe.id,
    image: recipe.image,
    networkMode: recipe.networkMode,
    ...(recipe.recommendedResources === undefined
      ? {}
      : {
          cpus: recipe.recommendedResources.cpus,
          memoryMb: recipe.recommendedResources.memoryMb,
          pids: recipe.recommendedResources.pids,
        }),
    command: 'sleep infinity',
    agentPreinstalled: false,
  }
}

function toggleSandboxModelProxyCredential(id: string, checked: boolean): void {
  const current = sandboxDraft.value.modelProxyCredentialIds
  sandboxDraft.value.modelProxyCredentialIds = checked
    ? [...new Set([...current, id])]
    : current.filter(item => item !== id)
  if (sandboxDraft.value.modelProxyCredentialIds.length > 0) {
    sandboxDraft.value.modelProxyCredentialId = sandboxDraft.value.modelProxyCredentialIds[0]!
  }
}

function sandboxModelProxyRoutes() {
  const credentials = [...selectedSandboxModelProxyCredentials.value]
  if (credentials.length === 0 && sandboxDraft.value.modelProxyCredentialId !== '') {
    const legacy = sandboxHostCredentials.value.find(item => item.id === sandboxDraft.value.modelProxyCredentialId)
    if (legacy !== undefined) credentials.push(legacy)
  }
  if (credentials.length === 0) throw new Error('model-proxy 模式必须选择至少一个 Model Access Provider Route。')
  const maxRequests = Number(sandboxDraft.value.modelProxyMaxRequests)
  const maxTotalTokens = Number(sandboxDraft.value.modelProxyMaxTotalTokens)
  const maxEstimatedCostUsd = Number(sandboxDraft.value.modelProxyMaxEstimatedCostUsd)
  return credentials.map(credential => {
    const route = credential.modelRoute
    if (route?.baseUrl === undefined || route.baseUrl === '') {
      throw new Error(`Provider Route “${credential.id}” 还没有 Base URL。请先到 Model Access 配置并刷新模型。`)
    }
    const catalog = route.models ?? []
    const allowedModels = route.allowedModels === undefined || route.allowedModels.length === 0
      ? catalog.map(model => model.id)
      : [...route.allowedModels]
    if (allowedModels.length === 0) {
      throw new Error(`Provider Route “${credential.id}” 没有可用模型。请刷新模型列表或在 Model Access 手工添加。`)
    }
    return {
      id: credential.id,
      provider: credential.provider,
      credentialId: credential.id,
      upstreamBaseUrl: route.baseUrl,
      allowedModels,
      ...(catalog.length === 0 ? {} : { models: catalog.filter(model => allowedModels.includes(model.id)) }),
      ...(route.upstreamHeaders === undefined ? {} : { upstreamHeaders: route.upstreamHeaders }),
      ...(maxRequests === 0 ? {} : { maxRequests }),
      ...(maxTotalTokens === 0 ? {} : { maxTotalTokens }),
      ...(maxEstimatedCostUsd === 0 ? {} : { maxEstimatedCostUsd }),
    }
  })
}

async function checkSandboxAgentVersion(): Promise<void> {
  const recipe = selectedSandboxAgentRecipe.value
  if (recipe === undefined || sandboxAgentVersionChecking.value) return
  sandboxAgentVersionChecking.value = true
  sandboxCreateError.value = ''
  try {
    sandboxAgentVersionResolution.value = await resolveSandboxAgentVersion(recipe.id, sandboxAgentVersion.value.trim())
    if (sandboxAgentVersionResolution.value.fallback) sandboxAgentVersion.value = sandboxAgentVersionResolution.value.resolved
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
          [sandboxName]: {
            state: 'verified',
            message: `${recipe.label}@${version} 已验证`,
            startedAt: sandboxBootstrapStates.value[sandboxName]?.startedAt ?? Date.now(),
          },
        }
        await loadRecipes()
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

async function sandboxLifecycle(sandbox: SandboxView, action: 'start' | 'stop' | 'restart'): Promise<void> {
  if (sandboxLifecycleBusy.value !== '') return
  sandboxLifecycleBusy.value = `${action}:${sandbox.name}`
  sandboxError.value = ''
  try {
    if (action === 'start') await startSandbox(sandbox.name)
    else if (action === 'stop') await stopSandbox(sandbox.name)
    else await restartSandbox(sandbox.name)
    await refresh()
  } catch (cause) {
    sandboxError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sandboxLifecycleBusy.value = ''
  }
}

function openSandboxDelete(sandbox: SandboxView): void {
  sandboxDeleteTarget.value = sandbox.name
  sandboxDeletePurge.value = false
  sandboxError.value = ''
}

async function confirmSandboxDelete(sandbox: SandboxView): Promise<void> {
  if (sandboxLifecycleBusy.value !== '') return
  const purge = sandboxDeletePurge.value
  const warning = purge
    ? `永久删除 sandbox ${sandbox.name} 及其持久数据？容器、网络和 SHE_HOME/sandboxes/${sandbox.name} 都会被删除。外部 Workspace 不会删除。`
    : `删除 sandbox ${sandbox.name}？容器和网络会删除，但持久数据目录会保留。外部 Workspace 不会删除。`
  if (!window.confirm(warning)) return
  sandboxLifecycleBusy.value = `destroy:${sandbox.name}`
  sandboxError.value = ''
  try {
    await destroySandbox(sandbox.name, !purge)
    sandboxDeleteTarget.value = ''
    sandboxDeletePurge.value = false
    await refresh()
  } catch (cause) {
    sandboxError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sandboxLifecycleBusy.value = ''
  }
}

async function checkSelectedAgentImage(): Promise<void> {
  const recipe = selectedSandboxAgentRecipe.value
  if (recipe === undefined || agentImageChecking.value) return
  agentImageChecking.value = true
  agentImageCheckMessage.value = ''
  sandboxCreateError.value = ''
  try {
    const selectedImageSource = sandboxImageSources.value.find(source => source.id === sandboxDraft.value.imageSource)
    const image = resolveSandboxImage(
      sandboxDraft.value.image.trim() || recipe.image,
      selectedImageSource,
      sandboxDraft.value.agentPreinstalled,
    )
    const expectedVersion = sandboxAgentVersion.value.trim() || recipe.version
    const result = await checkSandboxAgentImage({
      image,
      binary: recipe.binary,
      expectedAgentId: recipe.id,
      expectedVersion,
    })
    const metadata = result.metadata
    const provenance = metadata === undefined
      ? ' · 未声明 SHE 构建元数据（可能是外部/手工镜像）'
      : ` · ${metadata.agentId ?? recipe.id}@${metadata.agentVersion ?? '?'}`
        + `${metadata.imageId === undefined ? '' : ` · ${metadata.imageId.slice(0, 19)}…`}`
        + `${metadata.modelProxyMode === undefined ? '' : ` · model-proxy ${metadata.modelProxyMode}`}`
        + `${metadata.modelProxyCompatible === true ? ' · compatible' : ''}`
    const issues = result.issues.length === 0 ? '' : ` · 绑定问题：${result.issues.join('；')}`
    agentImageCheckMessage.value = result.available
      ? `${image} 中已找到 ${recipe.binary}${provenance}${issues}${result.detail === undefined ? '' : ` · ${result.detail}`}`
      : `${image} 中没有找到 ${recipe.binary}${provenance}${issues}${result.detail === undefined ? '' : ` · ${result.detail}`}`
  } catch (cause) {
    agentImageCheckMessage.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    agentImageChecking.value = false
  }
}

async function buildPreinstalledAgentImage(forceRebuild = false): Promise<string | undefined> {
  const recipe = selectedSandboxAgentRecipe.value
  if (recipe === undefined || agentImageBuilding.value) return undefined
  let builtTag: string | undefined
  agentImageBuilding.value = true
  agentImageBuildMessage.value = '正在启动镜像构建…'
  agentImageBuildLines.value = []
  sandboxCreateError.value = ''
  try {
    const version = (sandboxAgentVersion.value.trim() || recipe.version)
    const selectedImageSource = sandboxImageSources.value.find(source => source.id === sandboxDraft.value.imageSource)
    const baseImage = resolveSandboxImage(recipe.image, selectedImageSource, false)
    const tag = `she-agent-${recipe.id}:${version.replace(/[^A-Za-z0-9_.-]/g, '-')}`
    const job = await startJob('agent-image-build', {
      agentId: recipe.id,
      version,
      baseImage,
      tag,
      ...(forceRebuild ? { noCache: true } : {}),
    })
    for await (const event of streamJobEvents(job.id)) {
      const line = event.type === 'log'
        ? event.text
        : event.type === 'system'
          ? event.text
          : event.type === 'check'
            ? `${event.status}: ${event.label}`
            : event.type === 'done'
              ? `done: ${event.status} (exit ${event.exitCode})`
              : `status: ${event.status}`
      agentImageBuildLines.value = [...agentImageBuildLines.value.slice(-40), line]
      agentImageBuildMessage.value = line
      if (event.type === 'done') {
        if (event.exitCode === 0) {
          sandboxDraft.value = {
            ...sandboxDraft.value,
            image: tag,
            agentPreinstalled: true,
          }
          builtTag = tag
          agentImageBuildMessage.value = `已构建并验证 ${tag}，镜像内已找到 ${recipe.binary}。`
          agentImageCheckMessage.value = ''
          await loadCreateContext()
        } else {
          sandboxCreateError.value = `预装 Agent 镜像构建失败（exit ${event.exitCode}）。`
        }
        break
      }
    }
  } catch (cause) {
    sandboxCreateError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    agentImageBuilding.value = false
  }
  return builtTag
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
    const preinstalledImageMode = recipe !== undefined && draft.agentPreinstalled
    const selectedImageValue = preinstalledImageMode
      ? (draft.image.trim() || recipe?.image || '')
      : (recipe?.image ?? draft.image.trim())
    let resolvedImage = resolveSandboxImage(
      selectedImageValue,
      selectedImageSource,
      preinstalledImageMode || (recipe === undefined && selectedImagePreset?.localOnly === true),
    )
    if (preinstalledImageMode && recipe !== undefined && draft.image.trim() === recipe.image) {
      sandboxPullStage.value = `当前镜像不包含 Agent，正在自动构建预装 ${recipe.binary} 的本地镜像…`
      const builtTag = await buildPreinstalledAgentImage()
      if (builtTag === undefined) throw new Error('预装 Agent 镜像构建失败；请查看构建日志后重试。')
      resolvedImage = resolveSandboxImage(builtTag, selectedImageSource, true)
    }
    if (preinstalledImageMode) {
      sandboxPullStage.value = `使用本地预装 Agent 镜像 ${resolvedImage}`
    } else if (recipe === undefined && selectedImagePreset?.localOnly === true) {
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
    const effectiveNetworkMode = draft.networkMode as 'none' | 'egress' | 'egress-proxy' | 'model-proxy'
    if (effectiveNetworkMode === 'model-proxy' && recipe !== undefined && !draft.agentPreinstalled) {
      throw new Error('model-proxy 使用 internal network，容器内无法访问 npm registry 安装 Agent。请使用已预装 Agent 的镜像，并勾选“镜像已预装 Agent（跳过安装）”。')
    }
    let agentImagePin: SandboxAgentImagePin | undefined
    if (recipe !== undefined && draft.agentPreinstalled) {
      sandboxPullStage.value = `校验镜像中的 Agent 与 recipe 身份：${recipe.binary}@${resolvedVersion}`
      const checkImage = async () => await checkSandboxAgentImage({
        image: resolvedImage,
        binary: recipe.binary,
        expectedAgentId: recipe.id,
        expectedVersion: resolvedVersion,
      })
      let agentCheck = await checkImage()
      if (!agentCheck.available) {
        sandboxPullStage.value = `镜像 ${resolvedImage} 未通过 Agent 校验，正在无缓存重建受管本地镜像…`
        const rebuiltTag = await buildPreinstalledAgentImage(true)
        if (rebuiltTag === undefined) {
          throw new Error(`镜像 ${resolvedImage} 中没有找到 Agent binary “${recipe.binary}”，自动重建也失败；${agentCheck.detail ?? ''}`)
        }
        resolvedImage = resolveSandboxImage(rebuiltTag, selectedImageSource, true)
        sandboxPullStage.value = `重新校验重建镜像中的 Agent：${recipe.binary}`
        agentCheck = await checkImage()
        if (!agentCheck.available) {
          throw new Error(`重建后的镜像 ${resolvedImage} 仍未找到 Agent binary “${recipe.binary}”；${agentCheck.detail ?? ''}`)
        }
      }
      const metadata = agentCheck.metadata
      const managedImage = resolvedImage.startsWith(`she-agent-${recipe.id}:`) || metadata?.agentId !== undefined
      if (managedImage && !agentCheck.compatible) {
        throw new Error(`镜像 ${resolvedImage} 的 Agent 身份校验失败：${agentCheck.issues.join('；') || agentCheck.detail || 'unknown mismatch'}`)
      }
      if (metadata?.imageId !== undefined) {
        agentImagePin = {
          expectedImageId: metadata.imageId,
          ...(metadata.imageDigest === undefined ? {} : { expectedImageDigest: metadata.imageDigest }),
          ...(metadata.agentId === undefined ? {} : { expectedAgentId: metadata.agentId }),
          ...(metadata.agentVersion === undefined ? {} : { expectedVersion: metadata.agentVersion }),
          ...(metadata.agentId === undefined || metadata.agentVersion === undefined ? {} : { requireMetadata: true }),
        }
        sandboxPullStage.value = `已绑定镜像身份 ${metadata.imageId.slice(0, 19)}…${metadata.agentVersion === undefined ? '' : ` · ${metadata.agentId}@${metadata.agentVersion}`}`
      } else {
        sandboxPullStage.value = '镜像通过 Agent binary 校验；外部镜像未声明 SHE recipe metadata，因此没有 version pin。'
      }
    }
    const createCommand = recipe !== undefined && draft.agentPreinstalled
      ? (recipe.runtime === undefined ? sandboxCommandForCreate(undefined, draft.command) : [...recipe.runtime.command])
      : sandboxCommandForCreate(recipe, draft.command)
    if (draft.command.trim() === SANDBOX_RECIPE_PLACEHOLDER) sandboxDraft.value = { ...sandboxDraft.value, command: 'sleep infinity' }
    let modelProxySpec: SandboxSpec['modelProxy']
    if (effectiveNetworkMode === 'model-proxy' || effectiveNetworkMode === 'egress-proxy') {
      const routes = sandboxModelProxyRoutes()
      const maxRequests = Number(draft.modelProxyMaxRequests)
      if (!Number.isSafeInteger(maxRequests) || maxRequests < 0) throw new Error('model-proxy max requests 必须是非负整数（0 表示不限制）。')
      const maxTotalTokens = Number(draft.modelProxyMaxTotalTokens)
      if (!Number.isSafeInteger(maxTotalTokens) || maxTotalTokens < 0) throw new Error('model-proxy max total tokens 必须是非负整数。')
      const maxEstimatedCostUsd = Number(draft.modelProxyMaxEstimatedCostUsd)
      if (!Number.isFinite(maxEstimatedCostUsd) || maxEstimatedCostUsd < 0) throw new Error('model-proxy max estimated cost USD 必须是非负数。')
      const first = routes[0]!
      modelProxySpec = {
        provider: first.provider,
        credentialId: first.credentialId,
        upstreamBaseUrl: first.upstreamBaseUrl,
        routes,
        defaultRouteId: first.id,
        ...(first.allowedModels?.[0] === undefined ? {} : { defaultModelId: first.allowedModels[0] }),
        ...(maxRequests === 0 ? {} : { maxRequests }),
        ...(maxTotalTokens === 0 ? {} : { maxTotalTokens }),
        ...(maxEstimatedCostUsd === 0 ? {} : { maxEstimatedCostUsd }),
        autoConfigureAgent: draft.modelProxyAutoConfigureAgent,
      }
    }
    sandboxPullStage.value = '创建 sandbox 容器…'
    await createSandbox({
      name: draft.name,
      // Kept only for sandbox protocol v1 compatibility; role is deprecated metadata and is not user-configurable.
      role: 'utility',
      agentRole: draft.agentRole as 'secretary' | 'worker' | 'custom',
      agentId: recipe?.id ?? (draft.agentId.trim() || 'agent'),
      image: resolvedImage,
      networkMode: effectiveNetworkMode,
      ...(agentImagePin === undefined ? {} : { agentImage: agentImagePin }),
      resources: { cpus: draft.cpus, memoryMb: draft.memoryMb, pids: draft.pids },
      allowedCallers: ['main'],
      ...(modelProxySpec === undefined ? {} : { modelProxy: modelProxySpec }),
      ...(selectedWorkspace === undefined
        ? {}
        : {
            hostMounts: [{ source: selectedWorkspace.realPath, target: { kind: 'workspace' as const }, readOnly: selectedWorkspace.mode !== 'read-write' }],
            labels: {
              'she.workspace.authorization': selectedWorkspace.id,
              'she.workspace.label': selectedWorkspace.label,
            },
            workspaceGrant: { id: selectedWorkspace.id, label: selectedWorkspace.label },
          }),
      ...(createCommand === undefined ? {} : { command: [...createCommand] }),
      ...(recipe?.runtime === undefined ? {} : {
        agentRuntime: {
          kind: recipe.runtime.kind,
          mode: recipe.runtime.mode ?? 'http',
          ...(recipe.runtime.containerPort === undefined ? {} : { containerPort: recipe.runtime.containerPort }),
          ...(recipe.runtime.healthPath === undefined ? {} : { healthPath: recipe.runtime.healthPath }),
        },
      }),
    })
    if (recipe !== undefined && !draft.agentPreinstalled) void monitorAgentBootstrap(draft.name, recipe, resolvedVersion)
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

async function checkModelProxyHealth(sandbox: SandboxView): Promise<void> {
  if (sandboxLifecycleBusy.value !== '') return
  sandboxLifecycleBusy.value = `health:${sandbox.name}`
  sandboxError.value = ''
  try {
    const health = await checkSandboxModelProxyHealth(sandbox.name)
    sandboxModelProxyHealth.value = { ...sandboxModelProxyHealth.value, [sandbox.name]: health }
  } catch (cause) {
    sandboxError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sandboxLifecycleBusy.value = ''
  }
}

async function rotateModelProxyCapability(sandbox: SandboxView): Promise<void> {
  if (sandboxLifecycleBusy.value !== '') return
  if (!window.confirm(`轮换 ${sandbox.name} 的 model proxy capability？旧 token 会立即失效，sidecar 会自动读取新 token。`)) return
  sandboxLifecycleBusy.value = `rotate:${sandbox.name}`
  sandboxError.value = ''
  try {
    await rotateSandboxModelProxy(sandbox.name)
    await refresh()
    await Promise.allSettled([
      checkModelProxyHealth(sandbox),
      sandboxModelProxyAuditOpen.value[sandbox.name] === true ? loadModelProxyAudit(sandbox) : Promise.resolve(),
    ])
  } catch (cause) {
    sandboxError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sandboxLifecycleBusy.value = ''
  }
}

function modelProxyAuditLabel(type: string): string {
  switch (type) {
    case 'sandbox.created': return '创建并签发 capability'
    case 'sandbox.model_proxy_rotated': return '轮换 capability token'
    case 'sandbox.model_proxy_rotate_failed': return '轮换失败'
    case 'sandbox.model_proxy_credential_assigned': return '切换宿主 credential'
    case 'sandbox.model_proxy_token_repaired': return '修复 sidecar token'
    case 'sandbox.container_recreated': return '用当前镜像重建容器'
    case 'sandbox.container_recreate_failed': return '容器重建失败'
    default: return type
  }
}

async function loadModelProxyAudit(sandbox: SandboxView): Promise<void> {
  if (loadingModelProxyAudit.value !== '') return
  loadingModelProxyAudit.value = sandbox.name
  sandboxError.value = ''
  try {
    const events = await loadSandboxModelProxyAudit(sandbox.name, 50)
    sandboxModelProxyAudit.value = { ...sandboxModelProxyAudit.value, [sandbox.name]: events }
  } catch (cause) {
    sandboxError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loadingModelProxyAudit.value = ''
  }
}

async function toggleModelProxyAudit(sandbox: SandboxView): Promise<void> {
  const open = sandboxModelProxyAuditOpen.value[sandbox.name] === true
  sandboxModelProxyAuditOpen.value = { ...sandboxModelProxyAuditOpen.value, [sandbox.name]: !open }
  if (!open) await loadModelProxyAudit(sandbox)
}

async function refreshAllModelProxyHealth(): Promise<void> {
  const targets = sandboxes.value.filter(sandbox => sandbox.modelProxy !== undefined)
  if (targets.length === 0) return
  const results = await Promise.allSettled(targets.map(async sandbox => ({
    name: sandbox.name,
    health: await checkSandboxModelProxyHealth(sandbox.name),
  })))
  const next = { ...sandboxModelProxyHealth.value }
  for (const result of results) {
    if (result.status === 'fulfilled') next[result.value.name] = result.value.health
    else {
      const target = targets[results.indexOf(result)]
      if (target !== undefined) {
        next[target.name] = {
          ok: false,
          sidecarName: `she-${target.name}-model-proxy`,
          checkedAt: Date.now(),
          detail: result.reason instanceof Error ? result.reason.message : String(result.reason),
        }
      }
    }
  }
  sandboxModelProxyHealth.value = next
}

async function toggleSandboxDiagnostics(sandbox: SandboxView): Promise<void> {
  const open = sandboxDiagnosticsOpen.value[sandbox.name] === true
  sandboxDiagnosticsOpen.value = { ...sandboxDiagnosticsOpen.value, [sandbox.name]: !open }
  if (open || loadingSandboxDiagnostics.value !== '') return
  loadingSandboxDiagnostics.value = sandbox.name
  sandboxError.value = ''
  try {
    const diagnostics = await loadSandboxDiagnostics(sandbox.name)
    sandboxDiagnostics.value = { ...sandboxDiagnostics.value, [sandbox.name]: diagnostics }
  } catch (cause) {
    sandboxError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loadingSandboxDiagnostics.value = ''
  }
}

async function repairSandboxFromCard(sandbox: SandboxView): Promise<void> {
  if (repairingSandbox.value !== '') return
  if (!window.confirm(`尝试修复 sandbox ${sandbox.name} 的容器/网络/sidecar/token 漂移？不会删除持久数据。`)) return
  repairingSandbox.value = sandbox.name
  sandboxError.value = ''
  try {
    const result = await repairSandbox(sandbox.name)
    sandboxDiagnostics.value = { ...sandboxDiagnostics.value, [sandbox.name]: result.after }
    sandboxRepairActions.value = { ...sandboxRepairActions.value, [sandbox.name]: result.actions }
    await refresh()
  } catch (cause) {
    sandboxError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    repairingSandbox.value = ''
  }
}

async function toggleSandboxLogs(sandbox: SandboxView): Promise<void> {
  const open = sandboxLogsOpen.value[sandbox.name] === true
  sandboxLogsOpen.value = { ...sandboxLogsOpen.value, [sandbox.name]: !open }
  if (open || loadingSandboxLogs.value !== '') return
  loadingSandboxLogs.value = sandbox.name
  sandboxError.value = ''
  try {
    const logs = await loadSandboxLogs(sandbox.name, 200)
    sandboxLogs.value = { ...sandboxLogs.value, [sandbox.name]: logs }
  } catch (cause) {
    sandboxError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loadingSandboxLogs.value = ''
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

async function copySandboxAgentDockerfile(): Promise<void> {
  try {
    await navigator.clipboard.writeText(SANDBOX_AGENT_DOCKERFILE)
    sandboxRecipeCopied.value = true
    setTimeout(() => { sandboxRecipeCopied.value = false }, 1500)
  } catch {
    sandboxRecipeCopied.value = false
  }
}

function useSandboxAgentInChat(sandbox: SandboxView): void {
  const runtime = sandbox.agentRuntime
  if (runtime === undefined) return
  emit('openChatAgent', `sandbox:${sandbox.name}:${runtime.kind}`)
}

onMounted(() => {
  void (async () => {
    await refresh()
    await refreshAllModelProxyHealth()
  })()
  void loadRecipes()
  void loadCreateContext()
  modelProxyHealthTimer = setInterval(() => {
    if (document.visibilityState === 'visible') void refreshAllModelProxyHealth()
  }, 30_000)
})
onBeforeUnmount(() => {
  if (sandboxPullTimer !== undefined) clearInterval(sandboxPullTimer)
  if (modelProxyHealthTimer !== undefined) clearInterval(modelProxyHealthTimer)
})
</script>

<template>
      <section class="sandbox-page">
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
          <button class="primary" @click="$emit('openSetup')">打开 Install & Doctor</button>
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
              <button class="secondary" :disabled="refreshing" @click="refresh">Refresh</button>
            </div>
          </div>
          <div v-if="sandboxCreateOpen" class="sandbox-create-form">
            <p class="muted">创建会调用 broker 的 `POST /v1/sandboxes`，需要 Docker/rootless Docker 可用。egress recipe 会在容器启动时安装 agent；model-proxy recipe 必须使用已预装 Agent 的镜像并勾选跳过安装，因为 internal network 不能访问 npm registry。推荐一个 sandbox 只放一个 agent。</p>
            <div class="settings-grid">
              <label>
                Runtime 一级：Agent / 系统
                <select v-model="sandboxAgentRecipeId" @change="applySandboxAgentRecipe">
                  <option value="">系统镜像（不预装 Agent）</option>
                  <optgroup label="Agent">
                    <option v-for="recipe in sandboxAgentRecipes" :key="recipe.id" :value="recipe.id">
                      {{ recipe.label }} — {{ recipe.packageName }} · {{ recipe.runtimeStatus === 'chat-routable' ? '可路由 Chat/Task' : recipe.runtimeStatus === 'bridge-only' ? '桥接器，需要外部 runtime' : '仅安装 CLI' }}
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
              <label>Agent 角色（SHE）
                <select v-model="sandboxDraft.agentRole">
                  <option value="secretary">secretary</option>
                  <option value="worker">worker</option>
                  <option value="custom">custom</option>
                </select>
              </label>
              <label>
                Agent ID
                <input v-model="sandboxDraft.agentId" :disabled="selectedSandboxAgentRecipe !== undefined" :placeholder="selectedSandboxAgentRecipe ? selectedSandboxAgentRecipe.id : 'opencode'" />
                <small v-if="selectedSandboxAgentRecipe" class="muted small-note">
                  由 Agent recipe 固定为 <code>{{ selectedSandboxAgentRecipe.id }}</code>。真实可路由 ID 创建后为 <code>sandbox:&lt;name&gt;:&lt;runtime&gt;</code>。
                </small>
              </label>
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
                <select v-model="sandboxDraft.image" :disabled="selectedSandboxAgentRecipe !== undefined && !sandboxDraft.agentPreinstalled">
                  <optgroup label="Docker / 系统镜像">
                    <option v-for="preset in sandboxPreferences?.catalog ?? []" :key="preset.id" :value="preset.image">{{ preset.label }} — {{ preset.image }}</option>
                  </optgroup>
                  <option v-if="sandboxPreferences && !sandboxPreferences.catalog.some(preset => preset.image === sandboxDraft.image)" :value="sandboxDraft.image">自定义：{{ sandboxDraft.image }}</option>
                </select>
              </label>
              <label>自定义镜像<input v-model="sandboxDraft.image" :disabled="selectedSandboxAgentRecipe !== undefined && !sandboxDraft.agentPreinstalled" placeholder="node:24-bookworm 或 your-agent:1.0.0" /></label>
              <label>网络
                <select v-model="sandboxDraft.networkMode">
                  <option value="egress">egress（Docker bridge，仅出站，不注入宿主凭据）</option>
                  <option value="egress-proxy">egress-proxy（普通出站 + 宿主凭据代理，API 调用不暴露 key）</option>
                  <option value="model-proxy">model-proxy（internal network + credential sidecar，无直接出站）</option>
                  <option value="none">none（完全离线）</option>
                </select>
              </label>
              <template v-if="sandboxDraft.networkMode === 'model-proxy' || sandboxDraft.networkMode === 'egress-proxy'">
                <p v-if="sandboxDraft.networkMode === 'egress-proxy'" class="muted small-note wide-label">egress-proxy 仍允许普通出站（例如 npm/pip），但 API 请求通过 sidecar 注入宿主 credential；sandbox 只拿到 capability token。当前注入方式为 Authorization: Bearer。</p>
                <div class="wide-label">
                  <strong>Model Access Provider Routes</strong>
                  <p v-if="sandboxHostCredentials.length === 0" class="muted small-note">没有宿主 credential，请先到 Model Access 保存 API Key 并配置 Base URL / 模型目录。</p>
                  <label v-for="credential in sandboxHostCredentials" :key="credential.id" class="check-row">
                    <input
                      type="checkbox"
                      :checked="sandboxDraft.modelProxyCredentialIds.includes(credential.id)"
                      @change="toggleSandboxModelProxyCredential(credential.id, ($event.target as HTMLInputElement).checked)"
                    />
                    <span>
                      <b>{{ credential.id }}</b> — {{ credential.provider }}{{ credential.label === undefined ? '' : ` (${credential.label})` }}
                      <small class="muted small-note">
                        {{ credential.modelRoute?.models?.length ?? 0 }} catalog models ·
                        {{ credential.modelRoute?.allowedModels?.length ?? 0 }} allowed
                        <template v-if="!credential.modelRoute?.baseUrl"> · 缺少 Base URL</template>
                      </small>
                    </span>
                  </label>
                </div>
                <label>供应商 Base URL 预设
                  <select v-model="sandboxDraft.modelProxyUpstreamPreset" @change="applyModelProxyUpstreamPreset">
                    <option v-for="option in MODEL_PROXY_UPSTREAM_OPTIONS" :key="option.id" :value="option.id">
                      {{ option.label }}{{ option.url === '' ? '' : ` — ${option.url}` }}
                    </option>
                  </select>
                </label>
                <label>模型供应商 Base URL（可手动修改）
                  <input v-model="sandboxDraft.modelProxyUpstream" @input="markModelProxyUpstreamCustom" placeholder="https://api.openai.com/v1" />
                </label>
                <div class="wide-label">
                  <strong>上游请求头（非 secret）</strong>
                  <div v-for="(header, index) in sandboxDraft.modelProxyHeaders" :key="index" class="job-actions" style="margin-top: 0.35rem;">
                    <input v-model="header.name" placeholder="x-opencode-session" style="flex: 1 1 180px;" />
                    <input v-model="header.value" placeholder="请求头值" style="flex: 1 1 240px;" />
                    <button type="button" class="secondary" @click="removeModelProxyHeader(index)">移除</button>
                  </div>
                  <div class="job-actions" style="margin-top: 0.35rem;">
                    <button type="button" class="secondary" @click="addModelProxyHeader">添加请求头</button>
                  </div>
                  <p class="muted small-note">
                    OpenCode Go 预设会自动生成稳定的 <code>x-opencode-session</code>；其他 provider 通常不需要请求头。
                    这里只填写非 secret metadata，不要填写 provider API key。
                  </p>
                </div>
                <label>允许的 API 路径前缀（逗号分隔）<input v-model="sandboxDraft.modelProxyAllowedPaths" placeholder="/v1/,/api/" /></label>
                <label>Legacy Allowed models（仅在 Provider Route 未配置模型目录时使用）<input v-model="sandboxDraft.modelProxyModels" placeholder="gpt-5.1,gpt-5.1-mini" /></label>
                <label>Max requests（0 = 不限制）<input v-model.number="sandboxDraft.modelProxyMaxRequests" type="number" min="0" /></label>
                <label>Max total tokens（0 = 不限制）<input v-model.number="sandboxDraft.modelProxyMaxTotalTokens" type="number" min="0" /></label>
                <label>Max estimated cost USD（0 = 不限制）<input v-model.number="sandboxDraft.modelProxyMaxEstimatedCostUsd" type="number" min="0" step="0.01" /></label>
                <label class="check-row wide-label"><input v-model="sandboxDraft.modelProxyAutoConfigureAgent" type="checkbox" /> 自动为 OpenCode/Qwen 写入非 secret provider 配置</label>
                <label v-if="selectedSandboxAgentRecipe && sandboxDraft.networkMode === 'model-proxy'" class="check-row wide-label"><input v-model="sandboxDraft.agentPreinstalled" type="checkbox" /> 镜像已预装该 Agent（model-proxy 下跳过容器内 npm 安装）</label>
                <div v-if="selectedSandboxAgentRecipe" class="wide-label">
                  <div class="job-actions">
                    <button type="button" class="secondary" :disabled="agentImageBuilding" @click="buildPreinstalledAgentImage()">
                      {{ agentImageBuilding ? '构建 Agent 镜像中…' : `构建预装 ${selectedSandboxAgentRecipe.binary} 的本地镜像` }}
                    </button>
                    <button type="button" class="secondary" :disabled="agentImageChecking" @click="checkSelectedAgentImage">
                      {{ agentImageChecking ? '检查中…' : '检查当前镜像的 Agent' }}
                    </button>
                  </div>
                  <p v-if="agentImageCheckMessage" class="muted small-note">{{ agentImageCheckMessage }}</p>
                  <p v-if="preinstalledAgentNeedsBuild" class="warn-text small-note">
                    当前镜像仍是 recipe base，不包含 Agent。点击创建时会先自动构建预装镜像。
                  </p>
                  <p v-if="selectedSandboxAgentRecipe.imageBuildWarning" class="warn-text small-note">
                    {{ selectedSandboxAgentRecipe.imageBuildWarning }}
                  </p>
                  <p v-if="agentImageBuildMessage" class="muted small-note">{{ agentImageBuildMessage }}</p>
                  <pre v-if="agentImageBuildLines.length > 0" class="small-note"><code>{{ agentImageBuildLines.slice(-12).join('\n') }}</code></pre>
                </div>
                <p class="muted small-note wide-label">
                  Base URL 是实际模型供应商 API 根地址，需要包含供应商要求的版本/兼容路径，但不要包含 <code>/chat/completions</code>；
                  例如阿里云用 <code>.../compatible-mode/v1</code>，智谱用 <code>.../api/paas/v4</code>。
                  broker 会把该路径同步成 sandbox 内的 sidecar endpoint，因此 OpenCode/Qwen 会自动使用正确路径。Max requests 是模型 HTTP 请求次数，不是 bash/tool 调用次数；
                  长任务建议设为 0（不限制）或更高，并用 token/费用预算控制成本。
                </p>
                <p v-if="selectedSandboxAgentRecipe" class="warn-text small-note wide-label">
                  model-proxy sandbox 只有 internal network，无法访问 npm registry。带 Agent 时必须使用已包含该 Agent 的镜像并勾选“镜像已预装该 Agent”。
                </p>
                <p class="muted small-note wide-label">
                  Credential 下拉中的每一项都是宿主机保存的一条 API key；同一个 key 可以分配给多个 sandbox。
                  只有一条时可以继续使用；需要更多 key 请点击下方“管理 API Keys”。
                </p>
                <div class="job-actions wide-label">
                  <button type="button" class="secondary" @click="emit('openModelAccess')">管理 API Keys / 分配模型访问</button>
                </div>
              </template>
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
              <div class="job-actions">
                <span :class="['pill', selectedSandboxAgentRecipe.modelProxySupport.mode === 'unsupported' ? 'failed' : selectedSandboxAgentRecipe.modelProxySupport.mode === 'environment' ? 'warn' : 'succeeded']">
                  {{ selectedSandboxAgentRecipe.modelProxySupport.mode === 'managed-config' ? 'model-proxy managed config' : selectedSandboxAgentRecipe.modelProxySupport.mode === 'environment' ? 'model-proxy env only' : 'model-proxy unsupported' }}
                </span>
                <span :class="['pill', selectedSandboxAgentRecipe.capabilities.chatRoutable ? 'succeeded' : 'warn']">
                  {{ selectedSandboxAgentRecipe.capabilities.chatRoutable ? 'Chat/Task routable' : 'install-only' }}
                </span>
                <span :class="['pill', selectedSandboxAgentRecipe.capabilities.modelDiscovery ? 'succeeded' : 'warn']">
                  {{ selectedSandboxAgentRecipe.capabilities.modelDiscovery ? 'model discovery' : 'no model discovery' }}
                </span>
                <span :class="['pill', selectedSandboxAgentRecipe.capabilities.sessionResume ? 'succeeded' : 'warn']">
                  {{ selectedSandboxAgentRecipe.capabilities.sessionResume ? 'session resume' : 'no session adapter' }}
                </span>
              </div>
              <p v-if="!selectedSandboxAgentRecipe.capabilities.chatRoutable" class="warn-text small-note">
                该 recipe 目前只安装/验证 CLI。SHE 还没有这个 agent 的 AgentRuntimeDriver，因此不会进入 Agent Registry，也不能在 Chat/Task 中选择。
              </p>
              <p :class="selectedSandboxAgentRecipe.modelProxySupport.mode === 'unsupported' ? 'warn-text small-note' : 'muted small-note'">
                <b>Model proxy:</b> {{ selectedSandboxAgentRecipe.modelProxySupport.detail }}
              </p>
              <p class="muted small-note">
                镜像构建联网需求：{{ selectedSandboxAgentRecipe.imageBuildNetwork.join('、') }}。镜像不包含 host API key、capability token 或 provider secret。
              </p>
              <p v-if="selectedSandboxAgentRecipe.imageBuildWarning" class="warn-text small-note">
                {{ selectedSandboxAgentRecipe.imageBuildWarning }}
              </p>
              <p class="muted small-note">
                egress bootstrap 版本目录：<code>/home/agent/.agents/{{ selectedSandboxAgentRecipe.id }}/&lt;version&gt;</code>；
                当前链接：<code>/home/agent/.local/bin/{{ selectedSandboxAgentRecipe.binary }}</code>。
                预构建镜像必须安装到 <code>/opt/she/agents/{{ selectedSandboxAgentRecipe.id }}/&lt;version&gt;</code> 并在
                <code>/usr/local/bin/{{ selectedSandboxAgentRecipe.binary }}</code> 暴露命令，因为 sandbox 会用持久 home 挂载覆盖
                <code>/home/agent</code>。
              </p>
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
                  <small>{{ sandbox.agentId }} · {{ sandbox.agentRole ?? 'unassigned' }} · {{ sandbox.networkMode }}</small>
                  <small v-if="sandbox.agentRuntime" class="muted"><code>sandbox:{{ sandbox.name }}:{{ sandbox.agentRuntime.kind }}</code></small>
                </div>
                <span :class="['pill', sandbox.status]">{{ sandbox.status }}</span>
              </div>
              <div class="sandbox-meta">
                <span>health <b>{{ sandbox.health ?? 'unknown' }}</b></span>
                <span>image <b>{{ sandbox.image ?? '-' }}</b></span>
                <span v-if="sandbox.agentImage?.imageId">image ID <b><code>{{ sandbox.agentImage.imageId.slice(0, 19) }}…</code></b></span>
                <span v-if="sandbox.agentImage?.agentId">agent image <b>{{ sandbox.agentImage.agentId }}@{{ sandbox.agentImage.agentVersion ?? '?' }}</b></span>
                <span v-if="sandbox.agentImage?.pinned" class="pill succeeded">pinned</span>
                <span>started <b>{{ relativeTime(sandbox.startedAt) }}</b></span>
                <span v-if="sandbox.agentRuntime">agent <b>{{ sandbox.agentRuntime.kind }} · {{ sandbox.agentRuntime.state }}</b></span>
                <span v-if="sandbox.agentRuntime?.endpoint">endpoint <b><code>{{ sandbox.agentRuntime.endpoint }}</code></b></span>
                <span v-if="sandbox.modelProxy">model proxy <b>{{ sandbox.modelProxy.state }}</b></span>
                <span v-if="sandbox.modelProxy?.endpoint">proxy endpoint <b><code>{{ sandbox.modelProxy.endpoint }}</code></b></span>
                <span v-if="sandbox.modelProxy?.capabilityId">capability <b><code>{{ sandbox.modelProxy.capabilityId.slice(0, 8) }}…</code></b></span>
                <span v-if="sandbox.modelProxy?.expiresAt" :class="sandbox.modelProxy.expiresAt <= Date.now() ? 'error-text' : ''">
                  capability expiry <b>{{ new Date(sandbox.modelProxy.expiresAt).toLocaleString() }}</b>
                </span>
                <span v-if="sandbox.modelProxy?.provider">provider <b>{{ sandbox.modelProxy.provider }}</b></span>
                <span v-if="sandbox.modelProxy?.routes">routes <b>{{ sandbox.modelProxy.routes.length }}</b></span>
                <span v-if="sandbox.modelProxy?.agentConfig">agent config <b>{{ sandbox.modelProxy.agentConfig.status }}</b></span>
              </div>
              <p v-if="sandbox.modelProxy?.routes" class="muted small-note">
                Provider Routes:
                <span v-for="route in sandbox.modelProxy.routes" :key="route.id" class="pill pill-muted" style="margin-right: 0.35rem;">
                  {{ route.id }} · {{ route.provider }} · {{ route.allowedModels?.length ?? 0 }} models
                </span>
              </p>
              <p v-if="sandbox.modelProxy?.agentConfig" class="muted small-note">
                Agent provider config: <b>{{ sandbox.modelProxy.agentConfig.agentKind }}</b>
                · {{ sandbox.modelProxy.agentConfig.status }}
                <template v-if="sandbox.modelProxy.agentConfig.path"> · <code>{{ sandbox.modelProxy.agentConfig.path }}</code></template>
                <template v-if="sandbox.modelProxy.agentConfig.detail"> · {{ sandbox.modelProxy.agentConfig.detail }}</template>
              </p>
              <p v-if="sandbox.modelProxy?.state !== undefined && sandbox.modelProxy.state !== 'running'" class="warn-text small-note">
                Model proxy sidecar 不可用；sandbox 处于 fail-closed 状态，不会回退到公网直连。请 restart 或检查 broker/control-plane/sidecar。
              </p>
              <p v-if="sandbox.modelProxy?.detached" class="warn-text small-note">
                Model proxy 已解绑 API key；sandbox 在 Model Access 中重新分配 key 前不会获得模型访问。
              </p>
              <p v-if="sandbox.lastError" class="error-text small-note">Last container error: {{ sandbox.lastError }}</p>
              <div v-if="sandboxDiagnosticsOpen[sandbox.name]" class="sandbox-audit-panel">
                <div class="section-head">
                  <strong>Sandbox 诊断</strong>
                  <button class="secondary" :disabled="loadingSandboxDiagnostics !== '' || repairingSandbox !== ''" @click="toggleSandboxDiagnostics(sandbox)">
                    {{ loadingSandboxDiagnostics === sandbox.name ? '检查中…' : '刷新诊断' }}
                  </button>
                </div>
                <p v-if="sandboxDiagnostics[sandbox.name]" class="muted small-note">
                  status: <b>{{ sandboxDiagnostics[sandbox.name]?.ok ? 'ok' : 'issues found' }}</b>
                  · checked {{ relativeTime(sandboxDiagnostics[sandbox.name]?.checkedAt) }}
                </p>
                <ul v-if="sandboxDiagnostics[sandbox.name]" class="muted small-note">
                  <li v-for="check in sandboxDiagnostics[sandbox.name]?.checks" :key="check.id">
                    <span :class="['pill', check.status]">{{ check.status }}</span>
                    <b>{{ check.label }}</b> · {{ check.detail }}
                    <span v-if="check.repairable"> · repairable</span>
                  </li>
                </ul>
                <div class="job-actions">
                  <button
                    class="secondary"
                    :disabled="repairingSandbox !== '' || !(sandboxDiagnostics[sandbox.name]?.checks.some(check => check.repairable))"
                    @click="repairSandboxFromCard(sandbox)"
                  >
                    {{ repairingSandbox === sandbox.name ? '修复中…' : '执行可安全修复项' }}
                  </button>
                </div>
                <p v-if="(sandboxRepairActions[sandbox.name]?.length ?? 0) > 0" class="success-text small-note">
                  actions: {{ sandboxRepairActions[sandbox.name]?.join(', ') }}
                </p>
              </div>
              <div v-if="sandboxLogsOpen[sandbox.name]" class="sandbox-audit-panel">
                <div class="section-head">
                  <strong>容器日志（最近 200 行）</strong>
                  <button class="secondary" :disabled="loadingSandboxLogs !== ''" @click="toggleSandboxLogs(sandbox)">
                    {{ loadingSandboxLogs === sandbox.name ? '读取中…' : '刷新日志' }}
                  </button>
                </div>
                <p class="muted small-note">日志仅在本机 PWA 显示，不写入 event、artifact 或 audit。</p>
                <pre v-if="sandboxLogs[sandbox.name]" class="small-note"><code>{{ sandboxLogs[sandbox.name]?.lines.join('\n') || '(no logs)' }}</code></pre>
              </div>
              <p v-if="sandboxModelProxyHealth[sandbox.name]" :class="sandboxModelProxyHealth[sandbox.name]?.ok ? 'success-text small-note' : 'warn-text small-note'">
                Proxy health: <b>{{ sandboxModelProxyHealth[sandbox.name]?.ok ? 'ok' : 'failed' }}</b>
                · capability/host proxy 端到端检查
                <span v-if="sandboxModelProxyHealth[sandbox.name]?.detail"> · {{ sandboxModelProxyHealth[sandbox.name]?.detail }}</span>
              </p>
              <div v-if="sandbox.modelProxy && sandboxModelProxyAuditOpen[sandbox.name]" class="sandbox-audit-panel">
                <div class="section-head">
                  <strong>Proxy 变更记录</strong>
                  <button class="secondary" :disabled="loadingModelProxyAudit !== ''" @click="loadModelProxyAudit(sandbox)">
                    {{ loadingModelProxyAudit === sandbox.name ? '加载中…' : '刷新记录' }}
                  </button>
                </div>
                <p v-if="loadingModelProxyAudit === sandbox.name" class="muted small-note">正在读取 broker audit metadata…</p>
                <p v-else-if="(sandboxModelProxyAudit[sandbox.name]?.length ?? 0) === 0" class="muted small-note">还没有 model proxy 生命周期记录。</p>
                <ul v-else class="muted small-note">
                  <li v-for="event in sandboxModelProxyAudit[sandbox.name]" :key="`${event.at}:${event.type}:${event.capabilityId ?? ''}`">
                    {{ relativeTime(event.at) }} ·
                    <b>{{ modelProxyAuditLabel(event.type) }}</b>
                    <template v-if="event.capabilityId"> · <code>{{ event.capabilityId.slice(0, 8) }}…</code></template>
                    <template v-if="event.provider"> · {{ event.provider }}</template>
                    <template v-if="event.credentialId"> / <code>{{ event.credentialId }}</code></template>
                    <template v-if="event.detail"> · {{ event.detail }}</template>
                  </li>
                </ul>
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
              <div class="job-actions sandbox-lifecycle-actions">
                <button v-if="sandbox.status === 'stopped' || sandbox.status === 'failed' || sandbox.status === 'unknown'" class="secondary" :disabled="sandboxLifecycleBusy !== ''" @click="sandboxLifecycle(sandbox, 'start')">Start</button>
                <button v-if="sandbox.status === 'running'" class="secondary" :disabled="sandboxLifecycleBusy !== ''" @click="sandboxLifecycle(sandbox, 'stop')">Stop</button>
                <button v-if="sandbox.status === 'running'" class="secondary" :disabled="sandboxLifecycleBusy !== ''" @click="sandboxLifecycle(sandbox, 'restart')">Restart</button>
                <button v-if="sandbox.networkMode === 'egress' && sandbox.status !== 'running'" class="secondary" :disabled="sandboxLifecycleBusy !== ''" @click="openSandboxConvert(sandbox)">
                  {{ sandboxLifecycleBusy === `convert:${sandbox.name}` ? '转换中…' : '转换为 model-proxy' }}
                </button>
                <button v-if="sandbox.status !== 'running'" class="secondary" :disabled="sandboxLifecycleBusy !== ''" @click="openSandboxRecreate(sandbox)">
                  {{ sandboxLifecycleBusy === `recreate:${sandbox.name}` ? '重建中…' : '用当前镜像重建容器' }}
                </button>
                <button v-if="sandbox.modelProxy?.capabilityId" class="secondary" :disabled="sandboxLifecycleBusy !== ''" @click="rotateModelProxyCapability(sandbox)">
                  {{ sandboxLifecycleBusy === `rotate:${sandbox.name}` ? '轮换中…' : '轮换 Proxy Token' }}
                </button>
                <button v-if="sandbox.modelProxy" class="secondary" :disabled="sandboxLifecycleBusy !== ''" @click="checkModelProxyHealth(sandbox)">
                  {{ sandboxLifecycleBusy === `health:${sandbox.name}` ? '检查中…' : '检查 Proxy 健康' }}
                </button>
                <button v-if="sandbox.modelProxy" class="secondary" @click="toggleModelProxyAudit(sandbox)">
                  {{ sandboxModelProxyAuditOpen[sandbox.name] ? '收起变更记录' : '查看变更记录' }}
                </button>
                <button class="secondary" @click="toggleSandboxLogs(sandbox)">
                  {{ sandboxLogsOpen[sandbox.name] ? '收起日志' : '查看容器日志' }}
                </button>
                <button class="secondary" @click="toggleSandboxDiagnostics(sandbox)">
                  {{ sandboxDiagnosticsOpen[sandbox.name] ? '收起诊断' : '诊断 / 修复' }}
                </button>
                <button class="secondary" @click="toggleSandboxLogs(sandbox)">
                  {{ sandboxLogsOpen[sandbox.name] ? '收起日志' : '查看容器日志' }}
                </button>
                <button class="secondary danger" :disabled="sandboxLifecycleBusy !== ''" @click="openSandboxDelete(sandbox)">删除 Sandbox</button>
              </div>
              <div v-if="sandboxDeleteTarget === sandbox.name" class="sandbox-delete-panel">
                <strong>删除 {{ sandbox.name }}</strong>
                <label class="check-row"><input v-model="sandboxDeletePurge" type="checkbox" /> 同时永久删除 sandbox 持久数据目录</label>
                <p class="muted small-note">默认保留数据，便于以后排查或重建。外部 Workspace 授权目录不会删除。</p>
                <div class="job-actions">
                  <button class="secondary danger" :disabled="sandboxLifecycleBusy !== ''" @click="confirmSandboxDelete(sandbox)">{{ sandboxDeletePurge ? '永久删除' : '删除并保留数据' }}</button>
                  <button class="secondary" :disabled="sandboxLifecycleBusy !== ''" @click="sandboxDeleteTarget = ''">取消</button>
                </div>
              </div>
              <div v-if="sandboxRecreateTarget === sandbox.name" class="sandbox-delete-panel">
                <strong>用当前镜像重建 {{ sandbox.name }} 的容器</strong>
                <p class="muted small-note">
                  适用于 image tag 已重新构建、但现有 Docker 容器仍使用旧 rootfs 的情况。
                  保留 home/cache/inbox/outbox/workspace、model-proxy capability 和 credential 分配；只替换 main container。
                </p>
                <label>镜像<input v-model="sandboxRecreateDraft.image" placeholder="she-agent-opencode:2.4.3" /></label>
                <label>预检 Agent binary（在挂载后的 home/PATH 中执行 command -v）
                  <input v-model="sandboxRecreateDraft.expectedBinary" placeholder="opencode（留空则跳过）" />
                </label>
                <label>固定 image ID（可选，sha256:...）
                  <input v-model="sandboxRecreateDraft.expectedImageId" placeholder="留空则不额外校验；可从 sandbox 卡片复制当前 ID" />
                </label>
                <p v-if="sandbox.agentImage?.imageId" class="muted small-note">
                  当前绑定：<code>{{ sandbox.agentImage.imageId }}</code>
                  <template v-if="sandbox.agentImage.agentVersion"> · {{ sandbox.agentImage.agentId }}@{{ sandbox.agentImage.agentVersion }}</template>
                  <template v-if="sandbox.agentImage.pinned"> · pinned</template>
                </p>
                <p v-if="sandboxRecreateError" class="error-text">{{ sandboxRecreateError }}</p>
                <div class="job-actions">
                  <button class="secondary danger" :disabled="sandboxRecreating || sandboxLifecycleBusy !== ''" @click="confirmSandboxRecreate(sandbox)">
                    {{ sandboxRecreating ? '重建中…' : '确认重建容器' }}
                  </button>
                  <button class="secondary" :disabled="sandboxRecreating" @click="sandboxRecreateTarget = ''">取消</button>
                </div>
              </div>
              <div v-if="sandboxConvertTarget === sandbox.name" class="sandbox-delete-panel">
                <strong>将 {{ sandbox.name }} 转换为 model-proxy</strong>
                <p class="muted small-note">
                  保留 home/cache/inbox/outbox/workspace，删除旧 egress 容器，创建 internal network 与 capability sidecar。
                  转换要求 sandbox 已停止；成功后仍保持 stopped，确认无误再 Start。
                </p>
                <label>宿主 credential
                  <select v-model="sandboxConvertDraft.credentialId" @change="applyConvertModelProxyCredentialPreset">
                    <option v-if="sandboxHostCredentials.length === 0" value="">没有宿主 credential，请先到 Model Access 保存</option>
                    <option v-for="credential in sandboxHostCredentials" :key="credential.id" :value="credential.id">
                      {{ credential.id }} — {{ credential.provider }}{{ credential.label === undefined ? '' : ` (${credential.label})` }}
                    </option>
                  </select>
                </label>
                <label>供应商 Base URL 预设
                  <select v-model="sandboxConvertDraft.upstreamPreset" @change="applyConvertModelProxyUpstreamPreset">
                    <option v-for="option in MODEL_PROXY_UPSTREAM_OPTIONS" :key="option.id" :value="option.id">
                      {{ option.label }}{{ option.url === '' ? '' : ` — ${option.url}` }}
                    </option>
                  </select>
                </label>
                <label>模型供应商 Base URL<input v-model="sandboxConvertDraft.upstream" placeholder="https://api.openai.com/v1" /></label>
                <div>
                  <strong>上游请求头（非 secret）</strong>
                  <div v-for="(header, index) in sandboxConvertDraft.headers" :key="index" class="job-actions" style="margin-top: 0.35rem;">
                    <input v-model="header.name" placeholder="x-opencode-session" style="flex: 1 1 180px;" />
                    <input v-model="header.value" placeholder="请求头值" style="flex: 1 1 240px;" />
                    <button type="button" class="secondary" @click="removeConvertModelProxyHeader(index)">移除</button>
                  </div>
                  <button type="button" class="secondary" @click="addConvertModelProxyHeader">添加请求头</button>
                </div>
                <label>Allowed models（逗号分隔，可选）<input v-model="sandboxConvertDraft.models" placeholder="gpt-5.1,gpt-5.1-mini" /></label>
                <label>Max requests（0 = 不限制）<input v-model.number="sandboxConvertDraft.maxRequests" type="number" min="0" /></label>
                <label>Max total tokens（0 = 不限制）<input v-model.number="sandboxConvertDraft.maxTotalTokens" type="number" min="0" /></label>
                <label>Max estimated cost USD（0 = 不限制）<input v-model.number="sandboxConvertDraft.maxEstimatedCostUsd" type="number" min="0" step="0.01" /></label>
                <label class="check-row"><input v-model="sandboxConvertDraft.autoConfigureAgent" type="checkbox" /> 自动写入 OpenCode/Qwen 非 secret provider 配置</label>
                <label>预检 Agent binary（在保留的 home/PATH 中执行 command -v）
                  <input v-model="sandboxConvertDraft.expectedBinary" placeholder="opencode（留空则跳过）" />
                </label>
                <p v-if="sandboxConvertError" class="error-text">{{ sandboxConvertError }}</p>
                <div class="job-actions">
                  <button class="secondary danger" :disabled="sandboxConverting || sandboxLifecycleBusy !== ''" @click="confirmSandboxConvert(sandbox)">
                    {{ sandboxConverting ? '转换中…' : '确认转换' }}
                  </button>
                  <button class="secondary" :disabled="sandboxConverting" @click="sandboxConvertTarget = ''">取消</button>
                </div>
              </div>
              <p v-if="sandbox.workspaceMount" class="muted small-note">
                workspace: <code>{{ sandbox.workspaceMount.source }}</code>
                · {{ sandbox.workspaceMount.readOnly ? 'read-only' : 'read-write' }}
                <span v-if="sandbox.workspaceMount.authorizationId"> · grant <code>{{ sandbox.workspaceMount.authorizationId }}</code></span>
              </p>
              <SandboxToolsPanel :sandbox="sandbox" :broker-online="brokerOnline" />
            </article>
          </div>
        </div>
      </section>

</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type {
  AgentGroupView,
  SandboxAgentImagePin,
  SandboxBatchLifecycleResult,
  SandboxBrokerHealth,
  SandboxDiagnosticsView,
  SandboxImageInspectResult,
  SandboxImageSource,
  SandboxPreferences,
  SandboxPreferencesResponse,
  SandboxSpec,
  SandboxModelProxyAuditEventView,
  SandboxLogView,
  SandboxModelProxyHealthView,
  SandboxNetworkMode,
  SandboxStats,
  SandboxView,
  HostCredentialMetadata,
  WorkspaceAuthorization,
} from '../api'
import {
  BROKER_COMMANDS,
  checkSandboxAgentImage,
  batchLifecycleSandboxes,
  checkSandboxModelProxyHealth,
  convertSandboxToModelProxy,
  createSandbox,
  destroySandbox,
  execSandbox,
  loadAgentGroups,
  loadHostCredentials,
  loadSandboxAgentRecipes,
  loadSandboxDiagnostics,
  loadSandboxModelProxyAudit,
  loadSandboxPreferences,
  loadSandboxLogs,
  loadSandboxes,
  loadSandboxStats,
  migrateSandboxNetwork,
  loadWorkspaces,
  invalidateQueries,
  inspectSandboxImage,
  pullSandboxImage,
  recordSandboxAgentInstall,
  applySandboxSettings,
  removeAgentGroupMember,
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
  createSandboxName,
  sandboxBootstrapPollAttempts,
  sandboxCommandForCreate,
} from '../sandbox'
import { formatBytes, relativeTime } from '../format'
import {
  sandboxRecreateBuildBaseImage,
  sandboxRecreateImageCandidates,
  sandboxRecreateImageTag,
  sandboxRecipeForRecreate,
} from '../sandbox-recreate'
import { MODEL_PROXY_CREDENTIAL_PRESETS, MODEL_PROXY_HEADER_NAMES, MODEL_PROXY_UPSTREAM_OPTIONS, isOpenCodeGoBaseUrl, upstreamPresetById, upstreamPresetForProvider } from '../model-proxy-presets'
import { modelProxyProtocolLabel, type ModelProxyRecipeConstraint } from '../model-proxy-protocols'
import SandboxToolsPanel from '../components/SandboxToolsPanel.vue'
import {
  appendModelProxyHeader,
  buildConvertModelProxySpec as buildConvertModelProxySpecValue,
  buildCreateModelProxySpec,
  buildModelProxyRoutes,
  ensureOpenCodeSessionHeader,
  removeModelProxyHeader,
} from '../sandbox-model-proxy'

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
const sandboxBatchOpen = ref(false)
const sandboxBatchRunning = ref(false)
const sandboxBatchMode = ref<'restart' | 'recreate' | 'stop'>('restart')
const sandboxBatchModeLabel = computed(() => sandboxBatchMode.value === 'restart' ? '重启' : sandboxBatchMode.value === 'recreate' ? '重建' : '停止')
const sandboxBatchScope = ref<'all' | 'team'>('all')
const sandboxBatchTeamGroupId = ref('')
const sandboxBatchBusyPolicy = ref<'skip' | 'wait' | 'force'>('skip')
const sandboxBatchRefreshSharedMounts = ref(true)
const sandboxBatchStartAfterRecreate = ref(true)
const sandboxBatchConfirmForce = ref(false)
const sandboxBatchError = ref('')
const sandboxBatchResult = ref<SandboxBatchLifecycleResult | null>(null)
const sandboxTeamGroups = ref<readonly AgentGroupView[]>([])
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
const sandboxRecreateImageInspect = ref<SandboxImageInspectResult | undefined>(undefined)
const sandboxRecreateImageDiscovering = ref(false)
const sandboxRecreateImageDiscoverMessage = ref('')
const sandboxRecreateExpectedImageAuto = ref(false)
const sandboxRecreateBuiltImages = ref<readonly string[]>([])
const sandboxRecreateImageBuilding = ref(false)
const sandboxRecreateImageBuildMessage = ref('')
const sandboxRecreateImageBuildLines = ref<readonly string[]>([])
const sandboxRecreateImageBuild = ref({
  version: '',
  tag: '',
  baseImage: '',
  noCache: false,
})
const sandboxRecreateBuildTagManual = ref(false)
let sandboxRecreateImageDiscoverSeq = 0
const sandboxRecreateDraft = ref({
  image: '',
  networkMode: 'egress' as SandboxNetworkMode,
  expectedBinary: '',
  expectedImageId: '',
  cpus: '',
  memoryMb: '',
  pids: '',
  teamToolsPolicy: '' as '' | 'none' | 'worker' | 'coordinator',
  modelProxyEnabled: false,
  modelProxyCredentialIds: [] as string[],
  modelProxyMaxRequests: 0,
  modelProxyMaxTotalTokens: 0,
  modelProxyMaxEstimatedCostUsd: 0,
  modelProxyAutoConfigureAgent: true,
  refreshSharedMounts: false,
  startAfterApply: true,
  busyPolicy: 'skip' as 'skip' | 'wait' | 'force',
  confirmForce: false,
})
const sandboxConvertDraft = ref({
  credentialId: '',
  credentialIds: [] as string[],
  upstreamPreset: 'openai',
  upstream: 'https://api.openai.com/v1',
  headers: [{ name: '', value: '' }],
  models: '',
  maxRequests: 0,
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
const sandboxLogTail = ref<Record<string, number>>({})
const sandboxDiagnostics = ref<Record<string, SandboxDiagnosticsView>>({})
const sandboxDiagnosticsOpen = ref<Record<string, boolean>>({})
const loadingSandboxDiagnostics = ref('')
const repairingSandbox = ref('')
const sandboxRepairActions = ref<Record<string, readonly string[]>>({})
const loadingSandboxLogs = ref('')
const loadingModelProxyAudit = ref('')
const loadingStats = ref('')
const sandboxRecipeCopied = ref(false)
const agentImageBuilding = ref(false)
const agentImageBuildMessage = ref('')
const agentImageBuildLines = ref<string[]>([])
const agentImageCheckMessage = ref('')
const agentImageChecking = ref(false)
let sandboxPullTimer: ReturnType<typeof setInterval> | undefined

const sandboxDraft = ref({
  name: createSandboxName(),
  teamToolsPolicy: 'worker' as 'none' | 'worker' | 'coordinator',
  agentId: 'opencode',
  image: 'node:24-bookworm',
  imageSource: 'daocloud',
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
  modelProxyMaxRequests: 0,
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
function recipeModelProxyCompatibility(recipe: SandboxAgentRecipe | undefined): ModelProxyRecipeConstraint | undefined {
  if (recipe === undefined || recipe.modelProxySupport.mode === 'unsupported') return undefined
  const protocols = recipe.modelProxySupport.protocols
  const maxRoutes = recipe.modelProxySupport.maxRoutes
  if ((protocols === undefined || protocols.length === 0) && maxRoutes === undefined) return undefined
  return {
    agentId: recipe.id,
    ...(protocols === undefined ? {} : { protocols }),
    ...(maxRoutes === undefined ? {} : { maxRoutes }),
  }
}
const routableAgentIdPreview = computed(() => {
  const recipe = selectedSandboxAgentRecipe.value
  if (recipe?.runtime === undefined) return undefined
  return `sandbox:${sandboxDraft.value.name || '<name>'}:${recipe.runtime.kind}`
})
const selectedSandboxModelProxyCredential = computed(() =>
  sandboxHostCredentials.value.find(item => item.id === sandboxDraft.value.modelProxyCredentialId))
const selectedSandboxModelProxyCredentials = computed(() =>
  sandboxDraft.value.modelProxyCredentialIds
    .map(id => sandboxHostCredentials.value.find(item => item.id === id))
    .filter((item): item is NonNullable<typeof item> => item !== undefined))
const selectedSandboxConvertCredential = computed(() =>
  sandboxHostCredentials.value.find(item => item.id === sandboxConvertDraft.value.credentialId))
const selectedSandboxConvertCredentials = computed(() =>
  sandboxConvertDraft.value.credentialIds
    .map(id => sandboxHostCredentials.value.find(item => item.id === id))
    .filter((item): item is NonNullable<typeof item> => item !== undefined))
const selectedSandboxRecreateCredentials = computed(() =>
  sandboxRecreateDraft.value.modelProxyCredentialIds
    .map(id => sandboxHostCredentials.value.find(item => item.id === id))
    .filter((item): item is NonNullable<typeof item> => item !== undefined))

function ensureOpenCodeGoSessionHeader(): void {
  sandboxDraft.value = {
    ...sandboxDraft.value,
    modelProxyHeaders: [...ensureOpenCodeSessionHeader(sandboxDraft.value.modelProxyHeaders)],
  }
}

function addModelProxyHeader(): void {
  sandboxDraft.value = {
    ...sandboxDraft.value,
    modelProxyHeaders: [...appendModelProxyHeader(sandboxDraft.value.modelProxyHeaders)],
  }
}

function removeModelProxyHeaderAt(index: number): void {
  sandboxDraft.value = {
    ...sandboxDraft.value,
    modelProxyHeaders: [...removeModelProxyHeader(sandboxDraft.value.modelProxyHeaders, index)],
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
  if (isOpenCodeGoBaseUrl(preset.url)) ensureOpenCodeGoSessionHeader()
}

function applyModelProxyUpstreamPreset(): void {
  const preset = MODEL_PROXY_UPSTREAM_OPTIONS.find(option => option.id === sandboxDraft.value.modelProxyUpstreamPreset)
  if (preset === undefined || preset.url === '') return
  sandboxDraft.value = { ...sandboxDraft.value, modelProxyUpstream: preset.url }
  if (isOpenCodeGoBaseUrl(preset.url)) ensureOpenCodeGoSessionHeader()
}

function markModelProxyUpstreamCustom(): void {
  sandboxDraft.value = { ...sandboxDraft.value, modelProxyUpstreamPreset: 'custom' }
}

function ensureConvertOpenCodeGoSessionHeader(): void {
  sandboxConvertDraft.value = {
    ...sandboxConvertDraft.value,
    headers: [...ensureOpenCodeSessionHeader(sandboxConvertDraft.value.headers)],
  }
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
  if (isOpenCodeGoBaseUrl(preset.url)) ensureConvertOpenCodeGoSessionHeader()
}

function applyConvertModelProxyUpstreamPreset(): void {
  const preset = MODEL_PROXY_UPSTREAM_OPTIONS.find(option => option.id === sandboxConvertDraft.value.upstreamPreset)
  if (preset === undefined || preset.url === '') return
  sandboxConvertDraft.value = { ...sandboxConvertDraft.value, upstream: preset.url }
  if (isOpenCodeGoBaseUrl(preset.url)) ensureConvertOpenCodeGoSessionHeader()
}

function addConvertModelProxyHeader(): void {
  sandboxConvertDraft.value = {
    ...sandboxConvertDraft.value,
    headers: [...appendModelProxyHeader(sandboxConvertDraft.value.headers)],
  }
}

function removeConvertModelProxyHeaderAt(index: number): void {
  sandboxConvertDraft.value = {
    ...sandboxConvertDraft.value,
    headers: [...removeModelProxyHeader(sandboxConvertDraft.value.headers, index)],
  }
}

function openSandboxConvert(sandbox: SandboxView): void {
  if (sandboxBatchRunning.value) return
  if (sandbox.status === 'running') {
    sandboxError.value = '请先 Stop sandbox，再执行 model-proxy 转换。'
    return
  }
  const recipe = sandboxAgentRecipes.value.find(item => item.id === sandbox.agentId)
  sandboxConvertTarget.value = sandbox.name
  sandboxConvertError.value = ''
  sandboxConvertDraft.value = {
    credentialId: sandboxHostCredentials.value[0]?.id ?? '',
    credentialIds: sandboxHostCredentials.value.length === 0 ? [] : [sandboxHostCredentials.value[0]!.id],
    upstreamPreset: 'openai',
    upstream: 'https://api.openai.com/v1',
    headers: [{ name: '', value: '' }],
    models: '',
    maxRequests: 0,
    maxTotalTokens: 0,
    maxEstimatedCostUsd: 0,
    autoConfigureAgent: true,
    expectedBinary: recipe?.binary ?? '',
  }
}

function buildConvertModelProxySpec(sandbox: SandboxView): NonNullable<SandboxSpec['modelProxy']> {
  const form = sandboxConvertDraft.value
  const recipe = sandboxAgentRecipes.value.find(item => item.id === sandbox.agentId)
  const compatibility = recipeModelProxyCompatibility(recipe)
  return buildConvertModelProxySpecValue({
    credentials: selectedSandboxConvertCredentials.value,
    legacyCredentialId: form.credentialId,
    hostCredentials: sandboxHostCredentials.value,
    upstream: form.upstream,
    models: form.models,
    maxRequests: form.maxRequests,
    maxTotalTokens: form.maxTotalTokens,
    maxEstimatedCostUsd: form.maxEstimatedCostUsd,
    autoConfigureAgent: form.autoConfigureAgent,
    ...(compatibility === undefined ? {} : { compatibility }),
  })
}

async function confirmSandboxConvert(sandbox: SandboxView): Promise<void> {
  if (sandboxLifecycleBusy.value !== '' || sandboxBatchRunning.value || sandboxConverting.value) return
  sandboxConvertError.value = ''
  let modelProxy: NonNullable<SandboxSpec['modelProxy']>
  try {
    modelProxy = buildConvertModelProxySpec(sandbox)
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
function sandboxRecreateImageSource(): SandboxImageSource | undefined {
  const sourceId = sandboxPreferences.value?.config.imageSource ?? 'official'
  return sandboxImageSources.value.find(source => source.id === sourceId)
}

async function refreshSandboxRecreateImageOptions(): Promise<void> {
  try {
    sandboxPreferences.value = await loadSandboxPreferences()
  } catch {
    // Keep the last known image list; selecting or inspecting an image still
    // validates it against the broker's Docker daemon.
  }
}

function openSandboxRecreate(sandbox: SandboxView): void {
  if (sandboxBatchRunning.value) return
  const recipe = sandboxRecipeForRecreate(sandboxAgentRecipes.value, sandbox)
  const currentProxyCredentialIds = sandbox.modelProxy?.routes?.map(route => route.credentialId)
    ?? (sandbox.modelProxy?.credentialId === undefined ? [] : [sandbox.modelProxy.credentialId])
  const buildVersion = sandbox.agentImage?.agentVersion ?? recipe?.version ?? ''
  const source = sandboxRecreateImageSource()
  const buildBaseImage = recipe === undefined
    ? ''
    : resolveSandboxImage(sandboxRecreateBuildBaseImage(recipe), source, false)
  sandboxRecreateImageDiscoverSeq += 1
  sandboxRecreateImageInspect.value = undefined
  sandboxRecreateImageDiscovering.value = false
  sandboxRecreateImageDiscoverMessage.value = ''
  sandboxRecreateExpectedImageAuto.value = false
  sandboxRecreateBuiltImages.value = []
  sandboxRecreateImageBuilding.value = false
  sandboxRecreateImageBuildMessage.value = ''
  sandboxRecreateImageBuildLines.value = []
  sandboxRecreateBuildTagManual.value = false
  sandboxRecreateImageBuild.value = {
    version: buildVersion,
    tag: recipe === undefined ? '' : sandboxRecreateImageTag(recipe, buildVersion),
    baseImage: buildBaseImage,
    noCache: false,
  }
  sandboxRecreateTarget.value = sandbox.name
  sandboxRecreateError.value = ''
  sandboxRecreateDraft.value = {
    image: sandbox.image ?? '',
    networkMode: sandbox.networkMode,
    expectedBinary: recipe?.binary ?? sandbox.agentImage?.binary ?? '',
    expectedImageId: '',
    cpus: '',
    memoryMb: '',
    pids: '',
    teamToolsPolicy: sandbox.agentRuntime?.teamToolsPolicy ?? '',
    modelProxyEnabled: false,
    modelProxyCredentialIds: currentProxyCredentialIds.filter(id =>
      sandboxHostCredentials.value.some(credential => credential.id === id)),
    modelProxyMaxRequests: 0,
    modelProxyMaxTotalTokens: 0,
    modelProxyMaxEstimatedCostUsd: 0,
    modelProxyAutoConfigureAgent: true,
    refreshSharedMounts: false,
    startAfterApply: true,
    busyPolicy: 'skip',
    confirmForce: false,
  }
  void refreshSandboxRecreateImageOptions()
  void discoverSandboxRecreateImage(sandbox)
}

function chooseSandboxRecreateImage(sandbox: SandboxView, image: string): void {
  const text = image.trim()
  sandboxRecreateDraft.value = {
    ...sandboxRecreateDraft.value,
    image: text,
    expectedImageId: '',
  }
  sandboxRecreateExpectedImageAuto.value = false
  sandboxRecreateImageInspect.value = undefined
  sandboxRecreateImageDiscoverSeq += 1
  sandboxRecreateImageDiscovering.value = false
  sandboxRecreateImageDiscoverMessage.value = ''
  if (text === '') return
  void discoverSandboxRecreateImage(sandbox)
}

/** A manual image edit invalidates any auto-discovered pin for the old image. */
function markSandboxRecreateImageChanged(sandbox: SandboxView): void {
  sandboxRecreateDraft.value = {
    ...sandboxRecreateDraft.value,
    expectedImageId: '',
  }
  sandboxRecreateExpectedImageAuto.value = false
  void discoverSandboxRecreateImage(sandbox)
}

function markSandboxRecreateExpectedImageManual(): void {
  sandboxRecreateExpectedImageAuto.value = false
}

function updateSandboxRecreateBuildVersion(version: string): void {
  const recipe = sandboxRecreateRecipe.value
  sandboxRecreateImageBuild.value = {
    ...sandboxRecreateImageBuild.value,
    version,
    ...(recipe !== undefined && !sandboxRecreateBuildTagManual.value
      ? { tag: sandboxRecreateImageTag(recipe, version) }
      : {}),
  }
}

/**
 * Discover the current local image SHA/labels for the recreate wizard.
 * When the image tag now points at a different image ID than the sandbox pin,
 * the new ID is filled explicitly so the user can confirm the pin update.
 */
async function discoverSandboxRecreateImage(sandbox: SandboxView): Promise<void> {
  const image = sandboxRecreateDraft.value.image.trim()
  const seq = ++sandboxRecreateImageDiscoverSeq
  sandboxRecreateImageInspect.value = undefined
  sandboxRecreateImageDiscoverMessage.value = ''
  if (image === '') {
    if (sandboxRecreateExpectedImageAuto.value) {
      sandboxRecreateDraft.value = { ...sandboxRecreateDraft.value, expectedImageId: '' }
      sandboxRecreateExpectedImageAuto.value = false
    }
    sandboxRecreateImageDiscovering.value = false
    return
  }
  sandboxRecreateImageDiscovering.value = true
  try {
    const result = await inspectSandboxImage({ image })
    if (seq !== sandboxRecreateImageDiscoverSeq) return
    sandboxRecreateImageInspect.value = result
    const metadata = result.metadata
    const localId = metadata?.imageId
    if (!result.available || localId === undefined) {
      if (sandboxRecreateExpectedImageAuto.value) {
        sandboxRecreateDraft.value = { ...sandboxRecreateDraft.value, expectedImageId: '' }
        sandboxRecreateExpectedImageAuto.value = false
      }
      sandboxRecreateImageDiscoverMessage.value = result.detail
        ?? `本地镜像 ${image} 未返回 image ID；可先拉取/构建镜像，或手动填写固定 image ID。`
      return
    }
    sandboxRecreateDraft.value = {
      ...sandboxRecreateDraft.value,
      expectedImageId: localId,
    }
    sandboxRecreateExpectedImageAuto.value = true
    const boundId = sandbox.agentImage?.imageId
    const recipe = sandboxRecipeForRecreate(sandboxAgentRecipes.value, sandbox)
    const expectedRevision = recipe?.expectedAssetRevision
    const staleRevision = expectedRevision !== undefined
      && expectedRevision !== ''
      && metadata?.assetRevision !== expectedRevision
    const provenance = metadata?.agentId === undefined
      ? ''
      : ` · ${metadata.agentId}@${metadata.agentVersion ?? '?'}`
    const asset = metadata?.assetRevision === undefined
      ? ''
      : ` · assets ${metadata.assetRevision.slice(0, 12)}…`
    const drift = boundId !== undefined && boundId !== localId
      ? `检测到本地镜像已更新：当前绑定 ${boundId.slice(0, 19)}… → 本地 ${localId.slice(0, 19)}…；已自动填入固定 image ID，确认重建后会更新 pin。`
      : boundId === localId
        ? `本地 image ID 与当前绑定一致：${localId.slice(0, 19)}…${provenance}${asset}`
        : `已自动发现本地 image ID：${localId.slice(0, 19)}…${provenance}${asset}`
    const staleWarning = staleRevision
      ? ` 当前镜像未匹配 Companion 期望的 asset revision ${expectedRevision.slice(0, 12)}…，可在下方构建新镜像后再重建 sandbox。`
      : recipe?.imageBuildMode === 'runtime-worker' && metadata?.assetRevision === undefined
        ? ' 当前镜像未声明 she.agent.asset-revision，可能是旧构建。'
        : ''
    const recipeWarning = recipe !== undefined
      && metadata?.agentId !== undefined
      && metadata.agentId !== recipe.id
      ? ` 镜像内 Agent recipe 为 ${metadata.agentId}，与 sandbox recipe ${recipe.id} 不一致，请确认不会混用镜像。`
      : ''
    sandboxRecreateImageDiscoverMessage.value = `${drift}${staleWarning}${recipeWarning}`
  } catch (cause) {
    if (seq !== sandboxRecreateImageDiscoverSeq) return
    sandboxRecreateImageDiscoverMessage.value = `自动发现 image ID 失败：${cause instanceof Error ? cause.message : String(cause)}`
  } finally {
    if (seq === sandboxRecreateImageDiscoverSeq) sandboxRecreateImageDiscovering.value = false
  }
}

function sandboxRecreateAgentImagePin(
  sandbox: SandboxView,
  expectedImageId: string,
): SandboxAgentImagePin | undefined {
  if (expectedImageId === '') return undefined
  const inspected = sandboxRecreateImageInspect.value
  const discovered = inspected?.available === true && inspected.metadata?.imageId === expectedImageId
    ? inspected.metadata
    : undefined
  const prior = sandbox.agentImage?.imageId === expectedImageId ? sandbox.agentImage : undefined
  const source = discovered ?? prior
  return {
    expectedImageId,
    ...(source?.imageDigest === undefined ? {} : { expectedImageDigest: source.imageDigest }),
    ...(source?.agentId === undefined ? {} : { expectedAgentId: source.agentId }),
    ...(source?.agentVersion === undefined ? {} : { expectedVersion: source.agentVersion }),
    ...(source?.assetRevision === undefined ? {} : { expectedAssetRevision: source.assetRevision }),
    ...(source?.agentId !== undefined && source?.agentVersion !== undefined ? { requireMetadata: true } : {}),
  }
}

/**
 * Build a fresh worker/agent image from the sandbox's managed recipe using
 * Companion's existing `agent-image-build` job, then auto-select it and
 * discover its immutable local image ID.
 */
async function buildSandboxRecreateImage(sandbox: SandboxView): Promise<void> {
  const recipe = sandboxRecreateRecipe.value
  if (recipe === undefined || sandboxRecreateImageBuilding.value) return
  const build = sandboxRecreateImageBuild.value
  const version = build.version.trim()
  const tag = build.tag.trim()
  const baseImage = build.baseImage.trim()
  sandboxRecreateError.value = ''
  if (version === '') {
    sandboxRecreateError.value = '构建版本不能为空。'
    return
  }
  if (!/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(version)) {
    sandboxRecreateError.value = '构建版本格式无效。'
    return
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,299}$/.test(tag)) {
    sandboxRecreateError.value = '新镜像 tag 格式无效。'
    return
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,299}$/.test(baseImage)) {
    sandboxRecreateError.value = '基础镜像格式无效。'
    return
  }
  sandboxRecreateImageBuilding.value = true
  sandboxRecreateImageBuildMessage.value = '正在启动新镜像构建…'
  sandboxRecreateImageBuildLines.value = []
  try {
    const job = await startJob('agent-image-build', {
      agentId: recipe.id,
      version,
      baseImage,
      tag,
      ...(build.noCache ? { noCache: true } : {}),
    })
    let exitCode: number | undefined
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
      sandboxRecreateImageBuildLines.value = [...sandboxRecreateImageBuildLines.value.slice(-40), line]
      sandboxRecreateImageBuildMessage.value = line
      if (event.type === 'done') {
        exitCode = event.exitCode
        break
      }
    }
    if (exitCode !== 0) {
      throw new Error(exitCode === undefined
        ? '镜像构建事件流提前结束，未收到完成事件。'
        : `新镜像构建失败（exit ${String(exitCode)}）。`)
    }
    sandboxRecreateBuiltImages.value = [...new Set([...sandboxRecreateBuiltImages.value, tag])]
    sandboxRecreateDraft.value = {
      ...sandboxRecreateDraft.value,
      image: tag,
      expectedImageId: '',
    }
    sandboxRecreateExpectedImageAuto.value = false
    await loadCreateContext()
    await discoverSandboxRecreateImage(sandbox)
    sandboxRecreateImageBuildMessage.value = `已构建并选用新镜像 ${tag}；请核对 image ID 与 asset revision 后再点击“应用设置并重建”。`
  } catch (cause) {
    sandboxRecreateError.value = `新镜像构建失败：${cause instanceof Error ? cause.message : String(cause)}`
    sandboxRecreateImageBuildMessage.value = sandboxRecreateError.value
  } finally {
    sandboxRecreateImageBuilding.value = false
  }
}

function parseOptionalResource(value: string, label: string, integer: boolean): number | undefined {
  const text = value.trim()
  if (text === '') return undefined
  const number = Number(text)
  if (!Number.isFinite(number) || number <= 0 || (integer && !Number.isInteger(number))) {
    throw new Error(`${label} 必须是正${integer ? '整数' : '数'}。`)
  }
  return number
}

function toggleSandboxRecreateModelProxyCredential(id: string, checked: boolean): void {
  const current = sandboxRecreateDraft.value.modelProxyCredentialIds
  sandboxRecreateDraft.value.modelProxyCredentialIds = checked
    ? [...new Set([...current, id])]
    : current.filter(item => item !== id)
}

function buildSandboxRecreateModelProxySpec(sandbox: SandboxView): NonNullable<SandboxSpec['modelProxy']> {
  const form = sandboxRecreateDraft.value
  const recipe = sandboxRecipeForRecreate(sandboxAgentRecipes.value, sandbox)
  const compatibility = recipeModelProxyCompatibility(recipe)
  return buildCreateModelProxySpec({
    credentials: selectedSandboxRecreateCredentials.value,
    legacyCredentialId: '',
    hostCredentials: sandboxHostCredentials.value,
    maxRequests: form.modelProxyMaxRequests,
    maxTotalTokens: form.modelProxyMaxTotalTokens,
    maxEstimatedCostUsd: form.modelProxyMaxEstimatedCostUsd,
    autoConfigureAgent: form.modelProxyAutoConfigureAgent,
    ...(compatibility === undefined ? {} : { compatibility }),
  })
}

async function confirmSandboxRecreate(sandbox: SandboxView): Promise<void> {
  if (sandboxLifecycleBusy.value !== '' || sandboxBatchRunning.value || sandboxRecreating.value) return
  if (sandboxRecreateImageBuilding.value) {
    sandboxRecreateError.value = '镜像构建尚未完成，请等待构建结束再重建 sandbox。'
    return
  }
  if (sandboxRecreateImageDiscovering.value) {
    sandboxRecreateError.value = '正在检测本地镜像 image ID，请稍候再确认。'
    return
  }
  const draft = sandboxRecreateDraft.value
  const image = draft.image.trim()
  if (image === '') {
    sandboxRecreateError.value = '镜像不能为空。'
    return
  }
  if (draft.busyPolicy === 'force' && !draft.confirmForce) {
    sandboxRecreateError.value = 'busyPolicy=force 需要勾选强制中断确认。'
    return
  }
  const targetMode = draft.networkMode
  const crossingNetworkMode = targetMode !== sandbox.networkMode
  const sourceUsesProxy = sandbox.networkMode === 'model-proxy' || sandbox.networkMode === 'egress-proxy'
  const targetUsesProxy = targetMode === 'model-proxy' || targetMode === 'egress-proxy'
  let nextModelProxy: NonNullable<SandboxSpec['modelProxy']> | undefined
  if (draft.modelProxyEnabled) {
    if (!targetUsesProxy) {
      sandboxRecreateError.value = sourceUsesProxy
        ? '目标网络模式不是 model-proxy / egress-proxy，不能同时提交 Model Proxy 配置；迁移出代理族时会自动清理托管配置。'
        : '当前和目标的网络模式都不在 model-proxy / egress-proxy 网络模式族，不能更新 Model Proxy；请先选择代理网络模式。'
      return
    }
    try {
      nextModelProxy = buildSandboxRecreateModelProxySpec(sandbox)
    } catch (cause) {
      sandboxRecreateError.value = cause instanceof Error ? cause.message : String(cause)
      return
    }
  }
  if (crossingNetworkMode && targetUsesProxy && !sourceUsesProxy && nextModelProxy === undefined) {
    sandboxRecreateError.value = `迁移到 ${targetMode} 需要启用并配置至少一个 Model Proxy Provider Route。`
    return
  }
  const warning = crossingNetworkMode
    ? `将 ${sandbox.name} 从 ${sandbox.networkMode} 事务迁移到 ${targetMode}？home/cache/inbox/outbox/workspace 与共享挂载数据保留；`
      + '旧容器、内部网络与 sidecar 会先停止并在目标拓扑验证成功后才撤销旧 capability；'
      + '任一阶段失败会恢复旧容器、网络、sidecar、token/routes 文件与 Agent 托管非 secret 配置。'
    : `应用设置并重建 ${sandbox.name} 的容器？home/cache/inbox/outbox/workspace 保留；`
      + '运行中的容器会先停止，失败时按 M1 事务回滚。'
      + (nextModelProxy === undefined
        ? 'model-proxy 配置保持不变。'
        : 'Model Proxy 路由会先签发新 capability 并更新 Agent 非 secret 配置，仅在新容器启动成功后撤销旧 capability；失败会恢复旧配置与旧 capability。')
  if (!window.confirm(warning)) return
  sandboxRecreating.value = true
  sandboxLifecycleBusy.value = `recreate:${sandbox.name}`
  sandboxRecreateError.value = ''
  try {
    const expectedBinary = draft.expectedBinary.trim()
    const expectedImageId = draft.expectedImageId.trim()
    if (expectedImageId !== '' && !/^sha256:[a-f0-9]{64}$/.test(expectedImageId)) {
      throw new Error('固定 image ID 必须匹配 sha256:<64 lowercase hex>。')
    }
    const cpus = parseOptionalResource(draft.cpus, 'CPU', false)
    const memoryMb = parseOptionalResource(draft.memoryMb, '内存 MB', true)
    const pids = parseOptionalResource(draft.pids, 'PIDs', true)
    const resources = {
      ...(cpus === undefined ? {} : { cpus }),
      ...(memoryMb === undefined ? {} : { memoryMb }),
      ...(pids === undefined ? {} : { pids }),
    }
    const agentImage = sandboxRecreateAgentImagePin(sandbox, expectedImageId)

    let skippedReason: string | undefined
    if (crossingNetworkMode) {
      const migrated = await migrateSandboxNetwork(sandbox.name, {
        networkMode: targetMode,
        image,
        ...(nextModelProxy === undefined ? {} : { modelProxy: nextModelProxy }),
        ...(expectedBinary === '' ? {} : { expectedBinary }),
        ...(Object.keys(resources).length === 0 ? {} : { resources }),
        ...(draft.teamToolsPolicy === '' ? {} : { agentRuntime: { teamToolsPolicy: draft.teamToolsPolicy } }),
        ...(agentImage === undefined ? {} : { agentImage }),
        refreshSharedMounts: draft.refreshSharedMounts,
        startAfterMigration: draft.startAfterApply,
        busyPolicy: draft.busyPolicy,
        ...(draft.busyPolicy === 'force' ? { confirmForce: draft.confirmForce } : {}),
      })
      if (migrated.status === 'skipped') skippedReason = migrated.reason ?? 'Agent 正在忙碌'
    } else {
      const applied = await applySandboxSettings(sandbox.name, {
        settings: {
          image,
          ...(expectedBinary === '' ? {} : { expectedBinary }),
          ...(Object.keys(resources).length === 0 ? {} : { resources }),
          ...(draft.teamToolsPolicy === '' ? {} : { agentRuntime: { teamToolsPolicy: draft.teamToolsPolicy } }),
          ...(nextModelProxy === undefined ? {} : { modelProxy: nextModelProxy }),
          ...(agentImage === undefined ? {} : { agentImage }),
        },
        refreshSharedMounts: draft.refreshSharedMounts,
        startAfterApply: draft.startAfterApply,
        // This panel is explicitly an apply-and-recreate action. Without the
        // flag, a missing container or an unchanged old-image rebuild would
        // become a no-op in broker apply-settings.
        forceRecreate: true,
        busyPolicy: draft.busyPolicy,
        ...(draft.busyPolicy === 'force' ? { confirmForce: draft.confirmForce } : {}),
      })
      if (applied.status === 'skipped') skippedReason = applied.reason ?? 'Agent 正在忙碌'
    }
    if (skippedReason !== undefined) {
      sandboxRecreateError.value = `未应用：${skippedReason}`
      await refresh()
      return
    }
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

const sandboxImageSources = computed<readonly SandboxImageSource[]>(() => sandboxPreferences.value?.imageSources ?? [
  {
    id: 'daocloud',
    label: 'DaoCloud 镜像代理（docker.m.daocloud.io）',
    registryPrefix: 'docker.m.daocloud.io',
    description: '默认使用第三方 Docker Hub 镜像代理；镜像内容与可用性由该服务提供方负责。',
  },
  {
    id: '1ms',
    label: '1ms.run 镜像代理（docker.1ms.run）',
    registryPrefix: 'docker.1ms.run',
    description: '第三方 Docker Hub 镜像代理。',
  },
  {
    id: '1panel',
    label: '1Panel 镜像代理（docker.1panel.live）',
    registryPrefix: 'docker.1panel.live',
    description: '第三方 Docker Hub 镜像代理。',
  },
  {
    id: 'official',
    label: 'Docker Hub 官方源',
    registryPrefix: null,
    description: '直接使用 docker.io；需要能访问 registry-1.docker.io。',
  },
])
const sandboxRecreateSandbox = computed(() => sandboxes.value.find(sandbox => sandbox.name === sandboxRecreateTarget.value))
const sandboxRecreateRecipe = computed(() => {
  const sandbox = sandboxRecreateSandbox.value
  return sandbox === undefined ? undefined : sandboxRecipeForRecreate(sandboxAgentRecipes.value, sandbox)
})
const sandboxRecreateLocalImageOptions = computed<readonly string[]>(() => {
  const sandbox = sandboxRecreateSandbox.value
  if (sandbox === undefined) return []
  return sandboxRecreateImageCandidates({
    sandbox,
    recipe: sandboxRecreateRecipe.value,
    localImages: sandboxPreferences.value?.localImages ?? [],
    extraImages: [sandboxRecreateDraft.value.image, ...sandboxRecreateBuiltImages.value],
  })
})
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
  invalidateQueries()
  try {
    const result = await loadSandboxes()
    brokerHealth.value = result.health
    sandboxes.value = result.sandboxes
    if (sandboxCreateOpen.value && sandboxes.value.some(sandbox => sandbox.name === sandboxDraft.value.name)) {
      sandboxDraft.value = { ...sandboxDraft.value, name: createSandboxName() }
    }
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
    const availableSources = preferences.value.imageSources ?? []
    const fallbackSource = availableSources.find(source => source.id !== 'official')?.id ?? availableSources[0]?.id ?? 'daocloud'
    if (!sandboxImageSourceInitialized) {
      sandboxDraft.value.imageSource = preferences.value.config.imageSource
      sandboxImageSourceInitialized = true
    } else if (!availableSources.some(source => source.id === sandboxDraft.value.imageSource)) {
      sandboxDraft.value.imageSource = fallbackSource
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
    agentPreinstalled: recipe.imageBuildMode === 'runtime-worker',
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

function toggleConvertModelProxyCredential(id: string, checked: boolean): void {
  const current = sandboxConvertDraft.value.credentialIds
  sandboxConvertDraft.value.credentialIds = checked
    ? [...new Set([...current, id])]
    : current.filter(item => item !== id)
  if (sandboxConvertDraft.value.credentialIds.length > 0) {
    sandboxConvertDraft.value.credentialId = sandboxConvertDraft.value.credentialIds[0]!
  }
}

function sandboxModelProxyRoutes() {
  const form = sandboxDraft.value
  const compatibility = recipeModelProxyCompatibility(selectedSandboxAgentRecipe.value)
  return buildModelProxyRoutes({
    credentials: selectedSandboxModelProxyCredentials.value,
    legacyCredentialId: form.modelProxyCredentialId,
    hostCredentials: sandboxHostCredentials.value,
    maxRequests: form.modelProxyMaxRequests,
    maxTotalTokens: form.modelProxyMaxTotalTokens,
    maxEstimatedCostUsd: form.modelProxyMaxEstimatedCostUsd,
    ...(compatibility === undefined ? {} : { compatibility }),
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

async function openSandboxBatch(mode: 'restart' | 'recreate' | 'stop'): Promise<void> {
  if (sandboxLifecycleBusy.value !== '' || sandboxBatchRunning.value) return
  sandboxBatchMode.value = mode
  sandboxBatchScope.value = 'all'
  sandboxBatchTeamGroupId.value = ''
  sandboxBatchBusyPolicy.value = 'skip'
  sandboxBatchRefreshSharedMounts.value = mode === 'recreate'
  sandboxBatchStartAfterRecreate.value = true
  sandboxBatchConfirmForce.value = false
  sandboxBatchError.value = ''
  sandboxBatchResult.value = null
  sandboxBatchOpen.value = true
  try {
    sandboxTeamGroups.value = (await loadAgentGroups()).filter(group => group.kind === 'team')
  } catch {
    sandboxTeamGroups.value = []
  }
}

async function runSandboxBatch(): Promise<void> {
  if (sandboxBatchRunning.value) return
  if (sandboxBatchScope.value === 'team' && sandboxBatchTeamGroupId.value.trim() === '') {
    sandboxBatchError.value = '请选择 Team。'
    return
  }
  if (sandboxBatchBusyPolicy.value === 'force' && !sandboxBatchConfirmForce.value) {
    sandboxBatchError.value = 'force 会中断忙碌 Agent 的当前工作，请先勾选二次确认。'
    return
  }
  const modeLabel = sandboxBatchModeLabel.value
  const scopeLabel = sandboxBatchScope.value === 'all'
    ? '全部 sandbox'
    : `Team ${sandboxTeamGroups.value.find(group => group.id === sandboxBatchTeamGroupId.value)?.name ?? sandboxBatchTeamGroupId.value}`
  if (!window.confirm(`${modeLabel}${scopeLabel}？\n\nbusyPolicy=${sandboxBatchBusyPolicy.value}${sandboxBatchMode.value === 'recreate' ? `；刷新 shared mounts=${String(sandboxBatchRefreshSharedMounts.value)}` : ''}。\n单条失败不会中断其他 sandbox。`)) {
    return
  }
  sandboxBatchRunning.value = true
  sandboxBatchError.value = ''
  sandboxBatchResult.value = null
  try {
    sandboxBatchResult.value = await batchLifecycleSandboxes({
      mode: sandboxBatchMode.value,
      scope: sandboxBatchScope.value === 'all'
        ? { kind: 'all' }
        : { kind: 'team', teamGroupId: sandboxBatchTeamGroupId.value.trim() },
      busyPolicy: sandboxBatchBusyPolicy.value,
      ...(sandboxBatchMode.value === 'recreate'
        ? {
            refreshSharedMounts: sandboxBatchRefreshSharedMounts.value,
            startAfterRecreate: sandboxBatchStartAfterRecreate.value,
          }
        : {}),
      ...(sandboxBatchBusyPolicy.value === 'force' ? { confirmForce: true } : {}),
    })
    await refresh()
  } catch (cause) {
    sandboxBatchError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    sandboxBatchRunning.value = false
  }
}

async function sandboxLifecycle(sandbox: SandboxView, action: 'start' | 'stop' | 'restart'): Promise<void> {
  if (sandboxLifecycleBusy.value !== '' || sandboxBatchRunning.value) return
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
  if (sandboxLifecycleBusy.value !== '' || sandboxBatchRunning.value) return
  sandboxDeleteTarget.value = sandbox.name
  sandboxDeletePurge.value = false
  sandboxError.value = ''
}

async function confirmSandboxDelete(sandbox: SandboxView): Promise<void> {
  if (sandboxLifecycleBusy.value !== '' || sandboxBatchRunning.value) return
  const purge = sandboxDeletePurge.value
  const warning = purge
    ? `永久删除 sandbox ${sandbox.name} 及其持久数据？容器、网络和 SHE_HOME/sandboxes/${sandbox.name} 都会被删除。外部 Workspace 不会删除。`
    : `删除 sandbox ${sandbox.name}？容器和网络会删除，但持久数据目录会保留。外部 Workspace 不会删除。`
  if (!window.confirm(warning)) return
  sandboxLifecycleBusy.value = `destroy:${sandbox.name}`
  sandboxError.value = ''
  try {
    await destroySandbox(sandbox.name, !purge)
    let teamCleanupError = ''
    const teamGroupId = sandbox.labels?.['she.team.groupId']
    if (teamGroupId !== undefined && teamGroupId !== '' && sandbox.agentRuntime !== undefined) {
      const agentId = `sandbox:${sandbox.name}:${sandbox.agentRuntime.kind}`
      try {
        await removeAgentGroupMember(teamGroupId, agentId)
      } catch (cause) {
        teamCleanupError = `sandbox 已删除，但 Team 成员关系清理失败：${cause instanceof Error ? cause.message : String(cause)}`
      }
    }
    sandboxDeleteTarget.value = ''
    sandboxDeletePurge.value = false
    await refresh()
    if (teamCleanupError !== '') sandboxError.value = teamCleanupError
    else sandboxError.value = ''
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
      ...(recipe.expectedAssetRevision === undefined
        ? {}
        : { expectedAssetRevision: recipe.expectedAssetRevision }),
    })
    const metadata = result.metadata
    const provenance = metadata === undefined
      ? ' · 未声明 SHE 构建元数据（可能是外部/手工镜像）'
      : ` · ${metadata.agentId ?? recipe.id}@${metadata.agentVersion ?? '?'}`
        + `${metadata.imageId === undefined ? '' : ` · ${metadata.imageId.slice(0, 19)}…`}`
        + `${metadata.modelProxyMode === undefined ? '' : ` · model-proxy ${metadata.modelProxyMode}`}`
        + `${metadata.modelProxyCompatible === true ? ' · compatible' : ''}`
        + `${metadata.assetRevision === undefined ? '' : ` · assets ${metadata.assetRevision.slice(0, 12)}…`}`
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
    const baseImage = resolveSandboxImage(
      recipe.imageBuildMode === 'runtime-worker' ? (recipe.imageBuildBaseImage ?? 'node:24-bookworm') : recipe.image,
      selectedImageSource,
      false,
    )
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

function toggleSandboxCreateForm(): void {
  if (!sandboxCreateOpen.value && sandboxes.value.some(sandbox => sandbox.name === sandboxDraft.value.name)) {
    sandboxDraft.value = { ...sandboxDraft.value, name: createSandboxName() }
  }
  sandboxCreateOpen.value = !sandboxCreateOpen.value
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
    const recipeImageAlreadyLocal = recipe !== undefined
      && draft.image.trim() === recipe.image
      && (sandboxPreferences.value?.localImages ?? []).includes(recipe.image)
    if (preinstalledImageMode && recipe !== undefined && draft.image.trim() === recipe.image && !recipeImageAlreadyLocal) {
      sandboxPullStage.value = recipe.imageBuildMode === 'runtime-worker'
        ? `本地没有 ${recipe.image}，正在构建 ${recipe.label} runtime worker 镜像…`
        : `当前镜像不包含 Agent，正在自动构建预装 ${recipe.binary} 的本地镜像…`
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
        ...(recipe.expectedAssetRevision === undefined
          ? {}
          : { expectedAssetRevision: recipe.expectedAssetRevision }),
      })
      let agentCheck = await checkImage()
      const assetRevisionMismatch = agentCheck.issues.some(issue => issue.startsWith('asset revision mismatch'))
      if (!agentCheck.available || assetRevisionMismatch) {
        sandboxPullStage.value = !agentCheck.available
          ? `镜像 ${resolvedImage} 未通过 Agent 校验，正在无缓存重建受管本地镜像…`
          : `镜像 ${resolvedImage} 的 runtime 资产 revision 已过期，正在无缓存重建…`
        const rebuiltTag = await buildPreinstalledAgentImage(true)
        if (rebuiltTag === undefined) {
          throw new Error(`镜像 ${resolvedImage} 中没有找到 Agent binary “${recipe.binary}”，自动重建也失败；${agentCheck.detail ?? agentCheck.issues.join('；')}`)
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
          ...(metadata.assetRevision === undefined ? {} : { expectedAssetRevision: metadata.assetRevision }),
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
      const compatibility = recipeModelProxyCompatibility(recipe)
      modelProxySpec = buildCreateModelProxySpec({
        credentials: selectedSandboxModelProxyCredentials.value,
        legacyCredentialId: draft.modelProxyCredentialId,
        hostCredentials: sandboxHostCredentials.value,
        maxRequests: draft.modelProxyMaxRequests,
        maxTotalTokens: draft.modelProxyMaxTotalTokens,
        maxEstimatedCostUsd: draft.modelProxyMaxEstimatedCostUsd,
        autoConfigureAgent: draft.modelProxyAutoConfigureAgent,
        ...(compatibility === undefined ? {} : { compatibility }),
      })
    }
    sandboxPullStage.value = '创建 sandbox 容器…'
    await createSandbox({
      name: draft.name,
      // Sandbox protocol v1 execution metadata; AgentRole is no longer a
      // user-selectable Team permission field.
      role: 'utility',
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
          teamToolsPolicy: draft.teamToolsPolicy,
        },
      }),
    })
    if (recipe !== undefined && !draft.agentPreinstalled) void monitorAgentBootstrap(draft.name, recipe, resolvedVersion)
    sandboxDraft.value = { ...sandboxDraft.value, name: createSandboxName() }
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
  if (sandboxLifecycleBusy.value !== '' || sandboxBatchRunning.value) return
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
  if (sandboxLifecycleBusy.value !== '' || sandboxBatchRunning.value) return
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
    case 'sandbox.model_proxy_sidecar_recreated': return '重建 model-proxy sidecar'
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

const modelProxyHealthChecking = ref(false)

async function refreshAllModelProxyHealth(): Promise<void> {
  if (modelProxyHealthChecking.value) return
  const targets = sandboxes.value.filter(sandbox => sandbox.modelProxy !== undefined)
  if (targets.length === 0) return
  modelProxyHealthChecking.value = true
  try {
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
  } finally {
    modelProxyHealthChecking.value = false
  }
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

async function fetchSandboxLogs(sandbox: SandboxView): Promise<void> {
  if (loadingSandboxLogs.value !== '') return
  loadingSandboxLogs.value = sandbox.name
  sandboxError.value = ''
  try {
    const tail = sandboxLogTail.value[sandbox.name] ?? 200
    const logs = await loadSandboxLogs(sandbox.name, tail)
    sandboxLogs.value = { ...sandboxLogs.value, [sandbox.name]: logs }
  } catch (cause) {
    sandboxError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loadingSandboxLogs.value = ''
  }
}

async function toggleSandboxLogs(sandbox: SandboxView): Promise<void> {
  const open = sandboxLogsOpen.value[sandbox.name] === true
  sandboxLogsOpen.value = { ...sandboxLogsOpen.value, [sandbox.name]: !open }
  if (open) return
  await fetchSandboxLogs(sandbox)
}

async function changeSandboxLogTail(sandbox: SandboxView, value: string): Promise<void> {
  const tail = Number(value)
  const claimed = Number.isInteger(tail) && tail >= 1 && tail <= 1_000 ? tail : 200
  sandboxLogTail.value = { ...sandboxLogTail.value, [sandbox.name]: claimed }
  if (sandboxLogsOpen.value[sandbox.name] === true) await fetchSandboxLogs(sandbox)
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
  void refresh()
  void loadRecipes()
  void loadCreateContext()
})
onBeforeUnmount(() => {
  if (sandboxPullTimer !== undefined) clearInterval(sandboxPullTimer)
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
          <strong>{{ brokerOnline ? 'Sandbox 操作失败' : 'Sandbox broker 不可用' }}</strong>
          <p>{{ sandboxError }}</p>
          <template v-if="!brokerOnline">
            <pre><code>{{ BROKER_COMMANDS.join('\n') }}</code></pre>
            <button class="primary" @click="$emit('openSetup')">打开 Install & Doctor</button>
          </template>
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
              <button class="primary" @click="toggleSandboxCreateForm">{{ sandboxCreateOpen ? '取消创建' : '新建 Sandbox' }}</button>
              <button class="secondary" :disabled="!brokerOnline || sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="openSandboxBatch('restart')">重启全部</button>
              <button class="secondary" :disabled="!brokerOnline || sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="openSandboxBatch('recreate')">重建全部</button>
              <button class="secondary" :disabled="!brokerOnline || sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="openSandboxBatch('stop')">停止全部</button>
              <button class="secondary" :disabled="refreshing" @click="refresh">{{ refreshing ? '刷新中…' : '刷新' }}</button>
              <button class="secondary" :disabled="modelProxyHealthChecking" @click="refreshAllModelProxyHealth">
                {{ modelProxyHealthChecking ? '检查 Proxy…' : '刷新 Proxy 健康' }}
              </button>
            </div>
          </div>
          <div v-if="sandboxBatchOpen" class="sandbox-delete-panel">
            <strong>批量{{ sandboxBatchModeLabel }} Sandbox</strong>
            <p class="muted small-note">
              控制面执行逐项忙碌检查、全局锁与审计；单个失败不会中断整批。
              restart 保持镜像/env；recreate 使用当前镜像重建 main container 并可刷新 shared mounts；stop 仅停止运行中的容器（不删除数据），供解除共享挂载/释放资源前使用。
              model-proxy capability/sidecar 会随 start/restart 自动核验。
            </p>
            <div class="settings-grid">
              <label>
                范围
                <select v-model="sandboxBatchScope" :disabled="sandboxBatchRunning">
                  <option value="all">全部 sandbox</option>
                  <option value="team">指定 Team 成员</option>
                </select>
              </label>
              <label v-if="sandboxBatchScope === 'team'">
                Team
                <select v-model="sandboxBatchTeamGroupId" :disabled="sandboxBatchRunning">
                  <option value="">选择 Team</option>
                  <option v-for="group in sandboxTeamGroups" :key="group.id" :value="group.id">{{ group.name }} · {{ group.id }}</option>
                </select>
              </label>
              <label>
                忙碌策略
                <select v-model="sandboxBatchBusyPolicy" :disabled="sandboxBatchRunning">
                  <option value="skip">skip · 跳过忙碌 Agent</option>
                  <option value="wait">wait · 等待空闲</option>
                  <option value="force">force · 强制（需二次确认）</option>
                </select>
              </label>
            </div>
            <template v-if="sandboxBatchMode === 'recreate'">
              <label class="check-row"><input v-model="sandboxBatchRefreshSharedMounts" type="checkbox" :disabled="sandboxBatchRunning" /> 重建前按当前 Team 关系刷新 per-Agent shared mounts</label>
              <label class="check-row"><input v-model="sandboxBatchStartAfterRecreate" type="checkbox" :disabled="sandboxBatchRunning" /> 原本 stopped 的 sandbox 重建后启动（原本 running 的始终恢复运行）</label>
            </template>
            <label v-if="sandboxBatchBusyPolicy === 'force'" class="check-row">
              <input v-model="sandboxBatchConfirmForce" type="checkbox" :disabled="sandboxBatchRunning" />
              我已知晓 force 会中断忙碌 Agent 的当前任务
            </label>
            <p v-if="sandboxBatchError" class="error-text">{{ sandboxBatchError }}</p>
            <div class="job-actions">
              <button class="primary" :disabled="sandboxBatchRunning" @click="runSandboxBatch">
                {{ sandboxBatchRunning ? '批量执行中…' : `确认${sandboxBatchModeLabel}` }}
              </button>
              <button class="secondary" :disabled="sandboxBatchRunning" @click="sandboxBatchOpen = false">关闭</button>
            </div>
            <div v-if="sandboxBatchResult" class="wide-label">
              <p class="muted small-note">
                batch <code>{{ sandboxBatchResult.batchId }}</code> ·
                ok {{ sandboxBatchResult.results.filter(item => item.status === 'ok').length }} ·
                skipped {{ sandboxBatchResult.results.filter(item => item.status === 'skipped').length }} ·
                failed {{ sandboxBatchResult.results.filter(item => item.status === 'failed').length }}
              </p>
              <ul class="muted small-note">
                <li v-for="item in sandboxBatchResult.results" :key="`${item.sandboxName}:${item.agentId ?? ''}`">
                  <span :class="['pill', item.status === 'ok' ? 'succeeded' : item.status === 'failed' ? 'failed' : 'running']">{{ item.status }}</span>
                  <b>{{ item.sandboxName || '(no sandbox)' }}</b>
                  <template v-if="item.agentId"> · <code>{{ item.agentId }}</code></template>
                  <template v-if="item.action"> · {{ item.action }}</template>
                  <template v-if="item.forced"> · forced</template>
                  <template v-if="item.sharedMountsRefreshed"> · mounts refreshed</template>
                  <template v-if="item.startedAfterRecreate !== undefined"> · started={{ String(item.startedAfterRecreate) }}</template>
                  <template v-if="item.reason"> · {{ item.reason }}</template>
                </li>
              </ul>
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
              <label>
                Sandbox 名（sbx-...，稳定标识）
                <input v-model="sandboxDraft.name" placeholder="sbx-main" />
                <small class="muted small-note">容器与持久数据键；会进入可路由 Agent ID：<code>sandbox:&lt;name&gt;:&lt;runtime&gt;</code>。</small>
              </label>
              <label>Team 能力（唯一 Team 权限配置）
                <select v-model="sandboxDraft.teamToolsPolicy">
                  <option value="none">none · 不注入 Team MCP</option>
                  <option value="worker">Team worker · 仅回复 Coordinator / 读取自己的任务和消息</option>
                  <option value="coordinator">Team coordinator-capable · 完整 Team MCP，可被 Owner 选为 Coordinator</option>
                </select>
                <small class="muted small-note">该字段只决定 Agent 的 Team 能力上限。当前是否担任 Coordinator 由 Teams 页面的 Team Coordinator 唯一设置决定，不在这里选择静态“角色”。</small>
              </label>
              <label>
                Agent Recipe ID（模板元数据）
                <input v-model="sandboxDraft.agentId" :disabled="selectedSandboxAgentRecipe !== undefined" :placeholder="selectedSandboxAgentRecipe ? selectedSandboxAgentRecipe.id : 'opencode'" />
                <small v-if="selectedSandboxAgentRecipe" class="muted small-note">
                  由 Agent recipe 固定为 <code>{{ selectedSandboxAgentRecipe.id }}</code>；它不是可路由 Agent ID。
                  <template v-if="routableAgentIdPreview">可路由 Agent ID 预览：<code>{{ routableAgentIdPreview }}</code>。</template>
                </small>
                <small v-else class="muted small-note">仅作为 Sandbox 元数据，不自动进入 Agent Registry，也不是可路由 Agent ID。</small>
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
                <p v-if="sandboxDraft.networkMode === 'egress-proxy'" class="muted small-note wide-label">egress-proxy 仍允许普通出站（例如 npm/pip），但 API 请求通过 sidecar 注入宿主 credential；sandbox 只拿到 capability token。上游认证头由宿主按 Provider Route 的认证头模式注入 <code>Authorization: Bearer</code> 或 <code>x-api-key</code>。</p>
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
                        <template v-if="credential.modelRoute?.apiProtocols?.length"> · {{ credential.modelRoute.apiProtocols.map(modelProxyProtocolLabel).join(' / ') }}</template>
                        <template v-if="!credential.modelRoute?.baseUrl"> · 缺少 Base URL</template>
                      </small>
                    </span>
                  </label>
                </div>
                <p class="muted small-note wide-label">
                  Base URL、非 secret 请求头和模型目录都从选中的 Provider Route 继承，不需要在 Sandbox 创建时重复填写。
                  如需修改请到 Model Access 编辑对应 API Key / Provider Route。
                </p>
                <label>Max requests（0 = 不限制）<input v-model.number="sandboxDraft.modelProxyMaxRequests" type="number" min="0" /></label>
                <label>Max total tokens（0 = 不限制）<input v-model.number="sandboxDraft.modelProxyMaxTotalTokens" type="number" min="0" /></label>
                <label>Max estimated cost USD（0 = 不限制）<input v-model.number="sandboxDraft.modelProxyMaxEstimatedCostUsd" type="number" min="0" step="0.01" /></label>
                <label class="check-row wide-label"><input v-model="sandboxDraft.modelProxyAutoConfigureAgent" type="checkbox" /> 自动为受管 Agent 写入非 secret provider 配置</label>
                <label v-if="selectedSandboxAgentRecipe && sandboxDraft.networkMode === 'model-proxy' && selectedSandboxAgentRecipe.imageBuildMode !== 'runtime-worker'" class="check-row wide-label"><input v-model="sandboxDraft.agentPreinstalled" type="checkbox" /> 镜像已预装该 Agent（model-proxy 下跳过容器内 npm 安装）</label>
                <p v-else-if="selectedSandboxAgentRecipe?.imageBuildMode === 'runtime-worker'" class="muted small-note wide-label">
                  runtime-worker recipe 固定使用预装镜像模式，不会在容器内执行 npm install。
                </p>
                <div v-if="selectedSandboxAgentRecipe" class="wide-label">
                  <div class="job-actions">
                    <button type="button" class="secondary" :disabled="agentImageBuilding" @click="buildPreinstalledAgentImage()">
                      {{ agentImageBuilding ? '构建 Agent 镜像中…' : selectedSandboxAgentRecipe.imageBuildMode === 'runtime-worker' ? `构建/重建 ${selectedSandboxAgentRecipe.label} worker 镜像` : `构建预装 ${selectedSandboxAgentRecipe.binary} 的本地镜像` }}
                    </button>
                    <button type="button" class="secondary" :disabled="agentImageChecking" @click="checkSelectedAgentImage">
                      {{ agentImageChecking ? '检查中…' : '检查当前镜像的 Agent' }}
                    </button>
                  </div>
                  <p v-if="agentImageCheckMessage" class="muted small-note">{{ agentImageCheckMessage }}</p>
                  <p v-if="selectedSandboxAgentRecipe.imageBuildMode === 'runtime-worker'" class="muted small-note">
                    该 recipe 使用 SHE runtime worker 镜像；镜像内包含 <code>{{ selectedSandboxAgentRecipe.binary }}</code>、对应 daemon/启动器和 runtime sidecar。创建时会校验镜像身份，缺失时自动构建。
                  </p>
                  <p v-else-if="preinstalledAgentNeedsBuild" class="warn-text small-note">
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
                  broker 会把该路径同步成 sandbox 内的 sidecar endpoint，因此受管 Agent（OpenCode/Qwen/dsh/Kimi/MCode/Pi 等）会自动使用正确路径。Max requests 是模型 HTTP 请求次数，不是 bash/tool 调用次数；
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
              <button class="primary" :disabled="sandboxCreating || !brokerOnline" @click="submitSandbox">{{ sandboxCreating ? '创建中…' : '创建 Sandbox' }}</button>
            </div>
            <p v-if="!brokerOnline" class="warn-text">broker 离线，无法创建 Sandbox。</p>
          </div>
          <p v-if="sandboxes.length === 0" class="muted">还没有 sandbox。点击上方“新建 Sandbox”创建第一个容器。</p>
          <div v-else class="sandbox-grid">
            <article v-for="sandbox in sandboxes" :key="sandbox.name" class="sandbox-card">
              <div class="sandbox-head">
                <div>
                  <strong>{{ sandbox.name }}</strong>
                  <small>recipe <code>{{ sandbox.agentId }}</code> · {{ sandbox.networkMode }} · team ability {{ sandbox.agentRuntime?.teamToolsPolicy ?? 'legacy auto' }}（实际角色由 Team Coordinator 设置决定）</small>
                  <small v-if="sandbox.agentRuntime" class="muted">Agent ID <code>sandbox:{{ sandbox.name }}:{{ sandbox.agentRuntime.kind }}</code></small>
                  <small v-if="sandbox.labels?.['she.team.groupId']" class="muted">team <code>{{ sandbox.labels['she.team.groupId'] }}</code> · managed by Teams</small>
                </div>
                <span :class="['pill', sandbox.status]">{{ sandbox.status }}</span>
              </div>
              <div class="sandbox-meta">
                <span>health <b>{{ sandbox.health ?? 'unknown' }}</b></span>
                <span>image <b>{{ sandbox.image ?? '-' }}</b></span>
                <span v-if="sandbox.agentImage?.imageId">image ID <b><code>{{ sandbox.agentImage.imageId.slice(0, 19) }}…</code></b></span>
                <span v-if="sandbox.agentImage?.agentId">agent image <b>{{ sandbox.agentImage.agentId }}@{{ sandbox.agentImage.agentVersion ?? '?' }}</b></span>
                <span v-if="sandbox.agentImage?.assetRevision">asset revision <b><code>{{ sandbox.agentImage.assetRevision.slice(0, 12) }}…</code></b></span>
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
              <p v-if="sandbox.pendingRecreate" class="warn-text small-note">
                待重建（pendingRecreate）：旧容器已在策略卸载后移除，sandbox 记录与持久数据保留。
                请使用“用当前镜像重建容器”或应用设置完成重建后再启动；直接启动会被 broker 拒绝，避免旧容器引用已删除的共享目录。
                <template v-if="sandbox.pendingRecreateReason">原因：{{ sandbox.pendingRecreateReason }}</template>
              </p>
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
                  <strong>容器日志（最近 {{ sandboxLogTail[sandbox.name] ?? 200 }} 行）</strong>
                  <div class="job-actions">
                    <select
                      :value="sandboxLogTail[sandbox.name] ?? 200"
                      :disabled="loadingSandboxLogs !== ''"
                      aria-label="容器日志 tail 行数"
                      @change="changeSandboxLogTail(sandbox, ($event.target as HTMLSelectElement).value)"
                    >
                      <option :value="200">200 行</option>
                      <option :value="500">500 行</option>
                      <option :value="1000">1000 行</option>
                    </select>
                    <button class="secondary" :disabled="loadingSandboxLogs !== ''" @click="fetchSandboxLogs(sandbox)">
                      {{ loadingSandboxLogs === sandbox.name ? '读取中…' : '刷新日志' }}
                    </button>
                  </div>
                </div>
                <p class="muted small-note">
                  日志仅在本机 PWA 显示，不写入 event、artifact 或 audit。
                  Docker CLI 仅支持 tail 上限 1000；更早历史需后续日志归档。
                </p>
                <p v-if="sandboxLogs[sandbox.name]?.truncated" class="warn-text small-note">
                  容器输出超过当前 tail 上限，仅显示最近 {{ sandboxLogs[sandbox.name]?.lines.length }} 行。
                </p>
                <pre v-if="sandboxLogs[sandbox.name]" class="small-note sandbox-log-pre"><code>{{ sandboxLogs[sandbox.name]?.lines.join('\n') || '(no logs)' }}</code></pre>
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
                  {{ loadingStats === sandbox.name ? '加载中…' : '加载统计' }}
                </button>
                <button v-if="sandbox.agentRuntime?.endpoint" class="primary" @click="useSandboxAgentInChat(sandbox)">
                  在 Chat 中使用该 Agent
                </button>
              </div>
              <div class="job-actions sandbox-lifecycle-actions">
                <button v-if="(sandbox.status === 'stopped' || sandbox.status === 'failed' || sandbox.status === 'unknown') && !sandbox.pendingRecreate" class="secondary" :disabled="sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="sandboxLifecycle(sandbox, 'start')">启动</button>
                <button v-if="sandbox.status === 'running'" class="secondary" :disabled="sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="sandboxLifecycle(sandbox, 'stop')">停止</button>
                <button v-if="sandbox.status === 'running'" class="secondary" :disabled="sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="sandboxLifecycle(sandbox, 'restart')">重启</button>
                <button v-if="sandbox.networkMode === 'egress' && sandbox.status !== 'running'" class="secondary" :disabled="sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="openSandboxConvert(sandbox)">
                  {{ sandboxLifecycleBusy === `convert:${sandbox.name}` ? '转换中…' : '转换为 model-proxy' }}
                </button>
                <button v-if="sandbox.status !== 'destroyed'" class="secondary" :disabled="sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="openSandboxRecreate(sandbox)">
                  {{ sandboxLifecycleBusy === `recreate:${sandbox.name}` ? '应用中…' : '应用设置 / 重建' }}
                </button>
                <button v-if="sandbox.modelProxy?.capabilityId" class="secondary" :disabled="sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="rotateModelProxyCapability(sandbox)">
                  {{ sandboxLifecycleBusy === `rotate:${sandbox.name}` ? '轮换中…' : '轮换 Proxy Token' }}
                </button>
                <button v-if="sandbox.modelProxy" class="secondary" :disabled="sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="checkModelProxyHealth(sandbox)">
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
                <button class="secondary danger" :disabled="sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="openSandboxDelete(sandbox)">删除 Sandbox</button>
              </div>
              <div v-if="sandboxDeleteTarget === sandbox.name" class="sandbox-delete-panel">
                <strong>删除 {{ sandbox.name }}</strong>
                <label class="check-row"><input v-model="sandboxDeletePurge" type="checkbox" /> 同时永久删除 sandbox 持久数据目录</label>
                <p class="muted small-note">默认保留数据，便于以后排查或重建。外部 Workspace 授权目录不会删除。</p>
                <div class="job-actions">
                  <button class="secondary danger" :disabled="sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="confirmSandboxDelete(sandbox)">{{ sandboxDeletePurge ? '永久删除' : '删除并保留数据' }}</button>
                  <button class="secondary" :disabled="sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="sandboxDeleteTarget = ''">取消</button>
                </div>
              </div>
              <div v-if="sandboxRecreateTarget === sandbox.name" class="sandbox-delete-panel">
                <strong>应用设置并重建 {{ sandbox.name }}</strong>
                <p class="muted small-note">
                  一次事务应用 image、资源、Team 工具策略与共享挂载刷新；保留 home/cache/inbox/outbox/workspace、
                  model-proxy capability 和 credential 分配。运行中的 sandbox 会先停止，应用后按选项启动；失败自动回滚。
                </p>
                <label>从本地镜像选择（构建完成后会自动加入）
                  <select
                    :value="sandboxRecreateDraft.image"
                    :disabled="sandboxRecreateImageBuilding || sandboxRecreating"
                    @change="chooseSandboxRecreateImage(sandbox, ($event.target as HTMLSelectElement).value)"
                  >
                    <option value="">手动输入 / 自定义镜像</option>
                    <option v-for="candidate in sandboxRecreateLocalImageOptions" :key="candidate" :value="candidate">
                      {{ candidate }}{{ candidate === sandbox.image ? '（当前）' : '' }}
                    </option>
                  </select>
                </label>
                <label>镜像（可手动输入，或先构建新镜像再自动选中）
                  <input
                    v-model="sandboxRecreateDraft.image"
                    :disabled="sandboxRecreateImageBuilding || sandboxRecreating"
                    placeholder="she-agent-opencode:2.4.3"
                    @change="markSandboxRecreateImageChanged(sandbox)"
                  />
                </label>
                <label>预检 Agent binary（在挂载后的 home/PATH 中执行 command -v）
                  <input v-model="sandboxRecreateDraft.expectedBinary" placeholder="opencode（留空则跳过）" />
                </label>
                <label>固定 image ID（可选，sha256:...；本地镜像检测后自动填入）
                  <input v-model="sandboxRecreateDraft.expectedImageId" placeholder="自动检测本地镜像 SHA，也可手动填写" @input="markSandboxRecreateExpectedImageManual" />
                </label>
                <p v-if="sandbox.agentImage?.imageId" class="muted small-note">
                  当前绑定：<code>{{ sandbox.agentImage.imageId }}</code>
                  <template v-if="sandbox.agentImage.agentVersion"> · {{ sandbox.agentImage.agentId }}@{{ sandbox.agentImage.agentVersion }}</template>
                  <template v-if="sandbox.agentImage.assetRevision"> · assets {{ sandbox.agentImage.assetRevision.slice(0, 12) }}…</template>
                  <template v-if="sandbox.agentImage.pinned"> · pinned</template>
                </p>
                <div class="job-actions">
                  <button
                    type="button"
                    class="secondary"
                    :disabled="sandboxRecreateImageDiscovering || sandboxRecreateImageBuilding || sandboxRecreating"
                    @click="discoverSandboxRecreateImage(sandbox)"
                  >
                    {{ sandboxRecreateImageDiscovering ? '检测本地 image SHA 中…' : '重新检测本地 image SHA' }}
                  </button>
                </div>
                <p
                  v-if="sandboxRecreateImageDiscoverMessage"
                  :class="['small-note', sandboxRecreateImageInspect?.metadata?.imageId !== sandbox.agentImage?.imageId ? 'warn-text' : 'muted']"
                >
                  {{ sandboxRecreateImageDiscoverMessage }}
                </p>
                <div class="wide-label">
                  <strong>构建新镜像</strong>
                  <p v-if="sandboxRecreateRecipe" class="muted small-note">
                    使用当前 Companion 的受管 recipe <code>{{ sandboxRecreateRecipe.id }}</code> 与 runtime assets 构建新镜像
                    （<code>{{ sandboxRecreateRecipe.imageBuildMode === 'runtime-worker' ? 'runtime worker' : '预装 package' }}</code>）。
                    构建完成会校验 binary/smoke、自动填入镜像栏并发现新的 image ID；确认后再点击下方“应用设置并重建”。
                  </p>
                  <p v-else class="muted small-note">
                    当前 sandbox 未匹配受管 Agent recipe，无法在页面内自动构建。可手动输入本地镜像，或先用 CLI 构建后再选择。
                  </p>
                  <template v-if="sandboxRecreateRecipe">
                    <div class="settings-grid">
                      <label>Agent 版本
                        <input
                          :value="sandboxRecreateImageBuild.version"
                          :disabled="sandboxRecreateImageBuilding || sandboxRecreating"
                          list="sandbox-recreate-build-versions"
                          @input="updateSandboxRecreateBuildVersion(($event.target as HTMLInputElement).value)"
                        />
                      </label>
                      <label>新镜像 tag
                        <input
                          v-model="sandboxRecreateImageBuild.tag"
                          :disabled="sandboxRecreateImageBuilding || sandboxRecreating"
                          placeholder="she-agent-codex-acp:2.16.1"
                          @input="sandboxRecreateBuildTagManual = true"
                        />
                      </label>
                      <label>基础镜像
                        <input
                          v-model="sandboxRecreateImageBuild.baseImage"
                          :disabled="sandboxRecreateImageBuilding || sandboxRecreating"
                          placeholder="node:24-bookworm"
                        />
                      </label>
                    </div>
                    <datalist id="sandbox-recreate-build-versions">
                      <option v-for="version in sandboxRecreateRecipe.knownVersions" :key="`recreate-version-${version}`" :value="version" />
                    </datalist>
                    <label class="check-row">
                      <input v-model="sandboxRecreateImageBuild.noCache" type="checkbox" :disabled="sandboxRecreateImageBuilding || sandboxRecreating" />
                      无缓存构建（--no-cache）
                    </label>
                    <p class="muted small-note">
                      同名 tag 重建会把 tag 指向新 image ID，旧容器仍引用旧 image ID；如需并行保留旧镜像，请先改成新 tag。
                      runtime-worker 镜像会写入当前 runtime assets 的 <code>she.agent.asset-revision</code>。
                    </p>
                    <div class="job-actions">
                      <button
                        type="button"
                        class="secondary"
                        :disabled="sandboxRecreateImageBuilding || sandboxRecreating || sandboxLifecycleBusy !== ''"
                        @click="buildSandboxRecreateImage(sandbox)"
                      >
                        {{ sandboxRecreateImageBuilding ? '构建新镜像中…' : '构建新镜像并选用' }}
                      </button>
                    </div>
                    <p v-if="sandboxRecreateImageBuildMessage" class="muted small-note">{{ sandboxRecreateImageBuildMessage }}</p>
                    <pre v-if="sandboxRecreateImageBuildLines.length > 0" class="small-note"><code>{{ sandboxRecreateImageBuildLines.slice(-20).join('\n') }}</code></pre>
                  </template>
                </div>
                <div class="settings-grid">
                  <label>CPU 上限（留空保持）<input v-model="sandboxRecreateDraft.cpus" type="number" min="0.1" step="0.1" placeholder="例如 2" /></label>
                  <label>内存 MB（留空保持）<input v-model="sandboxRecreateDraft.memoryMb" type="number" min="1" step="1" placeholder="例如 4096" /></label>
                  <label>PIDs（留空保持）<input v-model="sandboxRecreateDraft.pids" type="number" min="1" step="1" placeholder="例如 1024" /></label>
                  <label>Team 工具策略
                    <select v-model="sandboxRecreateDraft.teamToolsPolicy">
                      <option value="">保持不变</option>
                      <option value="none">none</option>
                      <option value="worker">worker</option>
                      <option value="coordinator">coordinator</option>
                    </select>
                  </label>
                  <label>网络模式（跨族走事务迁移）
                    <select v-model="sandboxRecreateDraft.networkMode">
                      <option value="model-proxy">model-proxy · 内部网络 + 代理 sidecar</option>
                      <option value="egress-proxy">egress-proxy · 出口网络 + 代理 sidecar</option>
                      <option value="egress">egress · 普通出口</option>
                      <option value="none">none · 无网络</option>
                    </select>
                  </label>
                  <label>忙碌 Agent
                    <select v-model="sandboxRecreateDraft.busyPolicy">
                      <option value="skip">skip · 跳过忙碌 Agent</option>
                      <option value="wait">wait · 等待空闲（最长 5 分钟）</option>
                      <option value="force">force · 强制中断（需确认）</option>
                    </select>
                  </label>
                </div>
                <p v-if="sandboxRecreateDraft.networkMode !== sandbox.networkMode" class="muted small-note">
                  将把 {{ sandbox.name }} 从 <code>{{ sandbox.networkMode }}</code> 迁移到
                  <code>{{ sandboxRecreateDraft.networkMode }}</code>：
                  旧容器、网络、sidecar 与 capability 仅在目标拓扑验证通过后撤销；失败完整回滚并恢复旧托管配置。
                </p>
                <div
                  v-if="sandbox.networkMode === 'model-proxy' || sandbox.networkMode === 'egress-proxy'
                    || sandboxRecreateDraft.networkMode === 'model-proxy' || sandboxRecreateDraft.networkMode === 'egress-proxy'"
                  class="wide-label"
                >
                  <strong>Model Proxy 配置（同网络模式族 / 跨族迁移目标）</strong>
                  <p class="muted small-note">
                    同网络模式族仅更新 provider / credential / upstream / route / quota，不切换 networkMode；
                    跨族迁移到 model-proxy / egress-proxy 时必须启用并配置路由，迁移到 egress / none 时会清理 SHE 托管 provider 配置。
                    保存时先签发新 capability，再更新 sidecar 文件与 Agent 非 secret 配置；仅在新容器启动成功后撤销旧 capability，失败自动回滚。
                  </p>
                  <p v-if="sandbox.modelProxy?.routes?.length" class="muted small-note">
                    当前路由：
                    {{ sandbox.modelProxy.routes.map(route => `${route.id} · ${route.provider}/${route.credentialId}`).join('；') }}
                  </p>
                  <label class="check-row">
                    <input v-model="sandboxRecreateDraft.modelProxyEnabled" type="checkbox" />
                    更新 Model Proxy Provider Routes（同族可不勾选保持当前配置；进入代理族时必须勾选）
                  </label>
                  <template v-if="sandboxRecreateDraft.modelProxyEnabled">
                    <p v-if="sandboxHostCredentials.length === 0" class="muted small-note">
                      没有宿主 credential，请先到 Model Access 保存 API Key 与 Base URL / 模型目录。
                    </p>
                    <label v-for="credential in sandboxHostCredentials" :key="credential.id" class="check-row">
                      <input
                        type="checkbox"
                        :checked="sandboxRecreateDraft.modelProxyCredentialIds.includes(credential.id)"
                        @change="toggleSandboxRecreateModelProxyCredential(credential.id, ($event.target as HTMLInputElement).checked)"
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
                    <div class="settings-grid">
                      <label>Max requests（0 = 不限制）<input v-model.number="sandboxRecreateDraft.modelProxyMaxRequests" type="number" min="0" /></label>
                      <label>Max total tokens（0 = 不限制）<input v-model.number="sandboxRecreateDraft.modelProxyMaxTotalTokens" type="number" min="0" /></label>
                      <label>Max estimated cost USD（0 = 不限制）<input v-model.number="sandboxRecreateDraft.modelProxyMaxEstimatedCostUsd" type="number" min="0" step="0.01" /></label>
                    </div>
                    <label class="check-row">
                      <input v-model="sandboxRecreateDraft.modelProxyAutoConfigureAgent" type="checkbox" />
                      自动写入 Agent 非 secret provider 配置（失败/不改写时保留旧配置）
                    </label>
                  </template>
                </div>
                <label class="check-row"><input v-model="sandboxRecreateDraft.refreshSharedMounts" type="checkbox" /> 按 Team/Workspace 当前关系重算共享挂载</label>
                <label class="check-row"><input v-model="sandboxRecreateDraft.startAfterApply" type="checkbox" /> 应用 / 迁移成功后启动 sandbox</label>
                <label v-if="sandboxRecreateDraft.busyPolicy === 'force'" class="check-row">
                  <input v-model="sandboxRecreateDraft.confirmForce" type="checkbox" />
                  我已知晓 force 会中断正在执行的 Agent turn
                </label>
                <p class="muted small-note">image/harness、teamToolsPolicy 或 model-proxy 的 Provider Route/模型集合变化会清除旧 AgentSession 的 externalSessionId，下一次任务自动新建 runtime session。</p>
                <p v-if="sandboxRecreateError" class="error-text">{{ sandboxRecreateError }}</p>
                <div class="job-actions">
                  <button
                    class="secondary danger"
                    :disabled="sandboxRecreating || sandboxRecreateImageDiscovering || sandboxRecreateImageBuilding || sandboxLifecycleBusy !== '' || sandboxBatchRunning"
                    @click="confirmSandboxRecreate(sandbox)"
                  >
                    {{ sandboxRecreating ? '应用中…' : '应用设置并重建' }}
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
                <div class="wide-label">
                  <strong>Model Access Provider Routes</strong>
                  <p v-if="sandboxHostCredentials.length === 0" class="muted small-note">没有宿主 credential，请先到 Model Access 保存 API Key 并配置 Base URL / 模型目录。</p>
                  <label v-for="credential in sandboxHostCredentials" :key="credential.id" class="check-row">
                    <input
                      type="checkbox"
                      :checked="sandboxConvertDraft.credentialIds.includes(credential.id)"
                      @change="toggleConvertModelProxyCredential(credential.id, ($event.target as HTMLInputElement).checked)"
                    />
                    <span>
                      <b>{{ credential.id }}</b> — {{ credential.provider }}{{ credential.label === undefined ? '' : ` (${credential.label})` }}
                      <small class="muted small-note">
                        {{ credential.modelRoute?.models?.length ?? 0 }} catalog models ·
                        {{ credential.modelRoute?.allowedModels?.length ?? 0 }} allowed
                        <template v-if="credential.modelRoute?.apiProtocols?.length"> · {{ credential.modelRoute.apiProtocols.map(modelProxyProtocolLabel).join(' / ') }}</template>
                        <template v-if="!credential.modelRoute?.baseUrl"> · 缺少 Base URL</template>
                      </small>
                    </span>
                  </label>
                </div>
                <p class="muted small-note wide-label">
                  Base URL、请求头和模型目录从 Provider Route 继承；这里只配置转换后的 quota / auto-config。
                </p>
                <label>Max requests（0 = 不限制）<input v-model.number="sandboxConvertDraft.maxRequests" type="number" min="0" /></label>
                <label>Max total tokens（0 = 不限制）<input v-model.number="sandboxConvertDraft.maxTotalTokens" type="number" min="0" /></label>
                <label>Max estimated cost USD（0 = 不限制）<input v-model.number="sandboxConvertDraft.maxEstimatedCostUsd" type="number" min="0" step="0.01" /></label>
                <label class="check-row"><input v-model="sandboxConvertDraft.autoConfigureAgent" type="checkbox" /> 自动写入受管 Agent（OpenCode/Qwen/dsh/Kimi/MCode/Pi 等）非 secret provider 配置</label>
                <label>预检 Agent binary（在保留的 home/PATH 中执行 command -v）
                  <input v-model="sandboxConvertDraft.expectedBinary" placeholder="opencode（留空则跳过）" />
                </label>
                <p v-if="sandboxConvertError" class="error-text">{{ sandboxConvertError }}</p>
                <div class="job-actions">
                  <button class="secondary danger" :disabled="sandboxConverting || sandboxLifecycleBusy !== '' || sandboxBatchRunning" @click="confirmSandboxConvert(sandbox)">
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

<style scoped>
.sandbox-log-pre { max-height: 300px; overflow: auto; }
</style>

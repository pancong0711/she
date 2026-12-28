<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { ModelProxyApiProtocol, ModelProxyAuthMode } from '@she/protocol'
import type {
  HostCredentialMetadata,
  HostCredentialModelEntry,
  HostCredentialModelRoute,
  HostCredentialStoreResponse,
  ModelProxyCapabilityView,
  ModelProxyStatusView,
  SandboxModelProxyAuditEventView,
  SandboxView,
} from '../api'
import {
  MODEL_PROXY_HEADER_NAMES,
  MODEL_PROXY_INTERFACE_OPTIONS,
  MODEL_PROXY_UPSTREAM_OPTIONS,
  addModelProxyCustomPreset,
  interfaceTypeForProtocols,
  isOpenCodeGoBaseUrl,
  loadModelProxyCustomPresets,
  modelProxyBaseUrlPlaceholder,
  removeModelProxyCustomPreset,
  resolveInterfaceTypeSelection,
  resolveModelRouteProtocolMetadata,
  resolveProtocolSelectionUpdate,
  saveModelProxyCustomPresets,
  upstreamPresetById,
  upstreamPresetForProvider,
  upstreamPresetForUrl,
  upstreamPresetOptionsForInterface,
  type ModelProxyInterfaceType,
  type ModelProxyUpstreamPreset,
} from '../model-proxy-presets'
import { MODEL_PROXY_AUTH_MODE_OPTIONS, MODEL_PROXY_PROTOCOL_OPTIONS, modelCatalogRefreshHint } from '../model-proxy-protocols'
import { hasMultipleProviderRoutes, providerRouteAssignment } from '../model-route-assignment'
import {
  MODEL_PREFIX_ALL,
  clampModelPage,
  filterModelCatalog,
  modelPrefixOptions as modelPrefixOptionsFor,
  selectFilteredModelIds,
  unselectFilteredModelIds,
  type ModelSelectionFilter,
} from '../model-catalog-filter'
import {
  assignSandboxModelProxyCredential,
  deleteHostCredential,
  detachSandboxModelProxyCredential,
  loadHostCredentials,
  loadModelProxyAudit,
  loadModelProxyCapabilities,
  loadModelProxyStatus,
  loadSandboxes,
  refreshHostCredentialModels,
  saveHostCredential,
  updateHostCredential,
} from '../api'

const emit = defineEmits<{
  openSandboxes: []
}>()

const credentials = ref<HostCredentialStoreResponse | null>(null)
const capabilities = ref<readonly ModelProxyCapabilityView[]>([])
const sandboxes = ref<readonly SandboxView[]>([])
const proxyStatus = ref<ModelProxyStatusView | null>(null)
const auditEvents = ref<readonly SandboxModelProxyAuditEventView[]>([])
const auditLoading = ref(false)
const auditError = ref('')
const loading = ref(false)
const error = ref('')
const message = ref('')
const assigning = ref('')
const saving = ref('')
const rotatingId = ref('')
const rotateSecret = ref('')
const draft = ref<{
  id: string
  provider: string
  label: string
  secret: string
  upstreamPreset: string
  interfaceType: ModelProxyInterfaceType
  baseUrl: string
  apiProtocols: ModelProxyApiProtocol[]
  authMode: ModelProxyAuthMode
}>({
  id: '',
  provider: 'openai',
  label: '',
  secret: '',
  upstreamPreset: 'custom',
  interfaceType: 'openai-chat',
  baseUrl: '',
  apiProtocols: ['openai-chat'],
  authMode: 'bearer',
})
const editingModelRouteId = ref('')
const modelRouteSaving = ref('')
const modelRouteRefreshing = ref('')
const manualModelId = ref('')
const customUpstreamPresets = ref<readonly ModelProxyUpstreamPreset[]>(loadModelProxyCustomPresets())
interface ModelRouteDraft {
  baseUrl: string
  upstreamPreset: string
  interfaceType: ModelProxyInterfaceType
  apiProtocols: ModelProxyApiProtocol[]
  authMode: ModelProxyAuthMode
  headers: Array<{ name: string; value: string; managed?: boolean }>
  models: HostCredentialModelEntry[]
  allowedModels: string[]
}

const modelRouteDraft = ref<ModelRouteDraft>({
  baseUrl: '',
  upstreamPreset: 'custom',
  interfaceType: 'openai-chat',
  apiProtocols: [],
  authMode: 'bearer',
  headers: [],
  models: [],
  allowedModels: [],
})
const MODEL_PAGE_SIZE = 200
const modelSearch = ref('')
const modelSelectionFilter = ref<ModelSelectionFilter>('all')
const modelPrefix = ref(MODEL_PREFIX_ALL)
const modelPage = ref(1)

const allUpstreamPresets = computed<readonly ModelProxyUpstreamPreset[]>(() => [
  ...MODEL_PROXY_UPSTREAM_OPTIONS,
  ...customUpstreamPresets.value,
])
const draftPresetOptions = computed(() => upstreamPresetOptionsForInterface(draft.value.interfaceType, draft.value.upstreamPreset, allUpstreamPresets.value))
const modelRoutePresetOptions = computed(() => upstreamPresetOptionsForInterface(modelRouteDraft.value.interfaceType, modelRouteDraft.value.upstreamPreset, allUpstreamPresets.value))
const draftSelectedPreset = computed(() => upstreamPresetById(draft.value.upstreamPreset, allUpstreamPresets.value))
const modelRouteSelectedPreset = computed(() => upstreamPresetById(modelRouteDraft.value.upstreamPreset, allUpstreamPresets.value))
const draftBaseUrlPlaceholder = computed(() => modelProxyBaseUrlPlaceholder(draft.value.interfaceType))
const modelRouteBaseUrlPlaceholder = computed(() => modelProxyBaseUrlPlaceholder(modelRouteDraft.value.interfaceType))
const modelRouteRefreshHint = computed(() => modelCatalogRefreshHint(modelRouteDraft.value.apiProtocols))
const modelPrefixChoices = computed(() => modelPrefixOptionsFor(modelRouteDraft.value.models))
const filteredModels = computed(() => filterModelCatalog(
  modelRouteDraft.value.models,
  {
    query: modelSearch.value,
    selection: modelSelectionFilter.value,
    prefix: modelPrefix.value,
  },
  modelRouteDraft.value.allowedModels,
))
const filteredSelectedCount = computed(() => filteredModels.value
  .filter(model => modelRouteDraft.value.allowedModels.includes(model.id)).length)
const modelPageCount = computed(() => Math.max(1, Math.ceil(filteredModels.value.length / MODEL_PAGE_SIZE)))
const modelPageSafe = computed(() => clampModelPage(modelPage.value, modelPageCount.value))
const pagedModels = computed(() => {
  const start = (modelPageSafe.value - 1) * MODEL_PAGE_SIZE
  return filteredModels.value.slice(start, start + MODEL_PAGE_SIZE)
})
const hasActiveModelFilters = computed(() => modelSearch.value.trim() !== ''
  || modelSelectionFilter.value !== 'all'
  || modelPrefix.value !== MODEL_PREFIX_ALL)

watch([modelSearch, modelSelectionFilter, modelPrefix], () => {
  modelPage.value = 1
})
watch(modelPageCount, count => {
  if (modelPage.value > count) modelPage.value = count
})

const proxySandboxes = computed(() => sandboxes.value.filter(sandbox => sandbox.modelProxy !== undefined))
const capabilityBySandbox = computed(() => new Map(capabilities.value.map(capability => [capability.sandboxName, capability])))
const assignedCount = computed(() => new Map(
  credentials.value?.credentials.map(credential => [
    credential.id,
    new Set(capabilities.value
      .filter(capability => capability.credentialId === credential.id)
      .map(capability => capability.sandboxName)).size,
  ]) ?? [],
))

function capabilityFor(sandbox: SandboxView): ModelProxyCapabilityView | undefined {
  return capabilityBySandbox.value.get(sandbox.name)
}

function isAssigned(credential: HostCredentialMetadata, sandbox: SandboxView): boolean {
  return capabilityFor(sandbox)?.credentialId === credential.id
}

function sandboxAssignmentLabel(sandbox: SandboxView): string {
  return `${sandbox.name} · ${sandbox.agentId}`
}

function capabilityUsage(capability: ModelProxyCapabilityView | undefined): string {
  if (capability === undefined) return 'capability 不可用'
  return `${String(capability.requestCount)} requests · ${String(capability.totalTokens)} tokens · $${(capability.estimatedCostUsd ?? 0).toFixed(6)}`
}

function auditLabel(type: string): string {
  switch (type) {
    case 'sandbox.created': return '创建并签发 capability'
    case 'sandbox.model_proxy_rotated': return '轮换 capability token'
    case 'sandbox.model_proxy_rotate_failed': return '轮换失败'
    case 'sandbox.model_proxy_credential_assigned': return '切换宿主 credential'
    case 'sandbox.model_proxy_token_repaired': return '修复 sidecar token'
    case 'sandbox.model_proxy_sidecar_recreated': return '重建 model-proxy sidecar'
    default: return type
  }
}

function headerRows(headers: Readonly<Record<string, string>> | undefined): Array<{ name: string; value: string; managed?: boolean }> {
  return Object.entries(headers ?? {}).map(([name, value]) => ({
    name,
    value,
    ...(name.trim().toLowerCase() === 'x-opencode-session' ? { managed: true } : {}),
  }))
}

function applyDraftUpstreamPreset(): void {
  const preset = upstreamPresetById(draft.value.upstreamPreset, allUpstreamPresets.value)
  if (preset === undefined || preset.id === 'custom') return
  if (preset.url !== '') draft.value.baseUrl = preset.url
  if (preset.apiProtocols !== undefined && preset.apiProtocols.length > 0) {
    draft.value.apiProtocols = [...preset.apiProtocols]
    draft.value.interfaceType = interfaceTypeForProtocols(preset.apiProtocols)
  }
  draft.value.authMode = preset.authMode
}

function markDraftBaseUrlCustom(): void {
  draft.value.upstreamPreset = 'custom'
}

function persistCustomUpstreamPresets(presets: readonly ModelProxyUpstreamPreset[]): void {
  customUpstreamPresets.value = presets
  saveModelProxyCustomPresets(presets)
}

function saveDraftBaseUrlPreset(): void {
  const url = draft.value.baseUrl.trim()
  if (url === '') {
    error.value = '请先填写 Provider Base URL，再保存为预设。'
    return
  }
  error.value = ''
  try {
    const protocols = draft.value.apiProtocols.length > 0 ? draft.value.apiProtocols : [draft.value.interfaceType]
    const result = addModelProxyCustomPreset(customUpstreamPresets.value, {
      url,
      apiProtocols: protocols,
      authMode: draft.value.authMode,
    })
    persistCustomUpstreamPresets(result.presets)
    draft.value.baseUrl = result.preset.url
    draft.value.upstreamPreset = result.preset.id
    message.value = `已把 Base URL 保存为可复用预设 “${result.preset.label}”。`
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function deleteDraftBaseUrlPreset(): void {
  const preset = draftSelectedPreset.value
  if (preset?.custom !== true) return
  persistCustomUpstreamPresets(removeModelProxyCustomPreset(customUpstreamPresets.value, preset.id))
  draft.value.upstreamPreset = 'custom'
  message.value = `已删除自定义 Base URL 预设 “${preset.label}”。`
}

function applyDraftInterfaceType(): void {
  const next = resolveInterfaceTypeSelection(draft.value.interfaceType, draft.value, allUpstreamPresets.value)
  draft.value.apiProtocols = next.apiProtocols
  draft.value.authMode = next.authMode
  draft.value.upstreamPreset = next.upstreamPreset
  draft.value.baseUrl = next.baseUrl
}

function syncDraftInterfaceFromProtocols(): void {
  draft.value.interfaceType = interfaceTypeForProtocols(draft.value.apiProtocols)
  const next = resolveProtocolSelectionUpdate(draft.value.apiProtocols, draft.value, allUpstreamPresets.value)
  draft.value.apiProtocols = next.apiProtocols
  draft.value.authMode = next.authMode
  draft.value.upstreamPreset = next.upstreamPreset
  draft.value.baseUrl = next.baseUrl
}

function applyDraftProviderPreset(): void {
  if (draft.value.baseUrl.trim() !== '') return
  const preset = upstreamPresetForProvider(draft.value.provider, allUpstreamPresets.value, draft.value.interfaceType)
  if (preset === undefined) return
  draft.value.upstreamPreset = preset.id
  applyDraftUpstreamPreset()
}

function ensureOpenCodeGoSessionHeader(): void {
  const headers = [...modelRouteDraft.value.headers]
  const existing = headers.find(header => header.name.trim().toLowerCase() === 'x-opencode-session')
  if (existing !== undefined) {
    if (existing.value.trim() === '' || existing.value.trim().toLowerCase() === 'x-opencode-session') {
      existing.value = crypto.randomUUID()
    }
    existing.managed = true
    modelRouteDraft.value.headers = headers
    return
  }
  const empty = headers.find(header => header.name.trim() === '' && header.value.trim() === '')
  const next = { name: 'x-opencode-session', value: crypto.randomUUID(), managed: true }
  if (empty === undefined) headers.push(next)
  else Object.assign(empty, next)
  modelRouteDraft.value.headers = headers
}

function regenerateOpenCodeGoSessionHeader(header: { name: string; value: string; managed?: boolean }): void {
  header.value = crypto.randomUUID()
  header.managed = true
}

function applyModelRouteUpstreamPreset(): void {
  const preset = upstreamPresetById(modelRouteDraft.value.upstreamPreset, allUpstreamPresets.value)
  if (preset === undefined || preset.id === 'custom') return
  if (preset.url !== '') modelRouteDraft.value.baseUrl = preset.url
  if (preset.apiProtocols !== undefined && preset.apiProtocols.length > 0) {
    modelRouteDraft.value.apiProtocols = [...preset.apiProtocols]
    modelRouteDraft.value.interfaceType = interfaceTypeForProtocols(preset.apiProtocols)
  }
  modelRouteDraft.value.authMode = preset.authMode
  if (isOpenCodeGoBaseUrl(preset.url)) ensureOpenCodeGoSessionHeader()
}

function markModelRouteBaseUrlCustom(): void {
  modelRouteDraft.value.upstreamPreset = 'custom'
}

function saveModelRouteBaseUrlPreset(): void {
  const url = modelRouteDraft.value.baseUrl.trim()
  if (url === '') {
    error.value = '请先填写 Provider Base URL，再保存为预设。'
    return
  }
  error.value = ''
  try {
    const protocols = modelRouteDraft.value.apiProtocols.length > 0
      ? modelRouteDraft.value.apiProtocols
      : [modelRouteDraft.value.interfaceType]
    const result = addModelProxyCustomPreset(customUpstreamPresets.value, {
      url,
      apiProtocols: protocols,
      authMode: modelRouteDraft.value.authMode,
    })
    persistCustomUpstreamPresets(result.presets)
    modelRouteDraft.value.baseUrl = result.preset.url
    modelRouteDraft.value.upstreamPreset = result.preset.id
    if (isOpenCodeGoBaseUrl(result.preset.url)) ensureOpenCodeGoSessionHeader()
    message.value = `已把 Base URL 保存为可复用预设 “${result.preset.label}”。`
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  }
}

function deleteModelRouteBaseUrlPreset(): void {
  const preset = modelRouteSelectedPreset.value
  if (preset?.custom !== true) return
  persistCustomUpstreamPresets(removeModelProxyCustomPreset(customUpstreamPresets.value, preset.id))
  modelRouteDraft.value.upstreamPreset = 'custom'
  message.value = `已删除自定义 Base URL 预设 “${preset.label}”。`
}

function applyModelRouteInterfaceType(): void {
  const next = resolveInterfaceTypeSelection(modelRouteDraft.value.interfaceType, modelRouteDraft.value, allUpstreamPresets.value)
  modelRouteDraft.value.apiProtocols = next.apiProtocols
  modelRouteDraft.value.authMode = next.authMode
  modelRouteDraft.value.upstreamPreset = next.upstreamPreset
  modelRouteDraft.value.baseUrl = next.baseUrl
  if (isOpenCodeGoBaseUrl(modelRouteDraft.value.baseUrl)) ensureOpenCodeGoSessionHeader()
}

function syncModelRouteInterfaceFromProtocols(): void {
  modelRouteDraft.value.interfaceType = interfaceTypeForProtocols(modelRouteDraft.value.apiProtocols)
  const next = resolveProtocolSelectionUpdate(modelRouteDraft.value.apiProtocols, modelRouteDraft.value, allUpstreamPresets.value)
  modelRouteDraft.value.apiProtocols = next.apiProtocols
  modelRouteDraft.value.authMode = next.authMode
  modelRouteDraft.value.upstreamPreset = next.upstreamPreset
  modelRouteDraft.value.baseUrl = next.baseUrl
}

function addModelRouteHeader(): void {
  modelRouteDraft.value.headers = [...modelRouteDraft.value.headers, { name: '', value: '' }]
}

function removeModelRouteHeader(index: number): void {
  modelRouteDraft.value.headers = modelRouteDraft.value.headers.filter((_header, current) => current !== index)
}

function modelRouteDraftFor(credential: HostCredentialMetadata): ModelRouteDraft {
  const route = credential.modelRoute
  const preset = upstreamPresetForUrl(route?.baseUrl ?? '', allUpstreamPresets.value)
    ?? upstreamPresetForProvider(credential.provider, allUpstreamPresets.value)
  const metadata = resolveModelRouteProtocolMetadata(route, preset)
  return {
    baseUrl: route?.baseUrl ?? preset?.url ?? '',
    upstreamPreset: preset?.id ?? 'custom',
    interfaceType: interfaceTypeForProtocols(metadata.apiProtocols),
    apiProtocols: [...metadata.apiProtocols],
    authMode: metadata.authMode,
    headers: headerRows(route?.upstreamHeaders),
    models: [...(route?.models ?? [])],
    allowedModels: [...(route?.allowedModels ?? [])],
  }
}

function openModelRouteEditor(credential: HostCredentialMetadata): void {
  if (editingModelRouteId.value === credential.id) {
    editingModelRouteId.value = ''
    return
  }
  editingModelRouteId.value = credential.id
  const preset = upstreamPresetForUrl(credential.modelRoute?.baseUrl ?? '', allUpstreamPresets.value)
    ?? upstreamPresetForProvider(credential.provider, allUpstreamPresets.value)
  modelRouteDraft.value = modelRouteDraftFor(credential)
  resetModelFilters()
  if (isOpenCodeGoBaseUrl(preset?.url ?? '') || isOpenCodeGoBaseUrl(modelRouteDraft.value.baseUrl)) ensureOpenCodeGoSessionHeader()
  manualModelId.value = ''
  error.value = ''
  message.value = ''
}

function modelRouteInput(): HostCredentialModelRoute {
  const headers: Record<string, string> = {}
  for (const header of modelRouteDraft.value.headers) {
    const name = header.name.trim().toLowerCase()
    const value = header.value.trim()
    if (name === '' && value === '') continue
    if (name === '' || value === '') throw new Error('请求头必须同时填写名称和值。')
    headers[name] = value
  }
  const baseUrl = modelRouteDraft.value.baseUrl.trim()
  if (isOpenCodeGoBaseUrl(baseUrl)) {
    const current = headers['x-opencode-session']
    if (current === undefined || current.trim() === '' || current.trim().toLowerCase() === 'x-opencode-session') {
      headers['x-opencode-session'] = crypto.randomUUID()
    }
  }
  const models = [...new Map(modelRouteDraft.value.models.map(model => [model.id, model])).values()]
  const allowed = [...new Set(modelRouteDraft.value.allowedModels.filter(id => models.some(model => model.id === id)))]
  return {
    ...(modelRouteDraft.value.baseUrl.trim() === '' ? {} : { baseUrl: modelRouteDraft.value.baseUrl.trim() }),
    ...(modelRouteDraft.value.apiProtocols.length === 0 ? {} : { apiProtocols: [...modelRouteDraft.value.apiProtocols] }),
    authMode: modelRouteDraft.value.authMode,
    ...(Object.keys(headers).length === 0 ? {} : { upstreamHeaders: headers }),
    models,
    ...(allowed.length === 0 ? {} : { allowedModels: allowed }),
  }
}

async function syncAssignedProviderRoutes(credential: HostCredentialMetadata): Promise<{
  readonly synced: number
  readonly errors: readonly string[]
  readonly notes: readonly string[]
}> {
  const sandboxByName = new Map(sandboxes.value.map(sandbox => [sandbox.name, sandbox]))
  const assigned = capabilities.value.filter(capability => {
    const sandbox = sandboxByName.get(capability.sandboxName)
    // Multi-route assignments have one capability per route and must be
    // edited through the sandbox conversion/configuration flow, not by
    // rebinding every listed capability to this single credential.
    return capability.credentialId === credential.id && !hasMultipleProviderRoutes(sandbox?.modelProxy?.routes)
  })
  const errors: string[] = []
  const notes: string[] = []
  let synced = 0
  for (const capability of assigned) {
    try {
      const assignedSandbox = await assignSandboxModelProxyCredential(capability.sandboxName, providerRouteAssignment(credential))
      synced += 1
      const agentConfig = assignedSandbox.modelProxy?.agentConfig
      if (agentConfig?.status === 'failed') {
        errors.push(`${capability.sandboxName}: agent config failed${agentConfig.detail === undefined ? '' : `: ${agentConfig.detail}`}`)
      } else if (agentConfig !== undefined && agentConfig.status !== 'configured' && agentConfig.status !== 'merged') {
        notes.push(`${capability.sandboxName}: agent config ${agentConfig.status}${agentConfig.detail === undefined ? '' : ` (${agentConfig.detail})`}`)
      }
    } catch (cause) {
      errors.push(`${capability.sandboxName}: ${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }
  if (synced > 0) await refresh()
  return { synced, errors, notes }
}

async function saveModelRoute(credential: HostCredentialMetadata): Promise<boolean> {
  if (modelRouteSaving.value !== '') return false
  modelRouteSaving.value = credential.id
  error.value = ''
  message.value = ''
  try {
    credentials.value = await updateHostCredential(credential.id, { modelRoute: modelRouteInput() })
    const saved = credentials.value.credentials.find(item => item.id === credential.id)
    const sync = saved === undefined
      ? { synced: 0, errors: [] as readonly string[], notes: [] as readonly string[] }
      : await syncAssignedProviderRoutes(saved)
    message.value = `Provider Route “${credential.id}” 的模型目录已保存`
      + (sync.synced > 0 ? `，已同步 ${String(sync.synced)} 个已分配 sandbox 的 capability。` : '。')
      + (sync.notes.length > 0 ? ` 注意：${sync.notes.join('；')}` : '')
    if (sync.errors.length > 0) {
      error.value = `Provider Route 已保存，但以下 sandbox 同步失败：${sync.errors.join('；')}`
    }
    return true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
    return false
  } finally {
    modelRouteSaving.value = ''
  }
}

async function refreshModelCatalog(credential: HostCredentialMetadata): Promise<void> {
  if (modelRouteDraft.value.baseUrl.trim() === '') {
    const preset = upstreamPresetForProvider(credential.provider, allUpstreamPresets.value, modelRouteDraft.value.interfaceType)
    if (preset !== undefined && preset.url !== '') {
      modelRouteDraft.value.upstreamPreset = preset.id
      applyModelRouteUpstreamPreset()
    }
  }
  if (modelRouteRefreshing.value !== '' || modelRouteSaving.value !== '') return
  modelRouteRefreshing.value = credential.id
  error.value = ''
  message.value = ''
  try {
    // Do not refresh with stale persisted metadata when local validation of the
    // edited route (headers/protocols/Base URL) failed.
    if (!await saveModelRoute(credential)) return
    const next = await refreshHostCredentialModels(credential.id)
    credentials.value = next
    if (next.credential !== undefined) {
      modelRouteDraft.value = modelRouteDraftFor(next.credential)
      const availablePrefixes = new Set(modelPrefixChoices.value.map(option => option.prefix))
      if (modelPrefix.value !== MODEL_PREFIX_ALL && !availablePrefixes.has(modelPrefix.value)) {
        modelPrefix.value = MODEL_PREFIX_ALL
      }
      modelPage.value = clampModelPage(modelPage.value, modelPageCount.value)
    }
    const sync = next.credential === undefined
      ? { synced: 0, errors: [] as readonly string[], notes: [] as readonly string[] }
      : await syncAssignedProviderRoutes(next.credential)
    const discoveredCount = next.credential?.modelRoute?.models?.length ?? 0
    const allowedCount = next.credential?.modelRoute?.allowedModels?.length ?? 0
    const selectionNote = allowedCount > 0 && allowedCount < discoveredCount
      ? `（当前允许列表选中 ${String(allowedCount)} 个，其余 ${String(discoveredCount - allowedCount)} 个需手动勾选）`
      : ''
    message.value = `已从上游刷新 ${String(discoveredCount)} 个模型${selectionNote}`
      + (sync.synced > 0 ? `，已同步 ${String(sync.synced)} 个已分配 sandbox。` : '。')
      + (sync.notes.length > 0 ? ` 注意：${sync.notes.join('；')}` : '')
    if (sync.errors.length > 0) {
      error.value = `模型已刷新，但以下 sandbox 同步失败：${sync.errors.join('；')}`
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    modelRouteRefreshing.value = ''
  }
}

function toggleAllowedModel(id: string): void {
  modelRouteDraft.value.allowedModels = modelRouteDraft.value.allowedModels.includes(id)
    ? modelRouteDraft.value.allowedModels.filter(item => item !== id)
    : [...modelRouteDraft.value.allowedModels, id]
}

function resetModelFilters(): void {
  modelSearch.value = ''
  modelSelectionFilter.value = 'all'
  modelPrefix.value = MODEL_PREFIX_ALL
  modelPage.value = 1
}

function clearModelFilters(): void {
  resetModelFilters()
}

function selectFilteredModels(): void {
  modelRouteDraft.value.allowedModels = [...selectFilteredModelIds(
    modelRouteDraft.value.allowedModels,
    filteredModels.value,
  )]
}

function unselectFilteredModels(): void {
  modelRouteDraft.value.allowedModels = [...unselectFilteredModelIds(
    modelRouteDraft.value.allowedModels,
    filteredModels.value,
  )]
}

function selectAllModels(): void {
  modelRouteDraft.value.allowedModels = modelRouteDraft.value.models.map(model => model.id)
}

function clearAllowedModels(): void {
  modelRouteDraft.value.allowedModels = []
}

function addManualModel(): void {
  const id = manualModelId.value.trim()
  if (id === '') return
  if (!modelRouteDraft.value.models.some(model => model.id === id)) {
    modelRouteDraft.value.models = [...modelRouteDraft.value.models, { id }]
  }
  if (!modelRouteDraft.value.allowedModels.includes(id)) {
    modelRouteDraft.value.allowedModels = [...modelRouteDraft.value.allowedModels, id]
  }
  manualModelId.value = ''
}

function updateModelEfforts(modelId: string, text: string): void {
  const efforts = [...new Set(text.split(',').map(value => value.trim()).filter(Boolean))]
  modelRouteDraft.value.models = modelRouteDraft.value.models.map(model => {
    if (model.id !== modelId) return model
    const { efforts: _previousEfforts, ...rest } = model
    return efforts.length === 0 ? rest : { ...rest, efforts }
  })
}

async function refreshAudit(): Promise<void> {
  if (auditLoading.value) return
  auditLoading.value = true
  auditError.value = ''
  try {
    auditEvents.value = await loadModelProxyAudit(100)
  } catch (cause) {
    auditEvents.value = []
    auditError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    auditLoading.value = false
  }
}

async function refresh(): Promise<void> {
  if (loading.value) return
  loading.value = true
  error.value = ''
  const [credentialResult, capabilityResult, sandboxResult, statusResult] = await Promise.allSettled([
    loadHostCredentials(),
    loadModelProxyCapabilities(),
    loadSandboxes(),
    loadModelProxyStatus(),
  ])
  if (credentialResult.status === 'fulfilled') credentials.value = credentialResult.value
  else {
    credentials.value = null
    error.value = `无法读取宿主 credential store：${credentialResult.reason instanceof Error ? credentialResult.reason.message : String(credentialResult.reason)}`
  }
  if (capabilityResult.status === 'fulfilled') capabilities.value = capabilityResult.value
  else {
    capabilities.value = []
    error.value = `无法读取 model proxy capability：${capabilityResult.reason instanceof Error ? capabilityResult.reason.message : String(capabilityResult.reason)}`
  }
  if (sandboxResult.status === 'fulfilled') sandboxes.value = sandboxResult.value.sandboxes
  else {
    sandboxes.value = []
    if (error.value === '') error.value = `无法读取 sandbox 列表：${sandboxResult.reason instanceof Error ? sandboxResult.reason.message : String(sandboxResult.reason)}`
  }
  if (statusResult.status === 'fulfilled') proxyStatus.value = statusResult.value
  else proxyStatus.value = null
  loading.value = false
}

async function createCredential(): Promise<void> {
  if (saving.value !== '') return
  const id = draft.value.id.trim()
  const provider = draft.value.provider.trim()
  if (id === '' || provider === '' || draft.value.secret === '') {
    error.value = 'Credential ID、Provider 和 API key 都不能为空。'
    return
  }
  if (credentials.value?.credentials.some(item => item.id === id)) {
    error.value = `Credential ID “${id}” 已存在；Provider 可以重复，但 Credential ID 是凭据 / Provider Route 的唯一主键，请换一个 ID。`
    return
  }
  saving.value = 'create'
  error.value = ''
  message.value = ''
  try {
    const baseUrl = draft.value.baseUrl.trim()
    const modelRoute = baseUrl === '' && draft.value.apiProtocols.length === 0 && draft.value.authMode === 'bearer'
      ? undefined
      : {
          ...(baseUrl === '' ? {} : { baseUrl }),
          ...(draft.value.apiProtocols.length === 0 ? {} : { apiProtocols: [...draft.value.apiProtocols] }),
          authMode: draft.value.authMode,
        }
    credentials.value = await saveHostCredential({
      id,
      provider,
      ...(draft.value.label.trim() === '' ? {} : { label: draft.value.label.trim() }),
      secret: draft.value.secret,
      ...(modelRoute === undefined ? {} : { modelRoute }),
    })
    draft.value = {
      id: '',
      provider,
      label: '',
      secret: '',
      upstreamPreset: 'custom',
      interfaceType: 'openai-chat',
      baseUrl: '',
      apiProtocols: ['openai-chat'],
      authMode: 'bearer',
    }
    message.value = `API key “${id}” 已保存到宿主 credential store；secret 不会返回 PWA，也不会进入 sandbox。`
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = ''
  }
}

async function rotateCredential(credential: HostCredentialMetadata): Promise<void> {
  if (saving.value !== '' || rotateSecret.value === '') return
  saving.value = `rotate:${credential.id}`
  error.value = ''
  message.value = ''
  try {
    credentials.value = await saveHostCredential({
      id: credential.id,
      provider: credential.provider,
      ...(credential.label === undefined ? {} : { label: credential.label }),
      secret: rotateSecret.value,
    })
    rotateSecret.value = ''
    rotatingId.value = ''
    message.value = `API key “${credential.id}” 的 secret 已原子替换，Provider Route、协议、模型目录与认证方式保持不变；sandbox 和 capability 不需要重启。`
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = ''
  }
}

async function removeCredential(credential: HostCredentialMetadata): Promise<void> {
  if (saving.value !== '') return
  const assignedCapabilities = capabilities.value.filter(capability => capability.credentialId === credential.id)
  const assignedNames = new Set(assignedCapabilities.map(capability => capability.sandboxName))
  const assignedSandboxes = sandboxes.value.filter(sandbox => assignedNames.has(sandbox.name))
  const running = assignedSandboxes.filter(sandbox => sandbox.status === 'running')
  if (running.length > 0) {
    error.value = `API key “${credential.id}” 仍分配给运行中的 sandbox：${running.map(sandbox => sandbox.name).join(', ')}。请先停止它们或改用其他 key。`
    return
  }
  if (assignedSandboxes.length > 0
    && !window.confirm(`删除前会先解绑 ${String(assignedSandboxes.length)} 个停止的 sandbox（${assignedSandboxes.map(sandbox => sandbox.name).join(', ')}），这些 sandbox 在重新分配 key 前无法使用模型。继续删除 API key？`)) return
  saving.value = `delete:${credential.id}`
  error.value = ''
  message.value = ''
  try {
    for (const sandbox of assignedSandboxes) {
      await detachSandboxModelProxyCredential(sandbox.name)
    }
    credentials.value = await deleteHostCredential(credential.id)
    message.value = assignedSandboxes.length === 0
      ? `API key “${credential.id}” 已删除。`
      : `API key “${credential.id}” 已删除，并从 ${String(assignedSandboxes.length)} 个停止的 sandbox 解绑。`
    await refresh()
    await refreshAudit()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = ''
  }
}

async function changeAssignment(credential: HostCredentialMetadata, sandbox: SandboxView, event: Event): Promise<void> {
  if (assigning.value !== '') return
  const checked = (event.target as HTMLInputElement).checked
  const capability = capabilityFor(sandbox)
  if (!checked) {
    if (capability === undefined || capability.credentialId !== credential.id) {
      await refresh()
      return
    }
    if (!window.confirm(`从 ${sandbox.name} 解绑 API key “${credential.id}”？capability 会被撤销，sandbox 在重新分配 key 前无法使用模型。`)) {
      await refresh()
      return
    }
    assigning.value = `${credential.id}:${sandbox.name}:detach`
    error.value = ''
    message.value = ''
    try {
      await detachSandboxModelProxyCredential(sandbox.name)
      message.value = `已从 ${sandbox.name} 解绑 API key “${credential.id}”。sandbox 现在处于 model proxy detached 状态。`
      await refresh()
      await refreshAudit()
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause)
      await refresh()
    } finally {
      assigning.value = ''
    }
    return
  }
  if (capability === undefined && sandbox.modelProxy?.detached !== true) {
    error.value = `sandbox ${sandbox.name} 没有可用的 model proxy capability，无法分配 API key。`
    await refresh()
    return
  }
  assigning.value = `${credential.id}:${sandbox.name}`
  error.value = ''
  message.value = ''
  try {
    await assignSandboxModelProxyCredential(sandbox.name, providerRouteAssignment(credential))
    message.value = `API key “${credential.id}” 已分配给 ${sandbox.name}（${sandbox.agentId}）。opaque capability 与 sidecar token 保持不变。`
    await refresh()
    await refreshAudit()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
    await refresh()
  } finally {
    assigning.value = ''
  }
}

onMounted(() => {
  void refresh()
  void refreshAudit()
})
</script>

<template>
  <div class="model-access-page">
    <section class="card">
      <div class="section-heading">
        <div>
          <h2>宿主 API Keys</h2>
          <p class="muted">
            真实 provider API key 只保存在宿主用户目录（0700/0600）。每条 API Key 同时是一条 Provider Route：
            可以保存 Base URL、非 secret 请求头、完整模型目录、允许使用的模型子集和每个模型的 effort。
            sandbox 只拿到 per-route opaque capability，sidecar 再把它替换成真实 key。
          </p>
        </div>
        <div class="job-actions">
          <button class="secondary" :disabled="loading" @click="refresh">{{ loading ? '刷新中…' : '刷新' }}</button>
          <button class="secondary" @click="emit('openSandboxes')">前往 Sandboxes 创建</button>
        </div>
      </div>
      <p v-if="proxyStatus" class="muted small-note">
        model proxy: <b>{{ proxyStatus.state }}</b>
        · active capabilities: <b>{{ proxyStatus.activeCapabilities }}</b>
        <template v-if="proxyStatus.endpoint"> · host endpoint: <code>{{ proxyStatus.endpoint }}</code></template>
        · credential store: <code>{{ credentials?.path ?? 'unavailable' }}</code>
      </p>
      <p v-if="error" class="error-text">{{ error }}</p>
      <p v-if="message" class="success-text">{{ message }}</p>
    </section>

    <section class="card">
      <h2>新增 API Key</h2>
      <div class="settings-grid">
        <label>Credential ID（唯一凭据 / Route ID，不可重复）
          <input v-model="draft.id" placeholder="my-anthropic-key" autocomplete="off" />
        </label>
        <label>Provider（来源标签，可重复；不决定上游协议）
          <input v-model="draft.provider" list="model-provider-options" placeholder="opencode-go" autocomplete="off" @change="applyDraftProviderPreset" />
          <datalist id="model-provider-options">
            <option value="openai" />
            <option value="anthropic" />
            <option value="qianwen" />
            <option value="qianwen-anthropic" />
            <option value="zhipu" />
            <option value="zhipu-anthropic" />
            <option value="zai-anthropic" />
            <option value="openrouter" />
            <option value="openai-compatible" />
          </datalist>
        </label>
        <label>标签（可选）<input v-model="draft.label" placeholder="Main OpenAI key" autocomplete="off" /></label>
        <label>API key（只写入宿主，不回显）
          <input v-model="draft.secret" type="password" autocomplete="new-password" placeholder="粘贴 provider secret" />
        </label>
        <label>接口类型（先选接口，再选 Base URL）
          <select v-model="draft.interfaceType" @change="applyDraftInterfaceType">
            <option v-for="option in MODEL_PROXY_INTERFACE_OPTIONS" :key="option.id" :value="option.id">{{ option.label }}</option>
          </select>
        </label>
        <label>Base URL 预设（按当前接口类型过滤）
          <div class="preset-row">
            <select v-model="draft.upstreamPreset" @change="applyDraftUpstreamPreset">
              <option v-for="option in draftPresetOptions" :key="option.id" :value="option.id">
                {{ option.label }}{{ option.url === '' ? '' : ` — ${option.url}` }}{{ option.custom ? '（自定义）' : '' }}
              </option>
            </select>
            <button
              v-if="draftSelectedPreset?.custom"
              class="secondary preset-delete"
              type="button"
              title="删除这个自定义 Base URL 预设"
              aria-label="删除自定义 Base URL 预设"
              @click="deleteDraftBaseUrlPreset"
            >×</button>
          </div>
        </label>
        <label>Provider Base URL（可选，也可稍后再配置）
          <div class="preset-row">
            <input v-model="draft.baseUrl" @input="markDraftBaseUrlCustom" :placeholder="draftBaseUrlPlaceholder" autocomplete="off" />
            <button class="secondary" type="button" :disabled="draft.baseUrl.trim() === ''" @click="saveDraftBaseUrlPreset">保存为预设</button>
          </div>
        </label>
        <label>认证头模式
          <select v-model="draft.authMode">
            <option v-for="option in MODEL_PROXY_AUTH_MODE_OPTIONS" :key="option.id" :value="option.id">{{ option.label }}</option>
          </select>
        </label>
      </div>
      <div class="wide-label">
        <strong>接口协议（可多选；默认随接口类型选择）</strong>
        <label v-for="option in MODEL_PROXY_PROTOCOL_OPTIONS" :key="option.id" class="check-row">
          <input v-model="draft.apiProtocols" type="checkbox" :value="option.id" @change="syncDraftInterfaceFromProtocols" />
          <span>{{ option.label }} <small class="muted small-note">{{ option.detail }}</small></span>
        </label>
        <p class="muted small-note">
          接口类型用于先筛选 Base URL 预设并推荐默认认证方式；实际保存的是下方可多选的接口协议。
          选择 Base URL 预设会自动带出 Base URL、协议与认证头方式。Provider 只是可读来源标签，可重复，不决定上游协议；
          Credential ID 才是唯一主键，重复 ID 会被拒绝。若 Base URL 为空，填写已知 Provider 后会自动匹配当前接口可用的预设。
          Claude Code 需要 Anthropic Messages；Codex 客户端使用 OpenAI Responses（Chat-only 上游会由宿主代理自动适配）；其他 OpenAI-compatible harness 使用 OpenAI Chat Completions。
        </p>
        <p class="muted small-note">
          OpenAI Chat 与 OpenAI Responses 通常共用同一个 Base URL（例如 OpenCode Go 的 <code>.../openai/v1</code>），
          区别在请求路径：Chat 走 <code>/chat/completions</code>，Codex Responses 走 <code>/responses</code>。宿主代理当前支持把 Codex 的 Responses 请求适配到声明为 Chat-only 的 Route（覆盖 OpenAI Chat 的请求/响应与流式事件）。
          Anthropic Messages 的 Base URL 填到 <code>/anthropic</code> 即可（Claude Code 会再追加 <code>/v1/messages</code>），
          不要填完整的 <code>/v1/messages</code>。手动输入的 Base URL 可点“保存为预设”留在本机默认列表，自定义预设可用 <code>×</code> 删除。
        </p>
        <p class="muted small-note">
          OpenAI 预设同时支持 Chat 与 Responses；OpenCode Go 预设同时覆盖 Chat / Responses，Anthropic Messages 使用独立的
          <code>.../inference/go/anthropic</code> 预设。Anthropic 官方与千问AI平台默认 <code>x-api-key</code>，GLM / Z.AI 等 Anthropic 兼容端点
          在选择对应预设后会自动改为 <code>bearer</code>。千问AI平台 <code>/apps/anthropic</code> 仅提供 <code>/v1/messages</code>，
          不提供 <code>/v1/models</code>，无法从上游刷新模型时请在下方手动添加模型 ID。不勾选任何协议仍表示兼容旧 Route 行为。
        </p>
      </div>
      <div class="job-actions">
        <button class="primary" :disabled="saving !== ''" @click="createCredential">{{ saving === 'create' ? '保存中…' : '保存 API Key' }}</button>
      </div>
      <p class="muted small-note">
        创建后可在下方卡片的运行实例列表中勾选分配。Credential ID 是唯一凭据 / Route 标识，Provider 只是可重复的来源标签。
        Base URL 预设仅把非 secret 的 URL / 协议 / 认证模式保存在本机浏览器；Provider secret 不会进入 browser localStorage、task、event、artifact、sandbox 或 proxy audit。
      </p>
    </section>

    <section class="card">
      <h2>已保存的 API Keys</h2>
      <p v-if="(credentials?.credentials.length ?? 0) === 0" class="muted">
        还没有宿主 API key。先在上方创建；然后为 model-proxy sandbox 勾选分配。
      </p>
      <div v-else class="credential-grid">
        <article v-for="credential in credentials?.credentials" :key="credential.id" class="credential-card">
          <header>
            <div>
              <h3><code>{{ credential.id }}</code></h3>
              <p class="muted small-note">{{ credential.provider }}<template v-if="credential.label"> · {{ credential.label }}</template></p>
            </div>
            <span class="key-badge">{{ assignedCount.get(credential.id) ?? 0 }} 个 sandbox</span>
          </header>
          <p class="muted small-note">
            secret: <b>stored host-only</b> · updated {{ new Date(credential.updatedAt).toLocaleString() }}
            <template v-if="credential.modelRoute?.apiProtocols?.length"> · protocols: <b>{{ credential.modelRoute.apiProtocols.join(', ') }}</b></template>
            <template v-if="credential.modelRoute?.authMode"> · auth: <b>{{ credential.modelRoute.authMode }}</b></template>
          </p>

          <div class="model-route-editor">
            <button class="secondary" :disabled="saving !== ''" @click="openModelRouteEditor(credential)">
              {{ editingModelRouteId === credential.id ? '收起模型设置' : '模型与 Provider 设置' }}
            </button>
            <div v-if="editingModelRouteId === credential.id" class="model-route-panel">
              <label>接口类型（先选接口，再选 Base URL）
                <select v-model="modelRouteDraft.interfaceType" @change="applyModelRouteInterfaceType">
                  <option v-for="option in MODEL_PROXY_INTERFACE_OPTIONS" :key="option.id" :value="option.id">{{ option.label }}</option>
                </select>
              </label>
              <label>Base URL 预设（按当前接口类型过滤）
                <div class="preset-row">
                  <select v-model="modelRouteDraft.upstreamPreset" @change="applyModelRouteUpstreamPreset">
                    <option v-for="option in modelRoutePresetOptions" :key="option.id" :value="option.id">
                      {{ option.label }}{{ option.url === '' ? '' : ` — ${option.url}` }}{{ option.custom ? '（自定义）' : '' }}
                    </option>
                  </select>
                  <button
                    v-if="modelRouteSelectedPreset?.custom"
                    class="secondary preset-delete"
                    type="button"
                    title="删除这个自定义 Base URL 预设"
                    aria-label="删除自定义 Base URL 预设"
                    @click="deleteModelRouteBaseUrlPreset"
                  >×</button>
                </div>
              </label>
              <label>Provider Base URL（可修改）
                <div class="preset-row">
                  <input v-model="modelRouteDraft.baseUrl" @input="markModelRouteBaseUrlCustom" :placeholder="modelRouteBaseUrlPlaceholder" />
                  <button class="secondary" type="button" :disabled="modelRouteDraft.baseUrl.trim() === ''" @click="saveModelRouteBaseUrlPreset">保存为预设</button>
                </div>
              </label>
              <label>认证头模式
                <select v-model="modelRouteDraft.authMode">
                  <option v-for="option in MODEL_PROXY_AUTH_MODE_OPTIONS" :key="option.id" :value="option.id">{{ option.label }} — {{ option.detail }}</option>
                </select>
              </label>
              <div class="wide-label">
                <strong>接口协议（可多选）</strong>
                <label v-for="option in MODEL_PROXY_PROTOCOL_OPTIONS" :key="option.id" class="check-row">
                  <input v-model="modelRouteDraft.apiProtocols" type="checkbox" :value="option.id" @change="syncModelRouteInterfaceFromProtocols" />
                  <span>{{ option.label }} <small class="muted small-note">{{ option.detail }}</small></span>
                </label>
                <p class="muted small-note">
                  打开历史 Route 时，若缺少接口协议或认证头方式，界面会从匹配的 Base URL / Provider 预设补齐默认值；保存后写入 Route。
                  历史未声明协议的 Route 仍按旧的 OpenAI 风格运行；显式声明后，SHE 会在创建/分配时校验协议兼容性。
                  Base URL 示例会随接口类型变化：OpenAI Chat / Responses 使用同一 <code>/openai/v1</code> 前缀，Anthropic Messages 使用 <code>/anthropic</code>。
                </p>
                <p class="muted small-note">{{ modelRouteRefreshHint }}</p>
              </div>
              <div>
                <strong>上游请求头（非 secret）</strong>
                <div v-for="(header, index) in modelRouteDraft.headers" :key="index" class="job-actions" style="margin-top: 0.35rem;">
                  <input v-model="header.name" list="model-route-header-names" :disabled="header.managed === true" placeholder="请求头名称，例如 x-opencode-session" style="flex: 1 1 180px;" />
                  <input v-model="header.value" :disabled="header.managed === true" placeholder="自动生成" style="flex: 1 1 240px;" />
                  <span v-if="header.managed" class="muted small-note">自动生成</span>
                  <button v-if="header.managed" class="secondary" type="button" @click="regenerateOpenCodeGoSessionHeader(header)">重新生成</button>
                  <button v-else class="secondary" type="button" @click="removeModelRouteHeader(index)">移除</button>
                </div>
                <datalist id="model-route-header-names">
                  <option v-for="name in MODEL_PROXY_HEADER_NAMES" :key="name" :value="name" />
                </datalist>
                <button class="secondary" type="button" style="margin-top: 0.35rem;" @click="addModelRouteHeader">添加请求头</button>
                <p class="muted small-note">
                  OpenCode Go 的 <code>x-opencode-session</code> 由 SHE 自动生成并维护，不需要手工填写；
                  只有其他 provider 的自定义请求头才需要编辑。若旧配置把 header 名称误填进 value，保存时会自动修复。
                </p>
              </div>
              <div class="job-actions">
                <input v-model="manualModelId" placeholder="手动填写模型 ID" />
                <button class="secondary" type="button" @click="addManualModel">加入列表</button>
                <button class="secondary" type="button" :disabled="modelRouteRefreshing !== ''" @click="refreshModelCatalog(credential)">
                  {{ modelRouteRefreshing === credential.id ? '刷新中…' : '从上游刷新模型' }}
                </button>
                <button class="secondary" type="button" @click="selectAllModels">全选（全部）</button>
                <button class="secondary" type="button" @click="clearAllowedModels">清空选择（不启用 allowlist）</button>
                <button class="primary" type="button" :disabled="modelRouteSaving !== ''" @click="saveModelRoute(credential)">
                  {{ modelRouteSaving === credential.id ? '保存中…' : '保存模型设置' }}
                </button>
              </div>
              <p class="muted small-note">
                共 {{ modelRouteDraft.models.length }} 个模型；勾选 {{ modelRouteDraft.allowedModels.length }} 个。
                未勾选任何模型时表示不启用 model allowlist（由上游决定）。Effort 用逗号分隔，例如 <code>low,medium,high</code>。
              </p>
              <div v-if="modelRouteDraft.models.length > 0" class="model-filter-bar">
                <div class="model-filter-row">
                  <input
                    v-model="modelSearch"
                    type="search"
                    class="model-filter-search"
                    placeholder="搜索模型 ID 或名称（空格分隔多关键字）"
                    aria-label="搜索模型"
                  />
                  <div class="model-filter-segmented" role="group" aria-label="按选择状态筛选">
                    <button type="button" class="secondary" :class="{ active: modelSelectionFilter === 'all' }" @click="modelSelectionFilter = 'all'">全部</button>
                    <button type="button" class="secondary" :class="{ active: modelSelectionFilter === 'selected' }" @click="modelSelectionFilter = 'selected'">已选</button>
                    <button type="button" class="secondary" :class="{ active: modelSelectionFilter === 'unselected' }" @click="modelSelectionFilter = 'unselected'">未选</button>
                  </div>
                  <select v-model="modelPrefix" aria-label="按模型前缀筛选">
                    <option :value="MODEL_PREFIX_ALL">全部前缀</option>
                    <option v-for="option in modelPrefixChoices" :key="option.prefix" :value="option.prefix">
                      {{ option.prefix }}（{{ option.count }}）
                    </option>
                  </select>
                </div>
                <div class="model-filter-row">
                  <span class="muted small-note">显示 {{ filteredModels.length }} / {{ modelRouteDraft.models.length }} 个；其中已选 {{ filteredSelectedCount }} 个</span>
                  <button class="secondary" type="button" :disabled="filteredModels.length === 0" @click="selectFilteredModels">勾选当前筛选（{{ filteredModels.length }}）</button>
                  <button class="secondary" type="button" :disabled="filteredModels.length === 0 || filteredSelectedCount === 0" @click="unselectFilteredModels">取消当前筛选（{{ filteredModels.length }}）</button>
                  <button v-if="hasActiveModelFilters" class="secondary" type="button" @click="clearModelFilters">清除筛选</button>
                </div>
                <p v-if="modelRouteDraft.allowedModels.length === 0" class="muted small-note model-allowlist-note">
                  当前未启用 allowlist（等同允许全部）；勾选任意模型后会创建允许列表。
                </p>
              </div>
              <div v-if="modelRouteDraft.models.length === 0" class="muted small-note">
                还没有模型。先填写 Base URL 和请求头并点击“从上游刷新模型”，或手动填写模型 ID。
              </div>
              <div v-else-if="filteredModels.length === 0" class="muted small-note model-filter-empty">
                没有匹配的模型。
                <button class="secondary" type="button" @click="clearModelFilters">清除筛选</button>
              </div>
              <div v-else class="model-catalog-list">
                <label v-for="model in pagedModels" :key="model.id" class="model-catalog-row">
                  <input type="checkbox" :checked="modelRouteDraft.allowedModels.includes(model.id)" @change="toggleAllowedModel(model.id)" />
                  <code>{{ model.id }}</code>
                  <span v-if="model.name" class="muted small-note">{{ model.name }}</span>
                  <input
                    :value="(model.efforts ?? []).join(',')"
                    placeholder="efforts: low,medium,high"
                    @change="updateModelEfforts(model.id, ($event.target as HTMLInputElement).value)"
                  />
                </label>
              </div>
              <div v-if="modelPageCount > 1" class="model-pagination">
                <button class="secondary" type="button" :disabled="modelPageSafe <= 1" @click="modelPage = modelPageSafe - 1">上一页</button>
                <span class="muted small-note">第 {{ modelPageSafe }} / {{ modelPageCount }} 页（每页 {{ MODEL_PAGE_SIZE }} 个）</span>
                <button class="secondary" type="button" :disabled="modelPageSafe >= modelPageCount" @click="modelPage = modelPageSafe + 1">下一页</button>
              </div>
            </div>
          </div>

          <div class="assignment-list">
            <strong>分配给运行实例</strong>
            <p v-if="proxySandboxes.length === 0" class="muted small-note">
              暂无 model-proxy sandbox。请先在 Sandboxes 创建 internal network + sidecar 的 sandbox。
            </p>
            <label v-for="sandbox in proxySandboxes" :key="sandbox.name" class="assignment-row">
              <input
                v-if="!hasMultipleProviderRoutes(sandbox.modelProxy?.routes)"
                type="checkbox"
                :checked="isAssigned(credential, sandbox)"
                :disabled="assigning !== '' || (capabilityFor(sandbox) === undefined && sandbox.modelProxy?.detached !== true)"
                @change="changeAssignment(credential, sandbox, $event)"
              />
              <span>
                <b>{{ sandboxAssignmentLabel(sandbox) }}</b>
                <small v-if="hasMultipleProviderRoutes(sandbox.modelProxy?.routes)">
                  已配置 {{ sandbox.modelProxy?.routes?.length ?? 0 }} 个 Provider Routes；请在 Sandbox 创建/转换流程中管理绑定。
                </small>
                <small v-else>{{ capabilityUsage(capabilityFor(sandbox)) }}<template v-if="sandbox.modelProxy?.detached"> · detached；勾选一条 key 可重新签发 capability</template></small>
              </span>
            </label>
          </div>

          <div class="credential-actions">
            <template v-if="rotatingId === credential.id">
              <input v-model="rotateSecret" type="password" autocomplete="new-password" placeholder="输入新的 provider secret" />
              <button class="primary" :disabled="saving !== '' || rotateSecret === ''" @click="rotateCredential(credential)">确认替换</button>
              <button class="secondary" :disabled="saving !== ''" @click="rotatingId = ''; rotateSecret = ''">取消</button>
            </template>
            <template v-else>
              <button class="secondary" :disabled="saving !== ''" @click="rotatingId = credential.id; rotateSecret = ''">更新 Secret</button>
              <button class="secondary danger" :disabled="saving !== '' || assigning !== ''" @click="removeCredential(credential)">删除</button>
            </template>
          </div>
        </article>
      </div>
    </section>

    <section class="card">
      <div class="section-heading">
        <div>
          <h2>最近 Proxy 活动</h2>
          <p class="muted">跨 model-proxy sandbox 的 metadata-only 生命周期记录；不包含 provider key、capability token、prompt 或响应正文。</p>
        </div>
        <button class="secondary" :disabled="auditLoading" @click="refreshAudit">{{ auditLoading ? '刷新中…' : '刷新活动' }}</button>
      </div>
      <p v-if="auditError" class="error-text">{{ auditError }}</p>
      <p v-else-if="auditEvents.length === 0" class="muted">还没有 lifecycle 记录。</p>
      <div v-else class="support-table-wrap">
        <table class="support-table">
          <thead><tr><th>时间</th><th>Sandbox</th><th>事件</th><th>Provider / Credential</th><th>Detail</th></tr></thead>
          <tbody>
            <tr v-for="event in [...auditEvents].reverse()" :key="`${event.at}:${event.type}:${event.sandboxName}:${event.capabilityId ?? ''}`">
              <td>{{ new Date(event.at).toLocaleString() }}</td>
              <td><code>{{ event.sandboxName }}</code></td>
              <td><b>{{ auditLabel(event.type) }}</b><template v-if="event.capabilityId"><br /><code>{{ event.capabilityId.slice(0, 8) }}…</code></template></td>
              <td>{{ event.provider ?? '-' }}<template v-if="event.credentialId"><br /><code>{{ event.credentialId }}</code></template></td>
              <td>{{ event.detail ?? '-' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="card proxy-performance-note">
      <h2>Proxy 会影响 agent 连续执行吗？</h2>
      <p>
        不会改变 agent 的 tool-use 循环。bash、编辑文件、执行测试等工具调用都在 sandbox 内直接运行，不经过 model proxy。
        只有每次向大模型发送新的推理请求时，才会多走一次
        <code>sandbox → local sidecar → host UDS proxy → provider</code> 的本地流式转发。
        相对 provider 推理耗时通常只有亚毫秒到几毫秒的额外延迟，SSE token/chunk 仍会边到边转发，不会等完整响应。
      </p>
      <p class="muted small-note">
        真正的多轮效率取决于 provider 延迟、agent 的并行策略和模型使用方式；proxy 不会串行化不同 sandbox 的请求，也不会介入工具执行。
      </p>
    </section>
  </div>
</template>

<style scoped>
.model-access-page { display: grid; gap: 1rem; }
.section-heading { display: flex; justify-content: space-between; gap: 1rem; align-items: flex-start; }
.credential-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.9rem; }
.credential-card { min-width: 0; border: 1px solid var(--border, #2b3340); border-radius: 12px; padding: 1rem; background: color-mix(in srgb, var(--card, #151a22) 88%, transparent); }
.credential-card header { display: flex; justify-content: space-between; gap: 0.8rem; align-items: flex-start; }
.credential-card h3 { margin: 0; }
.key-badge { border: 1px solid var(--border, #2b3340); border-radius: 999px; padding: 0.15rem 0.55rem; white-space: nowrap; font-size: 0.78rem; }
.assignment-list { display: grid; gap: 0.45rem; margin: 0.8rem 0; }
.assignment-row { display: flex; gap: 0.55rem; align-items: flex-start; padding: 0.45rem; border-radius: 8px; background: color-mix(in srgb, var(--bg, #0c1016) 55%, transparent); }
.assignment-row span { display: grid; gap: 0.15rem; }
.assignment-row small { opacity: 0.72; }
.credential-actions { display: flex; flex-wrap: wrap; gap: 0.45rem; align-items: center; }
.credential-actions input { flex: 1 1 180px; }
.preset-row { display: flex; gap: 0.4rem; align-items: center; }
.preset-row select, .preset-row input { flex: 1 1 auto; min-width: 0; }
.preset-delete { flex: 0 0 auto; padding-inline: 0.6rem; font-weight: 700; line-height: 1; }
.proxy-performance-note p { line-height: 1.65; }
.model-route-panel { display: grid; gap: 0.8rem; margin-top: 0.75rem; padding: 0.9rem; border: 1px solid var(--border, #2b3340); border-radius: 12px; background: rgba(2, 6, 23, .38); min-width: 0; }
.model-route-panel > label, .model-route-panel > div { display: grid; gap: 0.35rem; min-width: 0; }
.model-filter-bar { display: grid; gap: 0.45rem; padding: 0.6rem; border: 1px solid var(--border, #2b3340); border-radius: 8px; background: rgba(15, 23, 42, .35); }
.model-filter-row { display: flex; flex-wrap: wrap; gap: 0.45rem; align-items: center; }
.model-filter-row > input, .model-filter-row > select { flex: 1 1 180px; min-width: 0; }
.model-filter-search { flex: 2 1 260px; }
.model-filter-segmented { display: inline-flex; gap: 0.25rem; }
.model-filter-segmented button.active { border-color: var(--accent, #60a5fa); background: rgba(96, 165, 250, .18); color: var(--text, #e2e8f0); }
.model-allowlist-note { margin: 0; }
.model-filter-empty { display: flex; align-items: center; gap: 0.5rem; }
.model-pagination { display: flex; align-items: center; justify-content: center; gap: 0.6rem; }
.model-catalog-list { display: grid; gap: 0.4rem; max-height: 360px; overflow: auto; padding-right: 2px; }
.model-catalog-row { display: grid; grid-template-columns: auto minmax(120px, 1.3fr) minmax(0, 1fr) minmax(150px, .8fr); gap: 0.5rem; align-items: center; min-width: 0; padding: 0.45rem 0.55rem; border: 1px solid var(--border, #2b3340); border-radius: 8px; background: rgba(2, 6, 23, .35); }
.model-catalog-row code { min-width: 0; overflow-wrap: anywhere; }
.model-catalog-row input:not([type=checkbox]) { width: 100%; min-width: 0; }
.model-route-panel .wide-label { grid-column: 1 / -1; }
@media (max-width: 720px) {
  .section-heading { flex-direction: column; }
  .model-catalog-row { grid-template-columns: auto minmax(0, 1fr); }
  .model-catalog-row > span, .model-catalog-row > input:not([type=checkbox]) { grid-column: 2; }
}
</style>

/** Shared provider-route presets for Model Access and Sandbox configuration. */

import {
  MODEL_PROXY_API_PROTOCOLS,
  MODEL_PROXY_AUTH_MODES,
  type ModelProxyApiProtocol,
  type ModelProxyAuthMode,
} from '@she/protocol'

export type ModelProxyInterfaceType = ModelProxyApiProtocol

export interface ModelProxyInterfaceOption {
  readonly id: ModelProxyInterfaceType
  readonly label: string
  readonly detail: string
  readonly protocol: ModelProxyApiProtocol
  readonly defaultAuthMode: ModelProxyAuthMode
}

export interface ModelProxyUpstreamPreset {
  readonly id: string
  readonly label: string
  readonly url: string
  /** Default upstream protocols announced by this endpoint; omit when unknown. */
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  /** Default credential header mode for this endpoint. */
  readonly authMode: ModelProxyAuthMode
  /** True for user-saved presets persisted in browser preferences. */
  readonly custom?: boolean
}

export interface ModelRouteProtocolMetadataInput {
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  readonly authMode?: ModelProxyAuthMode
}

export interface ResolvedModelRouteProtocolMetadata {
  readonly apiProtocols: readonly ModelProxyApiProtocol[]
  readonly authMode: ModelProxyAuthMode
}

export interface ModelProxyCustomPresetInput {
  readonly url: string
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  readonly authMode?: ModelProxyAuthMode
  readonly label?: string
}

export interface ModelProxyCustomPresetResult {
  readonly presets: readonly ModelProxyUpstreamPreset[]
  readonly preset: ModelProxyUpstreamPreset
}

export const MODEL_PROXY_OPENCODE_GO_OPENAI_URL = 'https://opencode.ai/inference/go/openai/v1'
export const MODEL_PROXY_OPENCODE_GO_ANTHROPIC_URL = 'https://opencode.ai/inference/go/anthropic'

/**
 * Base URL examples shown as input placeholders. OpenAI Chat and OpenAI
 * Responses usually share the same base URL (for example OpenCode Go's
 * `/openai/v1`); only the request path and wire protocol differ. Anthropic
 * Messages reserves a separate `/anthropic` prefix because Claude Code
 * appends `/v1/messages` to it.
 */
export const MODEL_PROXY_BASE_URL_PLACEHOLDERS: Readonly<Record<ModelProxyInterfaceType, string>> = {
  'openai-chat': MODEL_PROXY_OPENCODE_GO_OPENAI_URL,
  'openai-responses': MODEL_PROXY_OPENCODE_GO_OPENAI_URL,
  'anthropic-messages': MODEL_PROXY_OPENCODE_GO_ANTHROPIC_URL,
}

export function modelProxyBaseUrlPlaceholder(type: ModelProxyInterfaceType): string {
  return MODEL_PROXY_BASE_URL_PLACEHOLDERS[type] ?? MODEL_PROXY_BASE_URL_PLACEHOLDERS['openai-chat']
}

/**
 * Primary interface choices shown before Base URL selection. These are UI
 * defaults for filtering presets; the persisted route still stores the full
 * optional `apiProtocols` array so multi-protocol endpoints remain supported.
 */
export const MODEL_PROXY_INTERFACE_OPTIONS: readonly ModelProxyInterfaceOption[] = [
  {
    id: 'openai-chat',
    label: 'OpenAI-compatible（Chat Completions）',
    detail: 'OpenCode / dsh / Kimi / MCode / Qwen 等 OpenAI-compatible harness',
    protocol: 'openai-chat',
    defaultAuthMode: 'bearer',
  },
  {
    id: 'openai-responses',
    label: 'OpenAI Responses（Codex）',
    detail: 'Codex 客户端使用 Responses API；宿主代理可将 Chat-only 路由适配为 /responses，原生 Responses 路由则直通',
    protocol: 'openai-responses',
    defaultAuthMode: 'bearer',
  },
  {
    id: 'anthropic-messages',
    label: 'Anthropic Messages（Claude Code）',
    detail: 'Claude Code 必需的 Anthropic Messages API；官方默认 x-api-key，部分兼容网关使用 bearer',
    protocol: 'anthropic-messages',
    defaultAuthMode: 'x-api-key',
  },
]

export const MODEL_PROXY_UPSTREAM_OPTIONS: readonly ModelProxyUpstreamPreset[] = [
  { id: 'opencode-go', label: 'OpenCode Go（OpenAI Chat / Responses，需要 x-opencode-session）', url: MODEL_PROXY_OPENCODE_GO_OPENAI_URL, apiProtocols: ['openai-chat', 'openai-responses'], authMode: 'bearer' },
  { id: 'opencode-go-anthropic', label: 'OpenCode Go（Anthropic Messages）', url: MODEL_PROXY_OPENCODE_GO_ANTHROPIC_URL, apiProtocols: ['anthropic-messages'], authMode: 'x-api-key' },
  { id: 'opencode', label: 'OpenCode Zen（OpenAI Chat / Responses）', url: 'https://opencode.ai/zen/v1', apiProtocols: ['openai-chat', 'openai-responses'], authMode: 'bearer' },
  { id: 'deepseek', label: 'DeepSeek', url: 'https://api.deepseek.com/v1', apiProtocols: ['openai-chat'], authMode: 'bearer' },
  { id: 'aliyun', label: '阿里云 DashScope（OpenAI compatible）', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiProtocols: ['openai-chat'], authMode: 'bearer' },
  { id: 'zhipu', label: '智谱 GLM（OpenAI compatible）', url: 'https://open.bigmodel.cn/api/paas/v4', apiProtocols: ['openai-chat'], authMode: 'bearer' },
  { id: 'zhipu-anthropic', label: '智谱 GLM（Anthropic Messages）', url: 'https://open.bigmodel.cn/api/anthropic', apiProtocols: ['anthropic-messages'], authMode: 'bearer' },
  { id: 'zai-anthropic', label: 'Z.AI GLM（Anthropic Messages）', url: 'https://api.z.ai/api/anthropic', apiProtocols: ['anthropic-messages'], authMode: 'bearer' },
  { id: 'kimi', label: 'Kimi / Moonshot', url: 'https://api.moonshot.cn/v1', apiProtocols: ['openai-chat'], authMode: 'bearer' },
  { id: 'anthropic', label: 'Anthropic 官方（Messages）', url: 'https://api.anthropic.com', apiProtocols: ['anthropic-messages'], authMode: 'x-api-key' },
  { id: 'qianwen-anthropic', label: '千问AI平台（Anthropic Messages）', url: 'https://maas.qianwenaiapi.com/apps/anthropic', apiProtocols: ['anthropic-messages'], authMode: 'x-api-key' },
  { id: 'openai', label: 'OpenAI', url: 'https://api.openai.com/v1', apiProtocols: ['openai-chat', 'openai-responses'], authMode: 'bearer' },
  { id: 'custom', label: '自定义（手动输入）', url: '', authMode: 'bearer' },
]

export const MODEL_PROXY_CREDENTIAL_PRESETS: Readonly<Record<string, string>> = {
  'opencode-go': 'opencode-go',
  'opencode-go-anthropic': 'opencode-go-anthropic',
  'opencode-anthropic': 'opencode-go-anthropic',
  'opencode-openai': 'opencode-go',
  opencode: 'opencode',
  deepseek: 'deepseek',
  aliyun: 'aliyun',
  dashscope: 'aliyun',
  zhipu: 'zhipu',
  zhipuai: 'zhipu',
  bigmodel: 'zhipu',
  'zhipu-anthropic': 'zhipu-anthropic',
  'glm-anthropic': 'zhipu-anthropic',
  'zai-anthropic': 'zai-anthropic',
  'zai': 'zai-anthropic',
  'z.ai': 'zai-anthropic',
  kimi: 'kimi',
  moonshot: 'kimi',
  anthropic: 'anthropic',
  qianwen: 'qianwen-anthropic',
  'qianwen-ai': 'qianwen-anthropic',
  qianwenai: 'qianwen-anthropic',
  qianwenaiapi: 'qianwen-anthropic',
  'qianwen-anthropic': 'qianwen-anthropic',
  openai: 'openai',
}

export const MODEL_PROXY_HEADER_NAMES = [
  'x-opencode-session',
  'x-api-key',
  'x-request-id',
  'anthropic-version',
  'openai-beta',
] as const

const CUSTOM_PRESET_STORAGE_KEY = 'she.modelProxyBaseUrlPresets.v1'
const CUSTOM_PRESET_ID_PATTERN = /^custom-[a-z0-9][a-z0-9._-]{0,57}$/
const MAX_CUSTOM_PRESETS = 32
const VALID_PROTOCOLS = new Set<string>(MODEL_PROXY_API_PROTOCOLS)
const VALID_AUTH_MODES = new Set<string>(MODEL_PROXY_AUTH_MODES)

type StorageReader = Pick<Storage, 'getItem'>
type StorageWriter = Pick<Storage, 'setItem'>

function browserLocalStorage(): StorageReader & StorageWriter | undefined {
  try {
    return typeof globalThis.localStorage === 'undefined' ? undefined : globalThis.localStorage
  } catch {
    return undefined
  }
}

function normalizePresetUrl(value: unknown): string {
  const text = String(value ?? '').trim()
  if (text === '') throw new Error('Base URL 不能为空。')
  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    throw new Error('Base URL 必须是绝对 URL。')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Base URL 必须是 http(s) URL。')
  if (parsed.username !== '' || parsed.password !== '') throw new Error('Base URL 不能包含用户名或密码。')
  if (parsed.search !== '' || parsed.hash !== '') throw new Error('Base URL 不能包含查询参数或片段。')
  return parsed.toString().replace(/\/+$/, '')
}

function normalizeCustomProtocols(value: unknown): ModelProxyApiProtocol[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0 || value.length > MODEL_PROXY_API_PROTOCOLS.length) {
    throw new Error('自定义 Base URL 预设至少需要一个有效接口协议。')
  }
  const protocols: ModelProxyApiProtocol[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !VALID_PROTOCOLS.has(item)) {
      throw new Error(`自定义 Base URL 预设包含未知协议：${String(item)}`)
    }
    if (protocols.includes(item as ModelProxyApiProtocol)) {
      throw new Error(`自定义 Base URL 预设包含重复协议：${item}`)
    }
    protocols.push(item as ModelProxyApiProtocol)
  }
  return protocols
}

function normalizeCustomAuthMode(value: unknown): ModelProxyAuthMode {
  if (value === undefined) return 'bearer'
  if (typeof value !== 'string' || !VALID_AUTH_MODES.has(value)) {
    throw new Error(`自定义 Base URL 预设认证模式无效：${String(value)}`)
  }
  return value as ModelProxyAuthMode
}

function presetLabelFromUrl(url: string): string {
  try {
    const parsed = new URL(url)
    const path = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.host}${path === '' ? '' : path}`
  } catch {
    return url
  }
}

function customPresetId(url: string, protocols: readonly ModelProxyApiProtocol[]): string {
  const input = `${url}|${[...protocols].sort().join(',')}`
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `custom-${(hash >>> 0).toString(36)}`
}

function parseCustomPreset(value: unknown): ModelProxyUpstreamPreset | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || !CUSTOM_PRESET_ID_PATTERN.test(record.id)) return undefined
  try {
    const url = normalizePresetUrl(record.url)
    const apiProtocols = normalizeCustomProtocols(record.apiProtocols)
    if (apiProtocols === undefined || apiProtocols.length === 0) return undefined
    const authMode = normalizeCustomAuthMode(record.authMode)
    const label = typeof record.label === 'string' && record.label.trim() !== ''
      ? record.label.trim().slice(0, 160)
      : presetLabelFromUrl(url)
    return { id: record.id, label, url, apiProtocols, authMode, custom: true }
  } catch {
    return undefined
  }
}

/** Read user-saved Base URL presets; malformed browser data is ignored. */
export function loadModelProxyCustomPresets(
  storage?: StorageReader | null,
): readonly ModelProxyUpstreamPreset[] {
  const target = storage === undefined ? browserLocalStorage() : storage
  if (target === null || target === undefined) return []
  let raw: string | null
  try {
    raw = target.getItem(CUSTOM_PRESET_STORAGE_KEY)
  } catch {
    return []
  }
  if (raw === null || raw.trim() === '') return []
  try {
    const parsed = JSON.parse(raw) as { readonly schema?: unknown; readonly presets?: unknown }
    const rows = parsed?.schema === 1 && Array.isArray(parsed.presets)
      ? parsed.presets
      : Array.isArray(parsed) ? parsed : []
    const result: ModelProxyUpstreamPreset[] = []
    const seen = new Set<string>()
    for (const row of rows) {
      const preset = parseCustomPreset(row)
      if (preset === undefined || seen.has(preset.id)) continue
      seen.add(preset.id)
      result.push(preset)
      if (result.length >= MAX_CUSTOM_PRESETS) break
    }
    return result
  } catch {
    return []
  }
}

/** Persist user-saved Base URL presets (never secrets). */
export function saveModelProxyCustomPresets(
  presets: readonly ModelProxyUpstreamPreset[],
  storage?: StorageWriter | null,
): void {
  const target = storage === undefined ? browserLocalStorage() : storage
  if (target === null || target === undefined) return
  const rows = presets
    .filter(preset => preset.custom === true)
    .slice(0, MAX_CUSTOM_PRESETS)
    .map(preset => ({
      id: preset.id,
      label: preset.label,
      url: preset.url,
      ...(preset.apiProtocols === undefined ? {} : { apiProtocols: [...preset.apiProtocols] }),
      authMode: preset.authMode,
    }))
  try {
    target.setItem(CUSTOM_PRESET_STORAGE_KEY, JSON.stringify({ schema: 1, presets: rows }))
  } catch {
    // Browser storage can be unavailable in hardened contexts; presets remain in memory.
  }
}

/** Add or update a custom preset derived from a manually entered Base URL. */
export function addModelProxyCustomPreset(
  existing: readonly ModelProxyUpstreamPreset[],
  input: ModelProxyCustomPresetInput,
): ModelProxyCustomPresetResult {
  const url = normalizePresetUrl(input.url)
  const apiProtocols = normalizeCustomProtocols(input.apiProtocols)
  if (apiProtocols === undefined || apiProtocols.length === 0) {
    throw new Error('保存 Base URL 预设前需要至少选择一个接口协议。')
  }
  const authMode = normalizeCustomAuthMode(input.authMode)
  const id = customPresetId(url, apiProtocols)
  const label = input.label !== undefined && input.label.trim() !== ''
    ? input.label.trim().slice(0, 160)
    : presetLabelFromUrl(url)
  const preset: ModelProxyUpstreamPreset = { id, label, url, apiProtocols, authMode, custom: true }
  const index = existing.findIndex(item => item.id === id)
  if (index >= 0) {
    return {
      presets: existing.map((item, itemIndex) => itemIndex === index ? preset : item),
      preset,
    }
  }
  if (existing.length >= MAX_CUSTOM_PRESETS) {
    throw new Error(`自定义 Base URL 预设最多保存 ${String(MAX_CUSTOM_PRESETS)} 条；请先删除不用的预设。`)
  }
  return { presets: [...existing, preset], preset }
}

export function removeModelProxyCustomPreset(
  existing: readonly ModelProxyUpstreamPreset[],
  id: string,
): readonly ModelProxyUpstreamPreset[] {
  return existing.filter(preset => preset.id !== id)
}

/** OpenCode Go requires a stable session header for every request. */
export function isOpenCodeGoBaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim())
    return parsed.hostname === 'opencode.ai'
      && (parsed.pathname === '/inference/go' || parsed.pathname.startsWith('/inference/go/'))
  } catch {
    return false
  }
}

export function upstreamPresetById(
  id: string,
  presets: readonly ModelProxyUpstreamPreset[] = MODEL_PROXY_UPSTREAM_OPTIONS,
): ModelProxyUpstreamPreset | undefined {
  return presets.find(option => option.id === id)
}

export function upstreamPresetForProvider(
  provider: string,
  presets: readonly ModelProxyUpstreamPreset[] = MODEL_PROXY_UPSTREAM_OPTIONS,
  protocol?: ModelProxyApiProtocol,
): ModelProxyUpstreamPreset | undefined {
  const id = MODEL_PROXY_CREDENTIAL_PRESETS[provider.trim().toLowerCase()]
  if (id === undefined) return undefined
  const direct = upstreamPresetById(id, presets)
  if (protocol === undefined || (direct !== undefined && upstreamPresetSupportsProtocol(direct, protocol))) return direct
  return presets.find(option => option.custom !== true
    && (option.id.startsWith(`${id}-`) || option.id.startsWith(`${id}.`))
    && upstreamPresetSupportsProtocol(option, protocol))
}

export function upstreamPresetForUrl(
  url: string,
  presets: readonly ModelProxyUpstreamPreset[] = MODEL_PROXY_UPSTREAM_OPTIONS,
): ModelProxyUpstreamPreset | undefined {
  const normalized = String(url ?? '').trim().replace(/\/+$/, '')
  if (normalized === '') return undefined
  return presets.find(option => option.url !== '' && option.url.replace(/\/+$/, '') === normalized)
}

export function modelProxyInterfaceOption(type: ModelProxyInterfaceType): ModelProxyInterfaceOption {
  return MODEL_PROXY_INTERFACE_OPTIONS.find(option => option.id === type) ?? MODEL_PROXY_INTERFACE_OPTIONS[0]!
}

/** Derive the primary UI interface from persisted protocols. */
export function interfaceTypeForProtocols(protocols: readonly ModelProxyApiProtocol[] | undefined): ModelProxyInterfaceType {
  if (protocols?.includes('anthropic-messages')) return 'anthropic-messages'
  if (protocols?.includes('openai-chat')) return 'openai-chat'
  if (protocols?.includes('openai-responses')) return 'openai-responses'
  return 'openai-chat'
}

/** Custom presets accept any manually configured endpoint. */
export function upstreamPresetSupportsProtocol(preset: ModelProxyUpstreamPreset, protocol: ModelProxyApiProtocol): boolean {
  if (preset.id === 'custom') return true
  return preset.apiProtocols?.includes(protocol) ?? false
}

/**
 * Presets shown for an interface type. The current selection is retained even
 * if it no longer matches, so an existing route never renders an empty select.
 */
export function upstreamPresetOptionsForInterface(
  type: ModelProxyInterfaceType,
  selectedPresetId?: string,
  presets: readonly ModelProxyUpstreamPreset[] = MODEL_PROXY_UPSTREAM_OPTIONS,
): readonly ModelProxyUpstreamPreset[] {
  const protocol = modelProxyInterfaceOption(type).protocol
  return presets.filter(option =>
    option.id === selectedPresetId || upstreamPresetSupportsProtocol(option, protocol))
}

/**
 * Fill missing route protocol/auth metadata from the matched preset. Explicit
 * route values always win, preserving historical and hand-edited routes.
 */
export function resolveModelRouteProtocolMetadata(
  route: ModelRouteProtocolMetadataInput | undefined,
  preset: ModelProxyUpstreamPreset | undefined,
): ResolvedModelRouteProtocolMetadata {
  const explicitProtocols = route?.apiProtocols?.filter(protocol => protocol.length > 0) ?? []
  const apiProtocols = explicitProtocols.length > 0
    ? [...explicitProtocols]
    : preset?.apiProtocols === undefined
      ? []
      : [...preset.apiProtocols]
  const presetProtocols = preset?.apiProtocols
  const presetMatchesProtocols = preset !== undefined
    && (apiProtocols.length === 0
      || presetProtocols === undefined
      || apiProtocols.some(protocol => presetProtocols.includes(protocol)))
  return {
    apiProtocols,
    authMode: route?.authMode ?? (preset !== undefined && presetMatchesProtocols ? preset.authMode : 'bearer'),
  }
}

export interface ModelProxyProtocolSelectionState {
  readonly apiProtocols: readonly ModelProxyApiProtocol[]
  readonly authMode: ModelProxyAuthMode
  readonly upstreamPreset: string
  readonly baseUrl: string
}

export interface ModelProxyProtocolSelectionUpdate {
  readonly apiProtocols: ModelProxyApiProtocol[]
  readonly authMode: ModelProxyAuthMode
  readonly upstreamPreset: string
  readonly baseUrl: string
}

function retainedPresetBaseUrl(
  preset: ModelProxyUpstreamPreset | undefined,
  baseUrl: string,
): string {
  return preset !== undefined
    && preset.id !== 'custom'
    && preset.url !== ''
    && baseUrl.trim() === preset.url
    ? ''
    : baseUrl
}

/**
 * Apply a primary interface choice: select that protocol, keep a compatible
 * preset, and otherwise reset to custom using the interface's default auth.
 * Clearing a known preset URL avoids leaving an OpenAI URL on an Anthropic
 * route after the user explicitly switches interface type.
 */
export function resolveInterfaceTypeSelection(
  type: ModelProxyInterfaceType,
  state: ModelProxyProtocolSelectionState,
  presets: readonly ModelProxyUpstreamPreset[] = MODEL_PROXY_UPSTREAM_OPTIONS,
): ModelProxyProtocolSelectionUpdate {
  const option = modelProxyInterfaceOption(type)
  const preset = upstreamPresetById(state.upstreamPreset, presets)
  const keepPreset = preset !== undefined
    && preset.id !== 'custom'
    && upstreamPresetSupportsProtocol(preset, option.protocol)
  return {
    apiProtocols: [option.protocol],
    authMode: keepPreset ? preset.authMode : option.defaultAuthMode,
    upstreamPreset: keepPreset ? state.upstreamPreset : 'custom',
    baseUrl: keepPreset ? state.baseUrl : retainedPresetBaseUrl(preset, state.baseUrl),
  }
}

/**
 * Keep advanced protocol checkboxes coherent with the selected preset. If the
 * checked protocols no longer overlap a known preset's declared protocols,
 * switch to custom instead of silently keeping a misleading preset label.
 */
export function resolveProtocolSelectionUpdate(
  protocols: readonly ModelProxyApiProtocol[],
  state: ModelProxyProtocolSelectionState,
  presets: readonly ModelProxyUpstreamPreset[] = MODEL_PROXY_UPSTREAM_OPTIONS,
): ModelProxyProtocolSelectionUpdate {
  const preset = upstreamPresetById(state.upstreamPreset, presets)
  const incompatible = preset !== undefined
    && preset.id !== 'custom'
    && protocols.length > 0
    && !protocols.some(protocol => upstreamPresetSupportsProtocol(preset, protocol))
  return {
    apiProtocols: [...protocols],
    authMode: state.authMode,
    upstreamPreset: incompatible ? 'custom' : state.upstreamPreset,
    baseUrl: incompatible ? retainedPresetBaseUrl(preset, state.baseUrl) : state.baseUrl,
  }
}

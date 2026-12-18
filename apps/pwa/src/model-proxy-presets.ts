/** Shared provider-route presets for Model Access and Sandbox configuration. */

import type { ModelProxyApiProtocol, ModelProxyAuthMode } from '@she/protocol'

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
}

export interface ModelRouteProtocolMetadataInput {
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  readonly authMode?: ModelProxyAuthMode
}

export interface ResolvedModelRouteProtocolMetadata {
  readonly apiProtocols: readonly ModelProxyApiProtocol[]
  readonly authMode: ModelProxyAuthMode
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
    detail: 'Codex 必需的 Responses API',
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
  { id: 'opencode-go', label: 'OpenCode Go（需要 x-opencode-session）', url: 'https://opencode.ai/inference/go/openai/v1', apiProtocols: ['openai-chat'], authMode: 'bearer' },
  { id: 'opencode', label: 'OpenCode Zen', url: 'https://opencode.ai/zen/v1', apiProtocols: ['openai-chat'], authMode: 'bearer' },
  { id: 'deepseek', label: 'DeepSeek', url: 'https://api.deepseek.com/v1', apiProtocols: ['openai-chat'], authMode: 'bearer' },
  { id: 'aliyun', label: '阿里云 DashScope（OpenAI compatible）', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiProtocols: ['openai-chat'], authMode: 'bearer' },
  { id: 'zhipu', label: '智谱 GLM（OpenAI compatible）', url: 'https://open.bigmodel.cn/api/paas/v4', apiProtocols: ['openai-chat'], authMode: 'bearer' },
  { id: 'zhipu-anthropic', label: '智谱 GLM（Anthropic Messages）', url: 'https://open.bigmodel.cn/api/anthropic', apiProtocols: ['anthropic-messages'], authMode: 'bearer' },
  { id: 'zai-anthropic', label: 'Z.AI GLM（Anthropic Messages）', url: 'https://api.z.ai/api/anthropic', apiProtocols: ['anthropic-messages'], authMode: 'bearer' },
  { id: 'kimi', label: 'Kimi / Moonshot', url: 'https://api.moonshot.cn/v1', apiProtocols: ['openai-chat'], authMode: 'bearer' },
  { id: 'anthropic', label: 'Anthropic 官方（Messages）', url: 'https://api.anthropic.com', apiProtocols: ['anthropic-messages'], authMode: 'x-api-key' },
  { id: 'openai', label: 'OpenAI', url: 'https://api.openai.com/v1', apiProtocols: ['openai-chat', 'openai-responses'], authMode: 'bearer' },
  { id: 'custom', label: '自定义（手动输入）', url: '', authMode: 'bearer' },
]

export const MODEL_PROXY_CREDENTIAL_PRESETS: Readonly<Record<string, string>> = {
  'opencode-go': 'opencode-go',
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
  openai: 'openai',
}

export const MODEL_PROXY_HEADER_NAMES = [
  'x-opencode-session',
  'x-api-key',
  'x-request-id',
  'anthropic-version',
  'openai-beta',
] as const

export function upstreamPresetById(id: string): ModelProxyUpstreamPreset | undefined {
  return MODEL_PROXY_UPSTREAM_OPTIONS.find(option => option.id === id)
}

export function upstreamPresetForProvider(provider: string): ModelProxyUpstreamPreset | undefined {
  const id = MODEL_PROXY_CREDENTIAL_PRESETS[provider.trim().toLowerCase()]
  return id === undefined ? undefined : upstreamPresetById(id)
}

export function upstreamPresetForUrl(url: string): ModelProxyUpstreamPreset | undefined {
  const normalized = String(url ?? '').trim().replace(/\/+$/, '')
  if (normalized === '') return undefined
  return MODEL_PROXY_UPSTREAM_OPTIONS.find(option => option.url !== '' && option.url.replace(/\/+$/, '') === normalized)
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
): readonly ModelProxyUpstreamPreset[] {
  const protocol = modelProxyInterfaceOption(type).protocol
  return MODEL_PROXY_UPSTREAM_OPTIONS.filter(option =>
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
): ModelProxyProtocolSelectionUpdate {
  const option = modelProxyInterfaceOption(type)
  const preset = upstreamPresetById(state.upstreamPreset)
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
): ModelProxyProtocolSelectionUpdate {
  const preset = upstreamPresetById(state.upstreamPreset)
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

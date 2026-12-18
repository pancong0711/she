/** Shared provider-route presets for Model Access and Sandbox configuration. */

import type { ModelProxyApiProtocol, ModelProxyAuthMode } from '@she/protocol'

export interface ModelProxyUpstreamPreset {
  readonly id: string
  readonly label: string
  readonly url: string
  /** Default upstream protocols announced by this endpoint; omit when unknown. */
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  /** Default credential header mode for this endpoint. */
  readonly authMode: ModelProxyAuthMode
}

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

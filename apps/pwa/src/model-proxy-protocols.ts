/** Protocol/auth metadata and recipe compatibility rules for Model Access and Sandboxes. */

import {
  MODEL_PROXY_API_PROTOCOLS,
  MODEL_PROXY_AUTH_MODES,
  modelProxyRouteSupportsClientProtocol,
  type ModelProxyApiProtocol,
  type ModelProxyAuthMode,
} from '@she/protocol'

export const MODEL_PROXY_PROTOCOL_OPTIONS: readonly {
  readonly id: ModelProxyApiProtocol
  readonly label: string
  readonly detail: string
}[] = [
  { id: 'openai-chat', label: 'OpenAI Chat Completions', detail: 'OpenAI-compatible /chat/completions' },
  { id: 'openai-responses', label: 'OpenAI Responses', detail: 'OpenAI Responses API（Codex 客户端协议；Chat-only 路由可由宿主代理适配）' },
  { id: 'anthropic-messages', label: 'Anthropic Messages', detail: 'Anthropic /v1/messages（Claude Code 必需）' },
]

export const MODEL_PROXY_AUTH_MODE_OPTIONS: readonly {
  readonly id: ModelProxyAuthMode
  readonly label: string
  readonly detail: string
}[] = [
  { id: 'bearer', label: 'Authorization: Bearer（默认）', detail: '宿主注入 Authorization: Bearer <secret>' },
  { id: 'x-api-key', label: 'x-api-key（Anthropic 官方）', detail: '宿主注入 x-api-key: <secret>' },
]

export interface ModelProxyRecipeConstraint {
  readonly agentId?: string
  readonly protocols?: readonly string[]
  readonly maxRoutes?: number
}

export interface ModelProxyProtocolRoute {
  readonly id?: string
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  readonly authMode?: ModelProxyAuthMode
}

export function isModelProxyApiProtocol(value: unknown): value is ModelProxyApiProtocol {
  return typeof value === 'string' && (MODEL_PROXY_API_PROTOCOLS as readonly string[]).includes(value)
}

export function isModelProxyAuthMode(value: unknown): value is ModelProxyAuthMode {
  return typeof value === 'string' && (MODEL_PROXY_AUTH_MODES as readonly string[]).includes(value)
}

export function modelProxyProtocolLabel(protocol: string): string {
  return MODEL_PROXY_PROTOCOL_OPTIONS.find(option => option.id === protocol)?.label ?? protocol
}

export function modelProxyAuthModeLabel(mode: string | undefined): string {
  return MODEL_PROXY_AUTH_MODE_OPTIONS.find(option => option.id === (mode ?? 'bearer'))?.label ?? (mode ?? 'bearer')
}

/**
 * Routes without explicit protocols remain compatible for historical configs.
 * Once a route declares protocols, at least one agent client protocol must be
 * supported either natively or through a registered host-proxy adaptation.
 */
export function routeAllowsRecipeProtocols(
  apiProtocols: readonly ModelProxyApiProtocol[] | undefined,
  requiredProtocols: readonly string[] | undefined,
): boolean {
  if (requiredProtocols === undefined || requiredProtocols.length === 0) return true
  if (apiProtocols === undefined) return true
  return requiredProtocols.some(protocol =>
    isModelProxyApiProtocol(protocol) && modelProxyRouteSupportsClientProtocol(apiProtocols, protocol))
}

export function credentialSupportsRecipeConstraint(
  credential: { readonly id?: string; readonly modelRoute?: { readonly apiProtocols?: readonly ModelProxyApiProtocol[] } },
  constraint: ModelProxyRecipeConstraint | undefined,
): boolean {
  return routeAllowsRecipeProtocols(credential.modelRoute?.apiProtocols, constraint?.protocols)
}

/** Fail closed when an explicit protocol or route count conflicts with a recipe. */
export function assertModelProxyRecipeCompatibility(
  routes: readonly ModelProxyProtocolRoute[],
  constraint: ModelProxyRecipeConstraint | undefined,
): void {
  if (constraint === undefined) return
  const required = (constraint.protocols ?? []).filter(isModelProxyApiProtocol)
  const agent = constraint.agentId ?? 'Agent'
  if (required.length > 0) {
    for (const route of routes) {
      if (!routeAllowsRecipeProtocols(route.apiProtocols, required)) {
        const declared = (route.apiProtocols ?? []).map(modelProxyProtocolLabel).join('、')
        const wanted = required.map(modelProxyProtocolLabel).join(' 或 ')
        throw new Error(
          `${agent} 需要 ${wanted}（或其上游协议可由宿主代理适配），但 Provider Route “${route.id ?? 'unknown'}” 声明的是 ${declared}。`
          + '请到 Model Access 修改接口协议，或改选兼容的 Provider Route。',
        )
      }
    }
  }
  if (constraint.maxRoutes !== undefined && routes.length > constraint.maxRoutes) {
    throw new Error(
      `${agent} 最多支持 ${String(constraint.maxRoutes)} 条 Provider Route，当前选择了 ${String(routes.length)} 条。`
      + '请只保留一条兼容的 Provider Route。',
    )
  }
}

/**
 * Mirror the companion's protocol-aware model discovery branch so the UI can
 * explain which endpoint refresh will call. Mixed OpenAI + Anthropic routes
 * intentionally keep OpenAI discovery precedence for backward compatibility.
 */
export function modelCatalogRefreshStrategy(
  apiProtocols: readonly ModelProxyApiProtocol[] | undefined,
): 'openai' | 'anthropic' {
  const protocols = apiProtocols ?? []
  return protocols.length > 0
    && !protocols.some(protocol => protocol === 'openai-chat' || protocol === 'openai-responses')
    && protocols.includes('anthropic-messages')
    ? 'anthropic'
    : 'openai'
}

export function modelCatalogRefreshHint(apiProtocols: readonly ModelProxyApiProtocol[] | undefined): string {
  const protocols = apiProtocols ?? []
  const strategy = modelCatalogRefreshStrategy(protocols)
  const mixed = strategy === 'openai'
    && protocols.includes('anthropic-messages')
    && protocols.some(protocol => protocol === 'openai-chat' || protocol === 'openai-responses')
  if (mixed) {
    return '当前 Route 同时声明了 OpenAI 与 Anthropic 协议；模型刷新会按 OpenAI 方式请求 <baseUrl>/models。'
      + '不同协议建议拆成独立 Provider Route。'
  }
  if (strategy === 'anthropic') {
    return 'Anthropic Messages 路由刷新模型时请求 <baseUrl>/v1/models（baseUrl 已以 /v1 结尾时不重复拼接），并携带 anthropic-version: 2023-06-01。部分 Anthropic 兼容网关（如千问AI平台 /apps/anthropic）不提供 /v1/models；若返回 404，请手动添加模型 ID。'
  }
  return 'OpenAI Chat / Responses 路由刷新模型时请求 <baseUrl>/models，并按认证头模式注入凭据。'
}

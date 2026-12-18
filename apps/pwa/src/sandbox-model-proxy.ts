/** Pure Sandbox model-proxy form/spec helpers shared by the Sandboxes page. */

import type { HostCredentialMetadata, SandboxSpec } from './api'
import { assertModelProxyRecipeCompatibility, type ModelProxyRecipeConstraint } from './model-proxy-protocols'

export interface ModelProxyHeader {
  readonly name: string
  readonly value: string
}

export type SandboxModelProxyRoute = NonNullable<NonNullable<SandboxSpec['modelProxy']>['routes']>[number]

function requireNonNegativeInteger(value: number, message: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(message)
  return value
}

function requireNonNegativeNumber(value: number, message: string): number {
  if (!Number.isFinite(value) || value < 0) throw new Error(message)
  return value
}

/** Ensure OpenCode Go routes carry a non-empty per-session header. */
export function ensureOpenCodeSessionHeader(
  headers: readonly ModelProxyHeader[],
  createId: () => string = () => crypto.randomUUID(),
): readonly ModelProxyHeader[] {
  const next = headers.map(header => ({ ...header }))
  const existing = next.find(header => header.name.trim().toLowerCase() === 'x-opencode-session' && header.value.trim() !== '')
  if (existing !== undefined) return next
  const empty = next.find(header => header.name.trim() === '' && header.value.trim() === '')
  const value = { name: 'x-opencode-session', value: createId() }
  if (empty === undefined) next.push(value)
  else Object.assign(empty, value)
  return next
}

export function appendModelProxyHeader(headers: readonly ModelProxyHeader[]): readonly ModelProxyHeader[] {
  return [...headers, { name: '', value: '' }]
}

export function removeModelProxyHeader(headers: readonly ModelProxyHeader[], index: number): readonly ModelProxyHeader[] {
  return headers.filter((_header, itemIndex) => itemIndex !== index)
}

export interface BuildModelProxyRoutesInput {
  readonly credentials: readonly HostCredentialMetadata[]
  readonly legacyCredentialId: string
  readonly hostCredentials: readonly HostCredentialMetadata[]
  readonly maxRequests: number
  readonly maxTotalTokens: number
  readonly maxEstimatedCostUsd: number
  /** Recipe protocol/route-count constraint for fail-closed PWA validation. */
  readonly compatibility?: ModelProxyRecipeConstraint
}

export function buildModelProxyRoutes(input: BuildModelProxyRoutesInput): readonly SandboxModelProxyRoute[] {
  const credentials = [...input.credentials]
  if (credentials.length === 0 && input.legacyCredentialId !== '') {
    const legacy = input.hostCredentials.find(item => item.id === input.legacyCredentialId)
    if (legacy !== undefined) credentials.push(legacy)
  }
  if (credentials.length === 0) throw new Error('model-proxy 模式必须选择至少一个 Model Access Provider Route。')
  const maxRequests = Number(input.maxRequests)
  const maxTotalTokens = Number(input.maxTotalTokens)
  const maxEstimatedCostUsd = Number(input.maxEstimatedCostUsd)
  const routes = credentials.map(credential => {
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
      ...(route.apiProtocols === undefined ? {} : { apiProtocols: [...route.apiProtocols] }),
      ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
      ...(catalog.length === 0 ? {} : { models: catalog.filter(model => allowedModels.includes(model.id)) }),
      ...(route.upstreamHeaders === undefined ? {} : { upstreamHeaders: route.upstreamHeaders }),
      ...(maxRequests === 0 ? {} : { maxRequests }),
      ...(maxTotalTokens === 0 ? {} : { maxTotalTokens }),
      ...(maxEstimatedCostUsd === 0 ? {} : { maxEstimatedCostUsd }),
    }
  })
  assertModelProxyRecipeCompatibility(routes, input.compatibility)
  return routes
}

export interface BuildCreateModelProxySpecInput extends BuildModelProxyRoutesInput {
  readonly autoConfigureAgent: boolean
}

export function buildCreateModelProxySpec(input: BuildCreateModelProxySpecInput): NonNullable<SandboxSpec['modelProxy']> {
  const routes = buildModelProxyRoutes(input)
  const maxRequests = requireNonNegativeInteger(Number(input.maxRequests), 'model-proxy max requests 必须是非负整数（0 表示不限制）。')
  const maxTotalTokens = requireNonNegativeInteger(Number(input.maxTotalTokens), 'model-proxy max total tokens 必须是非负整数。')
  const maxEstimatedCostUsd = requireNonNegativeNumber(Number(input.maxEstimatedCostUsd), 'model-proxy max estimated cost USD 必须是非负数。')
  const first = routes[0]!
  return {
    provider: first.provider,
    credentialId: first.credentialId,
    upstreamBaseUrl: first.upstreamBaseUrl,
    ...(first.apiProtocols === undefined ? {} : { apiProtocols: first.apiProtocols }),
    ...(first.authMode === undefined ? {} : { authMode: first.authMode }),
    routes,
    defaultRouteId: first.id,
    ...(first.allowedModels?.[0] === undefined ? {} : { defaultModelId: first.allowedModels[0] }),
    ...(maxRequests === 0 ? {} : { maxRequests }),
    ...(maxTotalTokens === 0 ? {} : { maxTotalTokens }),
    ...(maxEstimatedCostUsd === 0 ? {} : { maxEstimatedCostUsd }),
    autoConfigureAgent: input.autoConfigureAgent,
  }
}

export interface BuildConvertModelProxySpecInput {
  readonly credentials: readonly HostCredentialMetadata[]
  readonly legacyCredentialId: string
  readonly hostCredentials: readonly HostCredentialMetadata[]
  readonly upstream: string
  readonly models: string
  readonly maxRequests: number
  readonly maxTotalTokens: number
  readonly maxEstimatedCostUsd: number
  readonly autoConfigureAgent: boolean
  readonly compatibility?: ModelProxyRecipeConstraint
}

export function buildConvertModelProxySpec(input: BuildConvertModelProxySpecInput): NonNullable<SandboxSpec['modelProxy']> {
  const credentials = [...input.credentials]
  if (credentials.length === 0 && input.legacyCredentialId !== '') {
    const legacy = input.hostCredentials.find(item => item.id === input.legacyCredentialId)
    if (legacy !== undefined) credentials.push(legacy)
  }
  if (credentials.length === 0) throw new Error('转换必须选择至少一个 Model Access Provider Route。')
  const maxRequests = requireNonNegativeInteger(Number(input.maxRequests), 'model-proxy max requests 必须是非负整数（0 表示不限制）。')
  const maxTotalTokens = requireNonNegativeInteger(Number(input.maxTotalTokens), 'model-proxy max total tokens 必须是非负整数。')
  const maxEstimatedCostUsd = requireNonNegativeNumber(Number(input.maxEstimatedCostUsd), 'model-proxy max estimated cost USD 必须是非负数。')
  const routes = credentials.map(credential => {
    const routeMetadata = credential.modelRoute
    const upstream = (routeMetadata?.baseUrl ?? input.upstream).trim()
    if (!/^https?:\/\//.test(upstream)) throw new Error(`Provider Route “${credential.id}” 的 Base URL 必须是 http(s) URL。`)
    const routeModels = routeMetadata?.allowedModels?.length
      ? [...routeMetadata.allowedModels]
      : (routeMetadata?.models ?? []).map(model => model.id)
    const models = routeModels.length > 0
      ? routeModels
      : input.models.split(',').map(value => value.trim()).filter(value => value !== '')
    if (models.length === 0) throw new Error(`Provider Route “${credential.id}” 没有可用模型。`)
    return {
      id: credential.id,
      provider: credential.provider,
      credentialId: credential.id,
      upstreamBaseUrl: upstream,
      allowedModels: models,
      ...(routeMetadata?.apiProtocols === undefined ? {} : { apiProtocols: [...routeMetadata.apiProtocols] }),
      ...(routeMetadata?.authMode === undefined ? {} : { authMode: routeMetadata.authMode }),
      ...((routeMetadata?.models?.length ?? 0) === 0 ? {} : { models: routeMetadata!.models!.filter(model => models.includes(model.id)) }),
      ...(routeMetadata?.upstreamHeaders === undefined ? {} : { upstreamHeaders: routeMetadata.upstreamHeaders }),
      ...(maxRequests === 0 ? {} : { maxRequests }),
      ...(maxTotalTokens === 0 ? {} : { maxTotalTokens }),
      ...(maxEstimatedCostUsd === 0 ? {} : { maxEstimatedCostUsd }),
    }
  })
  assertModelProxyRecipeCompatibility(routes, input.compatibility)
  const first = routes[0]!
  return {
    provider: first.provider,
    credentialId: first.credentialId,
    upstreamBaseUrl: first.upstreamBaseUrl,
    ...(first.apiProtocols === undefined ? {} : { apiProtocols: first.apiProtocols }),
    ...(first.authMode === undefined ? {} : { authMode: first.authMode }),
    routes,
    defaultRouteId: first.id,
    defaultModelId: first.allowedModels[0]!,
    ...(maxRequests === 0 ? {} : { maxRequests }),
    ...(maxTotalTokens === 0 ? {} : { maxTotalTokens }),
    ...(maxEstimatedCostUsd === 0 ? {} : { maxEstimatedCostUsd }),
    autoConfigureAgent: input.autoConfigureAgent,
  }
}

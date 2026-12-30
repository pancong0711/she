/** Model-proxy sidecar naming, validation and token-file lifecycle for sandboxes. */

import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { MODEL_PROXY_API_PROTOCOLS, MODEL_PROXY_AUTH_MODES, type ModelProxyApiProtocol, type ModelProxyAuthMode, type SandboxModelProxyRouteModelSpec, type SandboxModelProxyRouteSpec, type SandboxModelProxySpec, type SandboxSpec } from '@she/protocol'
import { BrokerError } from './errors.js'
import { assertAgentModelProxyProtocolCompatibility } from './model-proxy-protocol.js'

export function modelProxyContainerName(sandboxName: string): string {
  return `she-${sandboxName}-model-proxy`
}

/**
 * Docker label recording the host model-proxy socket identity mounted into the
 * sidecar. A bind mount pins the socket inode: when the control plane restarts,
 * the old sidecar keeps a dead mount even though the host path exists again.
 * The broker compares this label with the current socket inode and recreates
 * stale sidecars before sandbox model calls fail with 502s.
 */
export const MODEL_PROXY_SOCKET_ID_LABEL = 'she.model-proxy-socket-id'

export async function modelProxySocketIdentity(path: string): Promise<string | undefined> {
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink() || !info.isSocket()) return undefined
    // `ino` can be reused immediately after unlink. Include ctime so a socket
    // recreated by the control plane is still detected as a new mount target.
    return `${String(info.dev)}:${String(info.ino)}:${String(info.ctimeMs)}`
  } catch {
    return undefined
  }
}

/** Credential proxy modes share the same sidecar, capability and UDS plumbing. */
export function isCredentialProxyMode(mode: string): boolean {
  return mode === 'model-proxy' || mode === 'egress-proxy'
}

export function modelProxyTokenPath(root: string): string {
  return join(root, 'model-proxy', 'token')
}

export function modelProxyRoutesPath(root: string): string {
  return join(root, 'model-proxy', 'routes.json')
}

export interface ResolvedSandboxModelProxyRoute {
  readonly id: string
  readonly provider: string
  readonly credentialId: string
  readonly upstreamBaseUrl: string
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  readonly authMode?: ModelProxyAuthMode
  readonly allowedPathPrefixes?: readonly string[]
  readonly allowedModels?: readonly string[]
  readonly models?: readonly {
    readonly id: string
    readonly name?: string
    readonly efforts?: readonly string[]
  }[]
  readonly upstreamHeaders?: Readonly<Record<string, string>>
  readonly ttlMs?: number
  readonly maxRequests?: number
  readonly maxRequestBytes?: number
  readonly maxTotalTokens?: number
  readonly maxEstimatedCostUsd?: number
}

const UNLIMITED_QUOTA_KEYS = ['maxRequests', 'maxTotalTokens', 'maxEstimatedCostUsd'] as const

/**
 * `0`/`null` mean unlimited for model-proxy quota fields. Normalize them out
 * of persisted specs so a cleared old capability cannot keep enforcing a
 * stale 1000-request limit after rebind/recreate.
 */
function normalizeQuotaFields<T extends object>(value: T): T {
  const copy = { ...(value as Record<string, unknown>) }
  for (const key of UNLIMITED_QUOTA_KEYS) {
    if (copy[key] === undefined || copy[key] === null || copy[key] === 0) delete copy[key]
  }
  return copy as T
}

export function normalizeModelProxySpec(spec: SandboxModelProxySpec): SandboxModelProxySpec {
  const normalized = normalizeQuotaFields(spec)
  if (spec.routes === undefined) return normalized
  return {
    ...normalized,
    routes: spec.routes.map(route => normalizeQuotaFields(route)),
  }
}

export function modelProxyRoutesOf(spec: SandboxSpec['modelProxy']): readonly ResolvedSandboxModelProxyRoute[] {
  if (spec === undefined) return []
  const routes = spec.routes === undefined || spec.routes.length === 0
    ? [{
        id: 'default',
        provider: spec.provider,
        credentialId: spec.credentialId,
        upstreamBaseUrl: spec.upstreamBaseUrl,
        ...(spec.apiProtocols === undefined ? {} : { apiProtocols: spec.apiProtocols }),
        ...(spec.authMode === undefined ? {} : { authMode: spec.authMode }),
        ...(spec.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: spec.allowedPathPrefixes }),
        ...(spec.allowedModels === undefined ? {} : { allowedModels: spec.allowedModels }),
        ...(spec.upstreamHeaders === undefined ? {} : { upstreamHeaders: spec.upstreamHeaders }),
        ...(spec.ttlMs === undefined ? {} : { ttlMs: spec.ttlMs }),
        ...(spec.maxRequests === undefined ? {} : { maxRequests: spec.maxRequests }),
        ...(spec.maxRequestBytes === undefined ? {} : { maxRequestBytes: spec.maxRequestBytes }),
        ...(spec.maxTotalTokens === undefined ? {} : { maxTotalTokens: spec.maxTotalTokens }),
        ...(spec.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: spec.maxEstimatedCostUsd }),
      } satisfies SandboxModelProxyRouteSpec]
    : spec.routes
  return routes.map(route => ({
    id: route.id,
    provider: route.provider,
    credentialId: route.credentialId,
    upstreamBaseUrl: route.upstreamBaseUrl,
    ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
    ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
    ...(route.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: route.allowedPathPrefixes }),
    ...(route.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
    ...(route.models === undefined ? {} : { models: route.models }),
    ...(route.upstreamHeaders === undefined ? {} : { upstreamHeaders: route.upstreamHeaders }),
    ...(route.ttlMs === undefined ? {} : { ttlMs: route.ttlMs }),
    ...(route.maxRequests === undefined ? {} : { maxRequests: route.maxRequests }),
    ...(route.maxRequestBytes === undefined ? {} : { maxRequestBytes: route.maxRequestBytes }),
    ...(route.maxTotalTokens === undefined ? {} : { maxTotalTokens: route.maxTotalTokens }),
    ...(route.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: route.maxEstimatedCostUsd }),
  }))
}

export function modelProxyRouteEndpoint(sandboxName: string, routeId: string, port = 8080, upstreamBaseUrl?: string): string {
  return `http://${modelProxyContainerName(sandboxName)}:${String(port)}/__she/routes/${routeId}${modelProxyAgentPath(upstreamBaseUrl)}`
}

export async function writeModelProxyRoutes(root: string, routes: readonly { readonly id: string; readonly token: string }[]): Promise<void> {
  const path = modelProxyRoutesPath(root)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${String(process.pid)}.${Date.now()}.tmp`
  await writeFile(temporary, `${JSON.stringify({ schema: 1, routes: Object.fromEntries(routes.map(route => [route.id, route.token])) }, null, 2)}\n`, { mode: 0o600 })
  await chmod(temporary, 0o600)
  await rename(temporary, path)
  await chmod(path, 0o600)
}

/**
 * Linux `sockaddr_un.sun_path` is 108 bytes including the trailing NUL. macOS
 * is stricter, so keep a small safety margin for cross-platform use.
 */
export const UNIX_SOCKET_PATH_MAX_BYTES = 100

export function isUnixSocketPathWithinLimit(path: string): boolean {
  return Buffer.byteLength(path, 'utf8') <= UNIX_SOCKET_PATH_MAX_BYTES
}

/**
 * Host Unix socket created by the sidecar to forward the agent HTTP API.
 *
 * The preferred path keeps runtime state next to the sandbox. When a long
 * `SHE_HOME`/dataRoot would exceed the platform `sun_path` limit, use a
 * deterministic short path keyed by the sandbox root. The sidecar mounts only
 * the parent directory, so the control-plane and sidecar still agree on the
 * same socket while the path remains stable across broker restarts.
 */
export function modelProxyAgentSocketPath(root: string, shortRoot?: string): string {
  const preferred = join(root, 'agent-runtime', 'agent.sock')
  if (isUnixSocketPathWithinLimit(preferred)) return preferred
  const base = shortRoot?.trim() || join(homedir(), '.she-runtime', 'agent-sockets')
  if (!isAbsolute(base)) throw new BrokerError('invalid_request', 'agent socket root must be an absolute path')
  const key = createHash('sha256').update(root).digest('hex').slice(0, 20)
  // The sidecar always binds `/run/she-agent/agent.sock`; mounting a unique
  // host directory keeps the basename identical while avoiding collisions.
  const fallback = join(base, key, 'agent.sock')
  if (!isUnixSocketPathWithinLimit(fallback)) {
    throw new BrokerError(
      'invalid_request',
      `Unix socket path is too long even after fallback (${String(Buffer.byteLength(fallback, 'utf8'))} > ${String(UNIX_SOCKET_PATH_MAX_BYTES)} bytes); `
      + 'set SHE_AGENT_SOCKET_DIR to a short writable directory',
    )
  }
  return fallback
}

export async function removeModelProxyAgentSocket(root: string, shortRoot?: string): Promise<void> {
  try {
    const path = modelProxyAgentSocketPath(root, shortRoot)
    await rm(path, { force: true })
    await rmdir(dirname(path)).catch(() => undefined)
  } catch (error) {
    if (error instanceof BrokerError) return
    throw error
  }
}

export function modelProxyAgentPath(upstreamBaseUrl: string | undefined): string {
  if (upstreamBaseUrl === undefined) return '/v1'
  try {
    const pathname = new URL(upstreamBaseUrl).pathname.replace(/\/+$/, '')
    return pathname === '' || pathname === '/' ? '/v1' : pathname
  } catch {
    return '/v1'
  }
}

export function modelProxyEndpoint(sandboxName: string, port = 8080, upstreamBaseUrl?: string): string {
  return `http://${modelProxyContainerName(sandboxName)}:${String(port)}${modelProxyAgentPath(upstreamBaseUrl)}`
}

/** Validate and normalize route model metadata shared by specs and assignments. */
export function normalizeModelProxyRouteModels(
  value: unknown,
  label = 'modelProxy.models',
): readonly SandboxModelProxyRouteModelSpec[] | null | undefined {
  if (value === undefined || value === null) return value
  if (!Array.isArray(value)) throw new BrokerError('invalid_request', `${label} must be an array`)
  if (value.length > 500) throw new BrokerError('invalid_request', `${label} has too many entries`)
  const seen = new Set<string>()
  return value.map((raw, index) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new BrokerError('invalid_request', `${label}[${String(index)}] must be an object`)
    }
    const item = raw as Record<string, unknown>
    if (typeof item.id !== 'string' || item.id.trim() === '' || item.id.length > 200 || /[\u0000-\u001f]/.test(item.id)) {
      throw new BrokerError('invalid_request', `${label}[${String(index)}].id is invalid`)
    }
    const id = item.id.trim()
    if (seen.has(id)) throw new BrokerError('invalid_request', `${label} contains duplicate model id: ${id}`)
    seen.add(id)
    if (item.name !== undefined
      && (typeof item.name !== 'string' || item.name.length > 300 || /[\u0000-\u001f]/.test(item.name))) {
      throw new BrokerError('invalid_request', `${label}[${String(index)}].name is invalid`)
    }
    let efforts: readonly string[] | undefined
    if (item.efforts !== undefined) {
      if (!Array.isArray(item.efforts) || item.efforts.length > 32) {
        throw new BrokerError('invalid_request', `${label}[${String(index)}].efforts is invalid`)
      }
      const normalized = item.efforts.map(effort => {
        if (typeof effort !== 'string' || effort.trim() === '' || effort.length > 100 || /[\u0000-\u001f]/.test(effort)) {
          throw new BrokerError('invalid_request', `${label}[${String(index)}].efforts is invalid`)
        }
        return effort.trim()
      })
      if (normalized.length > 0) efforts = [...new Set(normalized)]
    }
    return {
      id,
      ...(item.name === undefined ? {} : { name: item.name as string }),
      ...(efforts === undefined ? {} : { efforts }),
    }
  })
}

function assertUpstreamHeaders(
  headers: Readonly<Record<string, string>> | undefined,
  label: string,
): void {
  if (headers !== undefined) {
    const entries = Object.entries(headers)
    if (entries.length === 0 || entries.length > 16) {
      throw new BrokerError('invalid_request', `${label}.upstreamHeaders must contain 1-16 headers`)
    }
    for (const [name, value] of entries) {
      if (!/^[!#$%&'*+.^_`|~0-9a-z-]{1,128}$/i.test(name.trim())) {
        throw new BrokerError('invalid_request', `${label}.upstreamHeaders has an invalid name: ${name}`)
      }
      const normalized = name.trim().toLowerCase()
      if (['authorization', 'host', 'content-length', 'transfer-encoding', 'connection', 'cookie', 'set-cookie', 'te', 'trailer', 'upgrade'].includes(normalized)
        || normalized.startsWith('proxy-')) {
        throw new BrokerError('invalid_request', `${label}.upstreamHeaders must not override ${normalized}`)
      }
      if (typeof value !== 'string' || value.length === 0 || value.length > 1_024 || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new BrokerError('invalid_request', `${label}.upstreamHeaders value is invalid: ${name}`)
      }
    }
  }
}

function assertModelProxyRouteMetadata(
  apiProtocols: readonly ModelProxyApiProtocol[] | undefined,
  authMode: ModelProxyAuthMode | undefined,
  label: string,
): void {
  if (apiProtocols !== undefined) {
    if (!Array.isArray(apiProtocols) || apiProtocols.length === 0 || apiProtocols.length > MODEL_PROXY_API_PROTOCOLS.length) {
      throw new BrokerError('invalid_request', `${label}.apiProtocols must contain 1-${String(MODEL_PROXY_API_PROTOCOLS.length)} entries`)
    }
    const seen = new Set<string>()
    for (const protocol of apiProtocols) {
      if (typeof protocol !== 'string' || !(MODEL_PROXY_API_PROTOCOLS as readonly string[]).includes(protocol)) {
        throw new BrokerError('invalid_request', `${label}.apiProtocols contains an unknown protocol: ${String(protocol)}`)
      }
      if (seen.has(protocol)) throw new BrokerError('invalid_request', `${label}.apiProtocols contains a duplicate protocol: ${protocol}`)
      seen.add(protocol)
    }
  }
  if (authMode !== undefined && (typeof authMode !== 'string' || !(MODEL_PROXY_AUTH_MODES as readonly string[]).includes(authMode))) {
    throw new BrokerError('invalid_request', `${label}.authMode must be one of: ${MODEL_PROXY_AUTH_MODES.join(', ')}`)
  }
}

export function assertModelProxySpec(spec: SandboxSpec): void {
  const modelProxy = spec.modelProxy
  if (modelProxy === undefined) return
  if (modelProxy.routes !== undefined) {
    if (modelProxy.routes.length === 0 || modelProxy.routes.length > 16) {
      throw new BrokerError('invalid_request', 'modelProxy.routes must contain 1-16 entries')
    }
    const routeIds = new Set<string>()
    const credentialIds = new Set<string>()
    for (const [index, route] of modelProxy.routes.entries()) {
      const label = `modelProxy.routes[${String(index)}]`
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(route.id)) throw new BrokerError('invalid_request', `${label}.id is invalid`)
      if (routeIds.has(route.id)) throw new BrokerError('invalid_request', `duplicate modelProxy route id: ${route.id}`)
      routeIds.add(route.id)
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(route.provider.trim())) throw new BrokerError('invalid_request', `${label}.provider has invalid characters`)
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(route.credentialId.trim())) throw new BrokerError('invalid_request', `${label}.credentialId has invalid characters`)
      if (credentialIds.has(route.credentialId)) throw new BrokerError('invalid_request', `duplicate modelProxy credential route: ${route.credentialId}`)
      credentialIds.add(route.credentialId)
      let upstream: URL
      try { upstream = new URL(route.upstreamBaseUrl) } catch { throw new BrokerError('invalid_request', `${label}.upstreamBaseUrl must be an absolute URL`) }
      if (upstream.protocol !== 'https:' && upstream.protocol !== 'http:') throw new BrokerError('invalid_request', `${label}.upstreamBaseUrl must be http(s)`)
      if (upstream.username !== '' || upstream.password !== '') throw new BrokerError('invalid_request', `${label}.upstreamBaseUrl must not contain userinfo`)
      if (upstream.search !== '' || upstream.hash !== '') throw new BrokerError('invalid_request', `${label}.upstreamBaseUrl must not contain query or fragment`)
      assertModelProxyRouteMetadata(route.apiProtocols, route.authMode, label)
      assertUpstreamHeaders(route.upstreamHeaders, label)
      normalizeModelProxyRouteModels(route.models, `${label}.models`)
      if (route.allowedModels !== undefined && route.allowedModels.length === 0) throw new BrokerError('invalid_request', `${label}.allowedModels must not be empty when provided`)
    }
    if (modelProxy.defaultRouteId !== undefined && !routeIds.has(modelProxy.defaultRouteId)) {
      throw new BrokerError('invalid_request', `modelProxy.defaultRouteId is not one of the configured routes: ${modelProxy.defaultRouteId}`)
    }
  }
  if (modelProxy.defaultModelId !== undefined) {
    if (typeof modelProxy.defaultModelId !== 'string'
      || modelProxy.defaultModelId.trim() === ''
      || modelProxy.defaultModelId.length > 200
      || /[\u0000-\u001f]/.test(modelProxy.defaultModelId)) {
      throw new BrokerError('invalid_request', 'modelProxy.defaultModelId is invalid')
    }
    const selectedRoute = modelProxy.routes === undefined
      ? undefined
      : modelProxy.routes.find(route => route.id === (modelProxy.defaultRouteId ?? modelProxy.routes![0]!.id))
    const selectedModels = selectedRoute?.allowedModels ?? (modelProxy.routes === undefined ? modelProxy.allowedModels : undefined)
    if (selectedModels !== undefined && selectedModels.length > 0 && !selectedModels.includes(modelProxy.defaultModelId)) {
      throw new BrokerError(
        'invalid_request',
        `modelProxy.defaultModelId is not allowed by the selected route: ${modelProxy.defaultModelId}`,
      )
    }
  }
  if (!isCredentialProxyMode(spec.networkMode)) {
    throw new BrokerError('invalid_request', 'modelProxy provisioning requires networkMode=model-proxy or egress-proxy')
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(modelProxy.provider.trim())) {
    throw new BrokerError('invalid_request', 'modelProxy.provider has invalid characters')
  }
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(modelProxy.credentialId.trim())) {
    throw new BrokerError('invalid_request', 'modelProxy.credentialId has invalid characters')
  }
  let upstream: URL
  try {
    upstream = new URL(modelProxy.upstreamBaseUrl)
  } catch {
    throw new BrokerError('invalid_request', 'modelProxy.upstreamBaseUrl must be an absolute URL')
  }
  if (upstream.protocol !== 'https:' && upstream.protocol !== 'http:') {
    throw new BrokerError('invalid_request', 'modelProxy.upstreamBaseUrl must be http(s)')
  }
  if (upstream.username !== '' || upstream.password !== '') {
    throw new BrokerError('invalid_request', 'modelProxy.upstreamBaseUrl must not contain userinfo')
  }
  if (upstream.search !== '' || upstream.hash !== '') {
    throw new BrokerError('invalid_request', 'modelProxy.upstreamBaseUrl must not contain query or fragment')
  }
  if (upstream.toString().length > 2_048) throw new BrokerError('invalid_request', 'modelProxy.upstreamBaseUrl is too long')
  if (modelProxy.allowedPathPrefixes !== undefined) {
    if (!Array.isArray(modelProxy.allowedPathPrefixes) || modelProxy.allowedPathPrefixes.length === 0 || modelProxy.allowedPathPrefixes.length > 32) {
      throw new BrokerError('invalid_request', 'modelProxy.allowedPathPrefixes must contain 1-32 entries')
    }
    for (const prefix of modelProxy.allowedPathPrefixes) {
      if (typeof prefix !== 'string' || !prefix.startsWith('/') || prefix.startsWith('//') || prefix.length > 500 || /[?#\u0000-\u001f]/.test(prefix)) {
        throw new BrokerError('invalid_request', 'modelProxy.allowedPathPrefixes entries are invalid')
      }
    }
  }
  if (modelProxy.allowedModels !== undefined && modelProxy.allowedModels.length === 0) {
    throw new BrokerError('invalid_request', 'modelProxy.allowedModels must not be empty when provided')
  }
  if (modelProxy.maxTotalTokens !== undefined
    && (!Number.isSafeInteger(modelProxy.maxTotalTokens) || modelProxy.maxTotalTokens < 1 || modelProxy.maxTotalTokens > 1_000_000_000)) {
    throw new BrokerError('invalid_request', 'modelProxy.maxTotalTokens must be a positive integer')
  }
  if (modelProxy.maxEstimatedCostUsd !== undefined
    && (typeof modelProxy.maxEstimatedCostUsd !== 'number' || !Number.isFinite(modelProxy.maxEstimatedCostUsd) || modelProxy.maxEstimatedCostUsd <= 0 || modelProxy.maxEstimatedCostUsd > 1_000_000)) {
    throw new BrokerError('invalid_request', 'modelProxy.maxEstimatedCostUsd must be a positive number no greater than 1000000')
  }
  for (const model of modelProxy.allowedModels ?? []) {
    if (model.trim() === '' || model.length > 200 || /[\u0000-\u001f]/.test(model)) {
      throw new BrokerError('invalid_request', 'modelProxy.allowedModels entries are invalid')
    }
  }
  assertModelProxyRouteMetadata(modelProxy.apiProtocols, modelProxy.authMode, 'modelProxy')
  assertUpstreamHeaders(modelProxy.upstreamHeaders, 'modelProxy')
  assertAgentModelProxyProtocolCompatibility(
    spec.agentRuntime?.kind ?? spec.agentId,
    modelProxyRoutesOf(modelProxy).map(route => ({
      id: route.id,
      ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
    })),
  )
}

export async function assertModelProxySocket(path: string): Promise<void> {
  if (!isAbsolute(path)) throw new BrokerError('invalid_request', 'model proxy socket path must be absolute')
  let info
  try {
    info = await lstat(path)
  } catch {
    throw new BrokerError('unavailable', `model proxy socket is not available: ${path}`)
  }
  if (info.isSymbolicLink() || !info.isSocket()) {
    throw new BrokerError('forbidden', `model proxy socket must be a Unix domain socket, not a symlink: ${path}`)
  }
}

export interface ModelProxyBinding {
  readonly endpoint: string
  readonly provider?: string
  readonly credentialId?: string
  readonly capabilityId?: string
  readonly allowedModels?: readonly string[]
  readonly routes?: readonly {
    readonly id: string
    readonly provider: string
    readonly credentialId: string
    readonly endpoint: string
    readonly allowedModels?: readonly string[]
    readonly apiProtocols?: readonly ModelProxyApiProtocol[]
    readonly authMode?: ModelProxyAuthMode
    readonly capabilityId?: string
  }[]
}

export function modelProxyEnvironment(input: ModelProxyBinding): Readonly<Record<string, string>> {
  // These are non-secret placeholders. The sidecar replaces the Authorization
  // header with the opaque capability token; neither the provider key nor the
  // capability token is ever present in the sandbox environment.
  return {
    SHE_MODEL_PROXY_BASE_URL: input.endpoint,
    SHE_MODEL_PROXY_API_KEY: 'she-sidecar-managed',
    OPENAI_BASE_URL: input.endpoint,
    OPENAI_API_KEY: 'she-sidecar-managed',
    DEEPSEEK_BASE_URL: input.endpoint,
    DEEPSEEK_API_KEY: 'she-sidecar-managed',
    ...(input.provider === undefined ? {} : { SHE_MODEL_PROXY_PROVIDER: input.provider }),
    ...(input.credentialId === undefined ? {} : { SHE_MODEL_PROXY_CREDENTIAL_ID: input.credentialId }),
  }
}

export async function writeModelProxyBinding(homeRoot: string, input: ModelProxyBinding): Promise<void> {
  const directory = join(homeRoot, '.config', 'she')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await writeFile(join(directory, 'model-proxy.json'), `${JSON.stringify({
    schema: 1,
    endpoint: input.endpoint,
    apiKey: 'she-sidecar-managed',
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    ...(input.credentialId === undefined ? {} : { credentialId: input.credentialId }),
    ...(input.capabilityId === undefined ? {} : { capabilityId: input.capabilityId }),
    ...(input.allowedModels === undefined ? {} : { allowedModels: input.allowedModels }),
    ...(input.routes === undefined ? {} : { routes: input.routes }),
  }, null, 2)}\n`, { mode: 0o600 })
}

export async function writeModelProxyToken(root: string, token: string): Promise<void> {
  const path = modelProxyTokenPath(root)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${String(process.pid)}.${Date.now()}.tmp`
  try {
    await writeFile(temporary, `${token}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
    await chmod(path, 0o600)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

export async function removeModelProxyToken(root: string): Promise<void> {
  await rm(dirname(modelProxyTokenPath(root)), { recursive: true, force: true })
}

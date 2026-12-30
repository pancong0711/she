/** Host-side model credential proxy. Sandboxes receive opaque capabilities, never provider keys. */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { lookup } from 'node:dns/promises'
import { isIP, type LookupFunction } from 'node:net'
import { dirname } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { FileCredentialStore } from '@she/credential-store'
import {
  MODEL_PROXY_API_PROTOCOLS,
  MODEL_PROXY_AUTH_MODES,
  type ModelProxyApiProtocol,
  type ModelProxyAuthMode,
} from '@she/protocol'
import { normalizeOpenAiChatRequestBody } from './openai-chat-normalizer.js'
import { modelProxyClientProtocolForPath, selectModelProxyProtocolAdapter } from './protocols/registry.js'

export { MODEL_PROXY_API_PROTOCOLS, MODEL_PROXY_AUTH_MODES }
export type { ModelProxyApiProtocol, ModelProxyAuthMode }
export { normalizeOpenAiChatRequestBody } from './openai-chat-normalizer.js'

export interface ModelProxyCapabilityInput {
  readonly sandboxName: string
  readonly provider: string
  readonly credentialId: string
  /** Fixed upstream origin/base, for example `https://api.openai.com`. */
  readonly upstreamBaseUrl: string
  readonly ttlMs?: number
  /** Defaults to `/v1/`; callers cannot choose an arbitrary upstream host. */
  readonly allowedPathPrefixes?: readonly string[]
  /** Optional model allowlist. If set, request JSON `model` must match. */
  readonly allowedModels?: readonly string[]
  /** Optional upstream API protocols; omitted for legacy OpenAI-compatible routes. */
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  /** Optional host credential header mode; defaults to bearer. */
  readonly authMode?: ModelProxyAuthMode
  /** Non-secret headers injected into upstream provider requests. */
  readonly upstreamHeaders?: Readonly<Record<string, string>>
  /** Optional lifetime request quota. Enforced before the upstream call. */
  readonly maxRequests?: number
  /** Optional per-request body limit. The proxy's global body limit always applies as well. */
  readonly maxRequestBytes?: number
  /** Optional lifetime token budget. Usage is recovered from provider JSON/SSE responses. */
  readonly maxTotalTokens?: number
  /** Optional soft estimated-cost budget in USD, priced via the configured price table. */
  readonly maxEstimatedCostUsd?: number
}

export interface ModelProxyCapability {
  readonly id: string
  readonly sandboxName: string
  readonly provider: string
  readonly credentialId: string
  readonly upstreamBaseUrl: string
  readonly allowedPathPrefixes: readonly string[]
  readonly allowedModels?: readonly string[]
  /** API protocols this route is known to speak; omitted for legacy routes. */
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  /** Host credential header mode; omitted means bearer. */
  readonly authMode?: ModelProxyAuthMode
  /** Non-secret headers injects into upstream provider requests. */
  readonly upstreamHeaders?: Readonly<Record<string, string>>
  readonly maxRequests?: number
  readonly maxRequestBytes?: number
  readonly maxTotalTokens?: number
  readonly maxEstimatedCostUsd?: number
  readonly createdAt: number
  readonly expiresAt: number
}

export interface ModelProxyTokenUsage {
  readonly promptTokens: number
  readonly completionTokens: number
  readonly totalTokens: number
}

/** Capability metadata plus non-secret usage counters for admin/PWA views. */
export interface ModelProxyCapabilityStatus extends ModelProxyCapability {
  readonly requestCount: number
  readonly lastUsedAt?: number
  readonly promptTokens: number
  readonly completionTokens: number
  readonly totalTokens: number
  readonly lastUsageAt?: number
  readonly estimatedCostUsd: number
  readonly lastCostUsd?: number
}

export interface ModelProxyPrice {
  readonly inputUsdPerMillionTokens: number
  readonly outputUsdPerMillionTokens: number
}

interface ModelProxyPriceEntry extends ModelProxyPrice {
  readonly provider: string
  readonly model: string
}

/** Immutable model price table used for estimated-cost accounting and soft budgets. */
export class ModelProxyPriceTable {
  private readonly prices: ReadonlyMap<string, ModelProxyPrice>

  private constructor(entries: readonly ModelProxyPriceEntry[]) {
    const prices = new Map<string, ModelProxyPrice>()
    for (const entry of entries) {
      const key = `${entry.provider.toLowerCase()}\u0000${entry.model.toLowerCase()}`
      if (prices.has(key)) throw new Error(`duplicate model price: ${entry.provider}/${entry.model}`)
      prices.set(key, {
        inputUsdPerMillionTokens: entry.inputUsdPerMillionTokens,
        outputUsdPerMillionTokens: entry.outputUsdPerMillionTokens,
      })
    }
    this.prices = prices
  }

  static fromJson(value: unknown): ModelProxyPriceTable {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error('model price table must be a JSON object')
    }
    const input = value as { readonly schema?: unknown; readonly prices?: unknown }
    if (input.schema !== 1 || !Array.isArray(input.prices)) {
      throw new Error('model price table must use schema 1 and contain a prices array')
    }
    const entries: ModelProxyPriceEntry[] = []
    for (const raw of input.prices) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('invalid model price entry')
      const entry = raw as Record<string, unknown>
      const provider = typeof entry.provider === 'string' ? entry.provider.trim() : '*'
      const model = typeof entry.model === 'string' ? entry.model.trim() : ''
      if (provider === '' || !/^[A-Za-z0-9*][A-Za-z0-9._*-]{0,127}$/.test(provider)) throw new Error('model price provider is invalid')
      if (model === '' || model.length > 200 || /[\u0000-\u001f]/.test(model)) throw new Error('model price model is invalid')
      const inputUsdPerMillionTokens = entry.inputUsdPerMillionTokens
      const outputUsdPerMillionTokens = entry.outputUsdPerMillionTokens
      for (const [field, price] of [['inputUsdPerMillionTokens', inputUsdPerMillionTokens], ['outputUsdPerMillionTokens', outputUsdPerMillionTokens]] as const) {
        if (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > 10_000) {
          throw new Error(`model price ${field} must be a finite non-negative number`)
        }
      }
      entries.push({
        provider,
        model,
        inputUsdPerMillionTokens: inputUsdPerMillionTokens as number,
        outputUsdPerMillionTokens: outputUsdPerMillionTokens as number,
      })
    }
    return new ModelProxyPriceTable(entries)
  }

  get size(): number {
    return this.prices.size
  }

  resolve(provider: string, model: string | undefined): ModelProxyPrice | undefined {
    const normalizedProvider = provider.trim().toLowerCase()
    const normalizedModel = model?.trim().toLowerCase() ?? ''
    if (normalizedProvider === '' || normalizedModel === '') return undefined
    return this.prices.get(`${normalizedProvider}\u0000${normalizedModel}`)
      ?? this.prices.get(`${normalizedProvider}\u0000*`)
      ?? this.prices.get(`*\u0000${normalizedModel}`)
      ?? this.prices.get('*\u0000*')
  }

  estimate(provider: string, model: string | undefined, usage: ModelProxyTokenUsage): number | undefined {
    const price = this.resolve(provider, model)
    if (price === undefined) return undefined
    const promptTokens = Number.isSafeInteger(usage.promptTokens) && usage.promptTokens > 0 ? usage.promptTokens : 0
    const completionTokens = Number.isSafeInteger(usage.completionTokens) && usage.completionTokens > 0 ? usage.completionTokens : 0
    return roundUsd(
      (promptTokens / 1_000_000) * price.inputUsdPerMillionTokens
      + (completionTokens / 1_000_000) * price.outputUsdPerMillionTokens,
    )
  }
}

function roundUsd(value: number): number {
  return Math.round(value * 100_000_000) / 100_000_000
}

export interface IssuedModelProxyCapability {
  readonly token: string
  readonly capability: ModelProxyCapabilityStatus
}

export interface ModelProxyAuditEvent {
  readonly at: number
  readonly capabilityId: string
  readonly sandboxName: string
  readonly provider: string
  readonly credentialId: string
  readonly method: string
  readonly path: string
  readonly upstreamHost: string
  readonly status: number
  readonly requestCount: number
  readonly maxRequests?: number
  readonly requestBytes?: number
  readonly model?: string
  readonly durationMs?: number
  readonly usage?: ModelProxyTokenUsage
}

export type ModelProxyCapabilityErrorCode = 'not_found' | 'expired' | 'quota_exceeded'

export class ModelProxyCapabilityError extends Error {
  constructor(readonly code: ModelProxyCapabilityErrorCode, message: string) {
    super(message)
    this.name = 'ModelProxyCapabilityError'
  }
}

interface CapabilityRecord {
  readonly tokenHash: string
  readonly capability: ModelProxyCapability
  readonly requestCount: number
  readonly lastUsedAt?: number
  readonly promptTokens: number
  readonly completionTokens: number
  readonly totalTokens: number
  readonly lastUsageAt?: number
  readonly estimatedCostUsd: number
  readonly lastCostUsd?: number
}

interface ModelProxyCapabilitySnapshot {
  readonly schema: 1
  readonly savedAt: number
  readonly records: readonly CapabilityRecord[]
}

export interface ModelProxyUpstreamPolicy {
  /**
   * Allow loopback/private/link-local upstream targets. Defaults to true for
   * embedded/test servers; production control-plane sets false.
   */
  readonly allowPrivateHosts?: boolean
  /** Optional exact host allowlist (entries may start with `*.`). */
  readonly allowedHosts?: readonly string[]
}

export interface ModelProxyCapabilityManagerOptions {
  readonly now?: () => number
  /** Optional 0600 JSON file. Only SHA-256 token hashes are persisted. */
  readonly filePath?: string
  /** Optional price table used for estimated-cost accounting and budgets. */
  readonly priceTable?: ModelProxyPriceTable
  /** SSRF policy applied when issuing or rebinding capabilities. */
  readonly upstreamPolicy?: ModelProxyUpstreamPolicy
  /** Delay usage-counter persistence to avoid a synchronous file write per request. */
  readonly usagePersistDelayMs?: number
}

/**
 * Interactive sandboxes commonly stay alive for days. A one-hour capability
 * TTL caused normal Chat sessions to fail with "invalid or expired proxy
 * capability"; the default is therefore 30 days. Callers can still request a
 * shorter explicit TTL for narrow or temporary grants.
 */
export const DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS = 30 * 24 * 60 * 60_000
// A rotated capability must remain at least as long-lived as its original grant.
const MIN_MODEL_PROXY_CAPABILITY_TTL_MS = 1_000

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

function assertBoundedIdentifier(value: string, field: string, max = 128): void {
  if (value.length > max) throw new Error(`${field} must not exceed ${String(max)} characters`)
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    throw new Error(`${field} must contain only letters, digits, dot, underscore or dash`)
  }
}

function assertPositiveInteger(value: number | undefined, field: string, min: number, max: number): void {
  if (value === undefined) return
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${field} must be an integer between ${String(min)} and ${String(max)}`)
  }
}

function assertPositiveCost(value: number | undefined, field: string): void {
  if (value === undefined) return
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1_000_000) {
    throw new Error(`${field} must be a positive number no greater than 1000000`)
  }
}

/**
 * Normalize quota inputs: undefined/null/0 all mean "unlimited" and are
 * omitted from persisted capabilities. Explicit positive values are validated.
 */
function optionalQuotaInteger(
  value: number | null | undefined,
  field: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined || value === null || value === 0) return undefined
  assertPositiveInteger(value, field, min, max)
  return value
}

function optionalQuotaCost(value: number | null | undefined, field: string): number | undefined {
  if (value === undefined || value === null || value === 0) return undefined
  assertPositiveCost(value, field)
  return value
}

const BLOCKED_UPSTREAM_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata',
  '0.0.0.0',
  '::',
])

function stripIpv6Brackets(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '')
}

/** Expand a canonical IPv6 literal into eight hextets, including IPv4-mapped forms. */
function parseIpv6Hextets(hostname: string): number[] | undefined {
  let text = stripIpv6Brackets(hostname)
  const zoneIndex = text.indexOf('%')
  if (zoneIndex >= 0) text = text.slice(0, zoneIndex)
  if (!text.includes(':')) return undefined
  const embeddedV4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text)
  if (embeddedV4 !== null) {
    const v4 = embeddedV4[1]!
    if (isIP(v4) !== 4) return undefined
    const octets = v4.split('.').map(Number)
    text = `${text.slice(0, -v4.length)}${((octets[0]! << 8) | octets[1]!).toString(16)}:${((octets[2]! << 8) | octets[3]!).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return undefined
  const parseSide = (side: string): number[] | undefined => {
    if (side === '') return []
    const parts = side.split(':')
    if (parts.some(part => !/^[0-9a-f]{1,4}$/.test(part))) return undefined
    return parts.map(part => Number.parseInt(part, 16))
  }
  const left = parseSide(halves[0] ?? '')
  const right = parseSide(halves[1] ?? '')
  if (left === undefined || right === undefined) return undefined
  if (halves.length === 1) return left.length === 8 ? left : undefined
  const missing = 8 - left.length - right.length
  if (missing < 1) return undefined
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

function isPrivateIpv4(octets: readonly number[]): boolean {
  if (octets.length !== 4) return true
  const [a, b, c] = octets as [number, number, number, number]
  return a === 10
    || a === 127
    || a === 0
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 192 && b === 0 && c === 0)
    || (a === 192 && b === 0 && c === 2)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113)
    || a >= 224
}

function ipv4FromIpv6(hextets: readonly number[]): readonly [number, number, number, number] | undefined {
  if (hextets.length !== 8) return undefined
  if (!hextets.slice(0, 5).every(value => value === 0)) return undefined
  // ::ffff:0:0/96 (IPv4-mapped) and ::/96 (deprecated IPv4-compatible).
  if (hextets[5] !== 0xffff && hextets[5] !== 0) return undefined
  return [
    (hextets[6]! >> 8) & 0xff,
    hextets[6]! & 0xff,
    (hextets[7]! >> 8) & 0xff,
    hextets[7]! & 0xff,
  ]
}

function isBlockedUpstreamHost(hostname: string): boolean {
  const host = stripIpv6Brackets(hostname)
  if (BLOCKED_UPSTREAM_HOSTS.has(host)) return true
  const hextets = parseIpv6Hextets(host)
  const mapped = hextets === undefined ? undefined : ipv4FromIpv6(hextets)
  if (mapped === undefined) return false
  const dotted = mapped.join('.')
  return dotted === '169.254.169.254' || dotted === '0.0.0.0'
}

function isPrivateUpstreamHost(hostname: string): boolean {
  const host = stripIpv6Brackets(hostname)
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  const family = isIP(host)
  if (family === 4) return isPrivateIpv4(host.split('.').map(Number))
  if (family === 6) {
    if (host === '::1' || host === '::') return true
    const hextets = parseIpv6Hextets(host)
    if (hextets === undefined) return true
    const mapped = ipv4FromIpv6(hextets)
    if (mapped !== undefined) return isPrivateIpv4(mapped)
    const first = hextets[0]!
    if ((first & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true // ff00::/8 multicast
    return false
  }
  return false
}

function validateUpstreamPolicy(upstream: URL, policy: ModelProxyUpstreamPolicy | undefined): void {
  const host = stripIpv6Brackets(upstream.hostname)
  if (isBlockedUpstreamHost(host)) {
    throw new Error(`upstreamBaseUrl host is blocked: ${upstream.hostname}`)
  }
  if (policy?.allowedHosts !== undefined && policy.allowedHosts.length > 0) {
    const allowed = policy.allowedHosts.some(entry => {
      const normalized = stripIpv6Brackets(entry.trim())
      if (normalized === '') return false
      if (normalized.startsWith('*.')) return host.endsWith(normalized.slice(1))
      return host === normalized
    })
    if (!allowed) throw new Error(`upstreamBaseUrl host is not in the allowlist: ${upstream.hostname}`)
  }
  if (policy?.allowPrivateHosts === false && isPrivateUpstreamHost(host)) {
    throw new Error(`upstreamBaseUrl must not target a private or loopback host: ${upstream.hostname}`)
  }
}

function hasUnsafePathEncoding(value: string): boolean {
  return value.includes('\\')
    || /[\u0000-\u001f]/.test(value)
    || /%2e|%2f|%5c/i.test(value)
}

/**
 * Validate an upstream URL including DNS resolution for production callers.
 * The synchronous manager cannot resolve hostnames safely; admin entry points
 * await this helper before issuing or rebinding a capability.
 */
export interface ResolvedModelProxyAddress {
  readonly address: string
  readonly family: number
}

function assertResolvedAddressesAllowed(
  hostname: string,
  addresses: readonly ResolvedModelProxyAddress[],
  policy: ModelProxyUpstreamPolicy | undefined,
): void {
  if (addresses.length === 0) throw new Error(`upstream host resolved to no addresses: ${hostname}`)
  if (policy?.allowPrivateHosts === false && addresses.some(item => isPrivateUpstreamHost(item.address))) {
    throw new Error(`upstreamBaseUrl resolved to a private or loopback address: ${hostname}`)
  }
}

export async function assertModelProxyUpstreamResolvable(
  upstreamBaseUrl: string,
  policy: ModelProxyUpstreamPolicy | undefined,
): Promise<void> {
  let upstream: URL
  try {
    upstream = new URL(upstreamBaseUrl)
  } catch {
    throw new Error('upstreamBaseUrl must be an absolute http(s) URL')
  }
  if (upstream.protocol !== 'https:' && upstream.protocol !== 'http:') throw new Error('upstreamBaseUrl must be http(s)')
  if (upstream.username !== '' || upstream.password !== '') throw new Error('upstreamBaseUrl must not contain userinfo')
  if (upstream.search !== '' || upstream.hash !== '') throw new Error('upstreamBaseUrl must not contain query or fragment')
  validateUpstreamPolicy(upstream, policy)
  if (policy?.allowPrivateHosts !== false) return
  const host = upstream.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (isIP(host) !== 0) return
  const addresses = await lookup(host, { all: true, verbatim: true })
  assertResolvedAddressesAllowed(host, addresses, policy)
}

function defaultPathPrefixForUpstream(upstream: URL): string {
  const pathname = upstream.pathname.replace(/\/+$/, '')
  return pathname === '' || pathname === '/' ? '/v1/' : `${pathname}/`
}

function normalizePathPrefixes(value: readonly string[] | undefined): readonly string[] {
  const prefixes = value ?? ['/v1/']
  if (prefixes.length === 0) throw new Error('allowedPathPrefixes must not be empty')
  return prefixes.map(prefix => {
    if (typeof prefix !== 'string' || !prefix.startsWith('/') || hasUnsafePathEncoding(prefix)) {
      throw new Error('allowedPathPrefixes entries must be safe absolute paths')
    }
    if (prefix.startsWith('//')) throw new Error('allowedPathPrefixes entries must be a single absolute path')
    const parsed = new URL(prefix, 'http://she-proxy.invalid')
    if (parsed.origin !== 'http://she-proxy.invalid' || parsed.pathname !== prefix) {
      throw new Error('allowedPathPrefixes entries must not contain dot segments or query strings')
    }
    return prefix
  })
}

interface SafeProxyPath {
  readonly pathname: string
  readonly pathWithQuery: string
}

/** Canonicalize a proxy request path and reject origin-form or dot-segment escapes. */
function safeProxyPath(raw: string | undefined): SafeProxyPath | undefined {
  if (raw === undefined || !raw.startsWith('/') || hasUnsafePathEncoding(raw)) return undefined
  const parsed = new URL(raw, 'http://she-proxy.invalid')
  if (parsed.origin !== 'http://she-proxy.invalid') return undefined
  if (parsed.hash !== '') return undefined
  return { pathname: parsed.pathname, pathWithQuery: `${parsed.pathname}${parsed.search}` }
}

function isModelDiscoveryPath(pathname: string): boolean {
  return pathname.endsWith('/models')
}

function pathMatchesPrefix(pathname: string, prefix: string): boolean {
  if (pathname === prefix) return true
  const boundary = prefix.endsWith('/') ? prefix : `${prefix}/`
  return pathname.startsWith(boundary)
}

function normalizeModels(value: readonly string[] | undefined): readonly string[] | undefined {
  if (value === undefined) return undefined
  const models = [...new Set(value.map(model => {
    if (typeof model !== 'string' || model.trim() === '') throw new Error('allowedModels entries must be non-empty strings')
    const normalized = model.trim()
    if (normalized.length > 200 || /[\u0000-\u001f]/.test(normalized)) throw new Error('allowedModels entries are invalid')
    return normalized
  }))]
  if (models.length === 0) throw new Error('allowedModels must not be empty')
  return models
}

function normalizeApiProtocols(value: unknown): readonly ModelProxyApiProtocol[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0 || value.length > MODEL_PROXY_API_PROTOCOLS.length) {
    throw new Error(`apiProtocols must contain 1-${String(MODEL_PROXY_API_PROTOCOLS.length)} entries`)
  }
  const protocols: ModelProxyApiProtocol[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !(MODEL_PROXY_API_PROTOCOLS as readonly string[]).includes(item)) {
      throw new Error(`apiProtocols contains an unknown protocol: ${String(item)}`)
    }
    if (protocols.includes(item as ModelProxyApiProtocol)) {
      throw new Error(`apiProtocols contains a duplicate protocol: ${item}`)
    }
    protocols.push(item as ModelProxyApiProtocol)
  }
  return protocols
}

function normalizeAuthMode(value: unknown): ModelProxyAuthMode | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !(MODEL_PROXY_AUTH_MODES as readonly string[]).includes(value)) {
    throw new Error(`authMode must be one of: ${MODEL_PROXY_AUTH_MODES.join(', ')}`)
  }
  return value as ModelProxyAuthMode
}

const FORBIDDEN_UPSTREAM_HEADERS = new Set([
  'authorization', 'host', 'content-length', 'transfer-encoding', 'connection', 'keep-alive',
  'cookie', 'set-cookie', 'te', 'trailer', 'upgrade', 'proxy-authenticate', 'proxy-authorization',
])

function normalizeUpstreamHeaders(value: unknown): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('upstreamHeaders must be an object')
  }
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length === 0) throw new Error('upstreamHeaders must not be empty')
  if (entries.length > 16) throw new Error('upstreamHeaders supports at most 16 headers')
  const headers: Record<string, string> = {}
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim().toLowerCase()
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]{1,128}$/.test(name)) throw new Error(`upstream header name is invalid: ${rawName}`)
    if (FORBIDDEN_UPSTREAM_HEADERS.has(name) || name.startsWith('proxy-')) {
      throw new Error(`upstream header is not allowed: ${name}`)
    }
    if (typeof rawValue !== 'string' || rawValue.length === 0 || rawValue.length > 1_024 || /[\u0000-\u001f\u007f]/.test(rawValue)) {
      throw new Error(`upstream header value is invalid: ${name}`)
    }
    headers[name] = rawValue
  }
  return headers
}

function validateCapability(value: unknown): CapabilityRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('invalid capability record')
  const record = value as Partial<CapabilityRecord>
  const capability = record.capability as Partial<ModelProxyCapability> | undefined
  if (typeof record.tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(record.tokenHash)) throw new Error('invalid capability token hash')
  if (capability === undefined || typeof capability !== 'object') throw new Error('invalid capability metadata')
  if (typeof capability.id !== 'string' || capability.id === '') throw new Error('invalid capability id')
  if (typeof capability.sandboxName !== 'string' || capability.sandboxName === '') throw new Error('invalid capability sandbox')
  if (typeof capability.provider !== 'string' || capability.provider === '') throw new Error('invalid capability provider')
  if (typeof capability.credentialId !== 'string' || capability.credentialId === '') throw new Error('invalid capability credential')
  if (typeof capability.upstreamBaseUrl !== 'string') throw new Error('invalid capability upstream')
  if (!Array.isArray(capability.allowedPathPrefixes)) throw new Error('invalid capability paths')
  if (capability.allowedModels !== undefined && !Array.isArray(capability.allowedModels)) throw new Error('invalid capability models')
  if (typeof capability.createdAt !== 'number' || typeof capability.expiresAt !== 'number') throw new Error('invalid capability timestamps')
  if (typeof record.requestCount !== 'number' || !Number.isSafeInteger(record.requestCount) || record.requestCount < 0) {
    throw new Error('invalid capability request count')
  }
  if (record.lastUsedAt !== undefined && (typeof record.lastUsedAt !== 'number' || !Number.isSafeInteger(record.lastUsedAt))) {
    throw new Error('invalid capability last-used timestamp')
  }
  for (const [field, value] of [
    ['promptTokens', record.promptTokens], ['completionTokens', record.completionTokens],
    ['totalTokens', record.totalTokens],
  ] as const) {
    if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) {
      throw new Error(`invalid capability ${field}`)
    }
  }
  if (record.lastUsageAt !== undefined && (typeof record.lastUsageAt !== 'number' || !Number.isSafeInteger(record.lastUsageAt))) {
    throw new Error('invalid capability last-usage timestamp')
  }
  if (capability.maxEstimatedCostUsd !== undefined
    && (typeof capability.maxEstimatedCostUsd !== 'number' || !Number.isFinite(capability.maxEstimatedCostUsd) || capability.maxEstimatedCostUsd <= 0 || capability.maxEstimatedCostUsd > 1_000_000)) {
    throw new Error('invalid capability max estimated cost')
  }
  if (record.estimatedCostUsd !== undefined && (typeof record.estimatedCostUsd !== 'number' || !Number.isFinite(record.estimatedCostUsd) || record.estimatedCostUsd < 0)) {
    throw new Error('invalid capability estimated cost')
  }
  if (record.lastCostUsd !== undefined && (typeof record.lastCostUsd !== 'number' || !Number.isFinite(record.lastCostUsd) || record.lastCostUsd < 0)) {
    throw new Error('invalid capability last cost')
  }
  const allowedModels = normalizeModels(capability.allowedModels)
  const apiProtocols = normalizeApiProtocols(capability.apiProtocols)
  const authMode = normalizeAuthMode(capability.authMode)
  const upstreamHeaders = normalizeUpstreamHeaders(capability.upstreamHeaders)
  return {
    tokenHash: record.tokenHash,
    capability: {
      ...capability as ModelProxyCapability,
      allowedPathPrefixes: normalizePathPrefixes(capability.allowedPathPrefixes),
      ...(allowedModels === undefined ? {} : { allowedModels }),
      ...(apiProtocols === undefined ? {} : { apiProtocols }),
      ...(authMode === undefined ? {} : { authMode }),
      ...(upstreamHeaders === undefined ? {} : { upstreamHeaders }),
    },
    requestCount: record.requestCount,
    ...(record.lastUsedAt === undefined ? {} : { lastUsedAt: record.lastUsedAt }),
    promptTokens: record.promptTokens ?? 0,
    completionTokens: record.completionTokens ?? 0,
    totalTokens: record.totalTokens ?? 0,
    ...(record.lastUsageAt === undefined ? {} : { lastUsageAt: record.lastUsageAt }),
    estimatedCostUsd: record.estimatedCostUsd ?? 0,
    ...(record.lastCostUsd === undefined ? {} : { lastCostUsd: record.lastCostUsd }),
  }
}

/** Atomic 0600 JSON store for capability metadata and token hashes. Never stores raw tokens. */
export class FileModelProxyCapabilityStore {
  constructor(readonly filePath: string) {}

  load(): readonly CapabilityRecord[] {
    try {
      const info = lstatSync(this.filePath)
      if (info.isSymbolicLink()) throw new Error(`model proxy capability store must not be a symlink: ${this.filePath}`)
      if (!info.isFile()) throw new Error(`model proxy capability store is not a regular file: ${this.filePath}`)
      chmodSync(this.filePath, 0o600)
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<ModelProxyCapabilitySnapshot>
      if (parsed.schema !== 1 || !Array.isArray(parsed.records)) {
        throw new Error(`invalid model proxy capability store: ${this.filePath}`)
      }
      return parsed.records.map(validateCapability)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  save(input: { readonly savedAt: number; readonly records: readonly CapabilityRecord[] }): void {
    const directory = dirname(this.filePath)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    chmodSync(directory, 0o700)
    try {
      if (lstatSync(this.filePath).isSymbolicLink()) {
        throw new Error(`model proxy capability store must not be a symlink: ${this.filePath}`)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const temporary = `${this.filePath}.${String(process.pid)}.${randomUUID()}.tmp`
    const snapshot: ModelProxyCapabilitySnapshot = { schema: 1, savedAt: input.savedAt, records: input.records }
    try {
      writeFileSync(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 })
      renameSync(temporary, this.filePath)
      chmodSync(this.filePath, 0o600)
    } finally {
      try {
        unlinkSync(temporary)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }
}

/** Append-only, metadata-only JSONL audit sink for proxy requests. */
export class JsonlModelProxyAuditLog {
  constructor(readonly filePath: string) {}

  async append(event: ModelProxyAuditEvent): Promise<void> {
    const directory = dirname(this.filePath)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    chmodSync(directory, 0o700)
    try {
      if (lstatSync(this.filePath).isSymbolicLink()) throw new Error(`model proxy audit log must not be a symlink: ${this.filePath}`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    writeFileSync(this.filePath, `${JSON.stringify(event)}\n`, { flag: 'a', mode: 0o600 })
    chmodSync(this.filePath, 0o600)
  }

  exists(): boolean {
    return existsSync(this.filePath)
  }
}

/** Issues, persists, enforces and revokes opaque per-sandbox proxy credentials. */
export class ModelProxyCapabilityManager {
  private readonly now: () => number
  private readonly store: FileModelProxyCapabilityStore | undefined
  private readonly priceTable: ModelProxyPriceTable | undefined
  private readonly upstreamPolicy: ModelProxyUpstreamPolicy | undefined
  private readonly usagePersistDelayMs: number
  private readonly records = new Map<string, CapabilityRecord>()
  private usagePersistTimer: NodeJS.Timeout | undefined
  private usagePersistDirty = false

  constructor(options: ModelProxyCapabilityManagerOptions = {}) {
    this.now = options.now ?? Date.now
    this.store = options.filePath === undefined ? undefined : new FileModelProxyCapabilityStore(options.filePath)
    this.priceTable = options.priceTable
    this.upstreamPolicy = options.upstreamPolicy
    this.usagePersistDelayMs = options.usagePersistDelayMs !== undefined && Number.isFinite(options.usagePersistDelayMs)
      ? Math.max(0, Math.trunc(options.usagePersistDelayMs))
      : 0
    for (const record of this.store?.load() ?? []) this.records.set(record.tokenHash, record)
    this.cleanupExpired()
  }

  issue(input: ModelProxyCapabilityInput): IssuedModelProxyCapability {
    const sandboxName = input.sandboxName.trim()
    if (sandboxName === '') throw new Error('sandboxName must not be empty')
    assertBoundedIdentifier(sandboxName, 'sandboxName')
    const provider = input.provider.trim()
    if (provider === '') throw new Error('provider must not be empty')
    assertBoundedIdentifier(provider, 'provider')
    const credentialId = input.credentialId.trim()
    if (credentialId === '') throw new Error('credentialId must not be empty')
    assertBoundedIdentifier(credentialId, 'credentialId')
    let upstream: URL
    try {
      upstream = new URL(input.upstreamBaseUrl)
    } catch {
      throw new Error('upstreamBaseUrl must be an absolute http(s) URL')
    }
    if (upstream.protocol !== 'https:' && upstream.protocol !== 'http:') throw new Error('upstreamBaseUrl must be http(s)')
    if (upstream.username !== '' || upstream.password !== '') throw new Error('upstreamBaseUrl must not contain userinfo')
    if (upstream.search !== '' || upstream.hash !== '') throw new Error('upstreamBaseUrl must not contain query or fragment')
    if (upstream.toString().length > 2_048) throw new Error('upstreamBaseUrl is too long')
    validateUpstreamPolicy(upstream, this.upstreamPolicy)
    const ttlMs = input.ttlMs ?? DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000) throw new Error('ttlMs must be at least 1000')
    const maxRequests = optionalQuotaInteger(input.maxRequests, 'maxRequests', 1, 1_000_000)
    assertPositiveInteger(input.maxRequestBytes, 'maxRequestBytes', 1_024, 32 * 1024 * 1024)
    const maxTotalTokens = optionalQuotaInteger(input.maxTotalTokens, 'maxTotalTokens', 1, 1_000_000_000)
    const maxEstimatedCostUsd = optionalQuotaCost(input.maxEstimatedCostUsd, 'maxEstimatedCostUsd')
    const allowedModels = normalizeModels(input.allowedModels)
    const apiProtocols = normalizeApiProtocols(input.apiProtocols)
    const authMode = normalizeAuthMode(input.authMode)
    const upstreamHeaders = normalizeUpstreamHeaders(input.upstreamHeaders)
    const token = randomBytes(32).toString('base64url')
    const createdAt = this.now()
    const capability: ModelProxyCapability = {
      id: randomUUID(),
      sandboxName,
      provider,
      credentialId,
      upstreamBaseUrl: upstream.toString().replace(/\/+$/, ''),
      allowedPathPrefixes: normalizePathPrefixes(input.allowedPathPrefixes ?? [defaultPathPrefixForUpstream(upstream)]),
      ...(allowedModels === undefined ? {} : { allowedModels }),
      ...(apiProtocols === undefined ? {} : { apiProtocols }),
      ...(authMode === undefined ? {} : { authMode }),
      ...(upstreamHeaders === undefined ? {} : { upstreamHeaders }),
      ...(maxRequests === undefined ? {} : { maxRequests }),
      ...(input.maxRequestBytes === undefined ? {} : { maxRequestBytes: input.maxRequestBytes }),
      ...(maxTotalTokens === undefined ? {} : { maxTotalTokens }),
      ...(maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd }),
      createdAt,
      expiresAt: createdAt + ttlMs,
    }
    const record: CapabilityRecord = {
      tokenHash: hashToken(token),
      capability,
      requestCount: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
    }
    this.records.set(record.tokenHash, record)
    try {
      this.persist()
    } catch (error) {
      this.records.delete(record.tokenHash)
      throw error
    }
    return { token, capability: statusOf(record) }
  }

  resolve(token: string): ModelProxyCapability | undefined {
    if (token.trim() === '') return undefined
    const record = this.records.get(hashToken(token))
    if (record === undefined) return undefined
    if (record.capability.expiresAt <= this.now()) {
      this.records.delete(record.tokenHash)
      this.persist()
      return undefined
    }
    return record.capability
  }

  /** Reserves one request against a capability quota and records usage. */
  reserve(capabilityId: string): ModelProxyCapabilityStatus {
    const record = this.findRecord(capabilityId)
    if (record === undefined) throw new ModelProxyCapabilityError('not_found', 'model proxy capability not found')
    if (record.capability.expiresAt <= this.now()) {
      this.records.delete(record.tokenHash)
      this.persist()
      throw new ModelProxyCapabilityError('expired', 'model proxy capability has expired')
    }
    if (record.capability.maxRequests !== undefined && record.requestCount >= record.capability.maxRequests) {
      throw new ModelProxyCapabilityError('quota_exceeded', 'model proxy capability request quota exceeded')
    }
    if (record.capability.maxTotalTokens !== undefined && record.totalTokens >= record.capability.maxTotalTokens) {
      throw new ModelProxyCapabilityError('quota_exceeded', 'model proxy capability token budget exceeded')
    }
    if (record.capability.maxEstimatedCostUsd !== undefined && record.estimatedCostUsd >= record.capability.maxEstimatedCostUsd) {
      throw new ModelProxyCapabilityError('quota_exceeded', 'model proxy capability estimated-cost budget exceeded')
    }
    const updated: CapabilityRecord = {
      ...record,
      requestCount: record.requestCount + 1,
      lastUsedAt: this.now(),
    }
    this.records.set(record.tokenHash, updated)
    this.scheduleUsagePersist()
    return statusOf(updated)
  }

  /** Records provider-reported token usage and estimated cost after a response completes. */
  recordUsage(capabilityId: string, usage: ModelProxyTokenUsage, model?: string): ModelProxyCapabilityStatus | undefined {
    const record = this.findRecord(capabilityId)
    if (record === undefined) return undefined
    const safe = (value: number): number => Number.isSafeInteger(value) && value > 0 ? value : 0
    const promptTokens = safe(usage.promptTokens)
    const completionTokens = safe(usage.completionTokens)
    const totalTokens = safe(usage.totalTokens) || promptTokens + completionTokens
    const lastCostUsd = this.priceTable?.estimate(record.capability.provider, model, {
      promptTokens,
      completionTokens,
      totalTokens,
    })
    const updated: CapabilityRecord = {
      ...record,
      promptTokens: record.promptTokens + promptTokens,
      completionTokens: record.completionTokens + completionTokens,
      totalTokens: record.totalTokens + totalTokens,
      estimatedCostUsd: roundUsd(record.estimatedCostUsd + (lastCostUsd ?? 0)),
      ...(lastCostUsd === undefined ? {} : { lastCostUsd }),
      lastUsageAt: this.now(),
    }
    this.records.set(record.tokenHash, updated)
    if (this.usagePersistDelayMs === 0) {
      try {
        this.persist()
      } catch (error) {
        this.records.set(record.tokenHash, record)
        throw error
      }
    } else {
      this.scheduleUsagePersist()
    }
    return statusOf(updated)
  }

  /** Flush any debounced usage counters (call on graceful shutdown). */
  flush(): void {
    if (this.usagePersistTimer !== undefined) {
      clearTimeout(this.usagePersistTimer)
      this.usagePersistTimer = undefined
    }
    if (!this.usagePersistDirty) return
    this.usagePersistDirty = false
    this.persist()
  }

  private scheduleUsagePersist(): void {
    if (this.usagePersistDelayMs === 0) {
      this.persist()
      return
    }
    this.usagePersistDirty = true
    if (this.usagePersistTimer !== undefined) return
    this.usagePersistTimer = setTimeout(() => {
      this.usagePersistTimer = undefined
      if (!this.usagePersistDirty) return
      this.usagePersistDirty = false
      try {
        this.persist()
      } catch {
        // Leave dirty state for the next flush/retry; request accounting is
        // still correct in memory.
        this.usagePersistDirty = true
      }
    }, this.usagePersistDelayMs)
    this.usagePersistTimer.unref()
  }

  /**
   * Rebinds a capability to another host credential/provider target.
   *
   * The opaque token, capability id, expiry and usage counters are preserved,
   * so a running sandbox can switch host credentials without restarting its
   * sidecar or learning any provider secret.
   */
  rebind(capabilityId: string, input: {
    readonly provider: string
    readonly credentialId: string
    readonly upstreamBaseUrl: string
    readonly allowedPathPrefixes?: readonly string[]
    readonly allowedModels?: readonly string[]
    readonly apiProtocols?: readonly ModelProxyApiProtocol[]
    readonly authMode?: ModelProxyAuthMode
    readonly upstreamHeaders?: Readonly<Record<string, string>>
    readonly maxRequests?: number
    readonly maxRequestBytes?: number
    readonly maxTotalTokens?: number
    readonly maxEstimatedCostUsd?: number
  }): ModelProxyCapabilityStatus {
    const record = this.findRecord(capabilityId)
    if (record === undefined) throw new ModelProxyCapabilityError('not_found', 'model proxy capability not found')
    if (record.capability.expiresAt <= this.now()) {
      this.records.delete(record.tokenHash)
      this.persist()
      throw new ModelProxyCapabilityError('expired', 'model proxy capability has expired')
    }
    const provider = input.provider.trim()
    if (provider === '') throw new Error('provider must not be empty')
    assertBoundedIdentifier(provider, 'provider')
    const credentialId = input.credentialId.trim()
    if (credentialId === '') throw new Error('credentialId must not be empty')
    assertBoundedIdentifier(credentialId, 'credentialId')
    let upstream: URL
    try {
      upstream = new URL(input.upstreamBaseUrl)
    } catch {
      throw new Error('upstreamBaseUrl must be an absolute http(s) URL')
    }
    if (upstream.protocol !== 'https:' && upstream.protocol !== 'http:') throw new Error('upstreamBaseUrl must be http(s)')
    if (upstream.username !== '' || upstream.password !== '') throw new Error('upstreamBaseUrl must not contain userinfo')
    if (upstream.search !== '' || upstream.hash !== '') throw new Error('upstreamBaseUrl must not contain query or fragment')
    if (upstream.toString().length > 2_048) throw new Error('upstreamBaseUrl is too long')
    const maxRequests = optionalQuotaInteger(input.maxRequests, 'maxRequests', 1, 1_000_000)
    assertPositiveInteger(input.maxRequestBytes, 'maxRequestBytes', 1_024, 32 * 1024 * 1024)
    const maxTotalTokens = optionalQuotaInteger(input.maxTotalTokens, 'maxTotalTokens', 1, 1_000_000_000)
    const maxEstimatedCostUsd = optionalQuotaCost(input.maxEstimatedCostUsd, 'maxEstimatedCostUsd')
    const allowedModels = normalizeModels(input.allowedModels)
    const apiProtocols = normalizeApiProtocols(input.apiProtocols)
    const authMode = normalizeAuthMode(input.authMode)
    const upstreamHeaders = normalizeUpstreamHeaders(input.upstreamHeaders)
    const normalizedUpstreamBaseUrl = upstream.toString().replace(/\/+$/, '')
    const upstreamChanged = normalizedUpstreamBaseUrl !== record.capability.upstreamBaseUrl
    // Preserve a custom path allowlist when the upstream origin/path is
    // unchanged. When the Base URL itself changes (for example `/v1` ->
    // `/api/paas/v4`), derive the default prefix from the new URL unless the
    // caller supplied an explicit allowlist; keeping the old prefix would
    // cause every request to fail with 403.
    const allowedPathPrefixes = input.allowedPathPrefixes !== undefined
      ? normalizePathPrefixes(input.allowedPathPrefixes)
      : upstreamChanged
        ? normalizePathPrefixes([defaultPathPrefixForUpstream(upstream)])
        : record.capability.allowedPathPrefixes
    const capability: ModelProxyCapability = {
      id: record.capability.id,
      sandboxName: record.capability.sandboxName,
      provider,
      credentialId,
      upstreamBaseUrl: normalizedUpstreamBaseUrl,
      allowedPathPrefixes,
      ...(allowedModels === undefined ? {} : { allowedModels }),
      ...(apiProtocols === undefined ? {} : { apiProtocols }),
      ...(authMode === undefined ? {} : { authMode }),
      ...(upstreamHeaders === undefined ? {} : { upstreamHeaders }),
      ...(maxRequests === undefined ? {} : { maxRequests }),
      ...(input.maxRequestBytes === undefined ? {} : { maxRequestBytes: input.maxRequestBytes }),
      ...(maxTotalTokens === undefined ? {} : { maxTotalTokens }),
      ...(maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd }),
      createdAt: record.capability.createdAt,
      expiresAt: record.capability.expiresAt,
    }
    const updated: CapabilityRecord = { ...record, capability }
    this.records.set(record.tokenHash, updated)
    try {
      this.persist()
    } catch (error) {
      this.records.set(record.tokenHash, record)
      throw error
    }
    return statusOf(updated)
  }

  /**
   * Rotates the opaque token while preserving capability id, limits and usage
   * counters. Rotation is also a renewal: it restarts the original lifetime
   * window from now, so an operator can recover a near-expiry sandbox without
   * creating a new capability.
   */
  rotate(capabilityId: string): IssuedModelProxyCapability {
    const record = this.findRecord(capabilityId)
    if (record === undefined) throw new ModelProxyCapabilityError('not_found', 'model proxy capability not found')
    if (record.capability.expiresAt <= this.now()) {
      this.records.delete(record.tokenHash)
      this.persist()
      throw new ModelProxyCapabilityError('expired', 'model proxy capability has expired')
    }
    const token = randomBytes(32).toString('base64url')
    const createdAt = this.now()
    const lifetime = Math.max(
      MIN_MODEL_PROXY_CAPABILITY_TTL_MS,
      record.capability.expiresAt - record.capability.createdAt,
    )
    const capability: ModelProxyCapability = {
      ...record.capability,
      createdAt,
      expiresAt: createdAt + lifetime,
    }
    const updated: CapabilityRecord = { ...record, tokenHash: hashToken(token), capability }
    this.records.delete(record.tokenHash)
    this.records.set(updated.tokenHash, updated)
    try {
      this.persist()
    } catch (error) {
      this.records.delete(updated.tokenHash)
      this.records.set(record.tokenHash, record)
      throw error
    }
    return { token, capability: statusOf(updated) }
  }

  revoke(tokenOrCapabilityId: string): boolean {
    const byToken = this.records.get(hashToken(tokenOrCapabilityId))
    if (byToken !== undefined) {
      this.records.delete(byToken.tokenHash)
      this.persist()
      return true
    }
    for (const [key, record] of this.records) {
      if (record.capability.id !== tokenOrCapabilityId) continue
      this.records.delete(key)
      this.persist()
      return true
    }
    return false
  }

  list(): readonly ModelProxyCapabilityStatus[] {
    this.cleanupExpired()
    return [...this.records.values()]
      .map(statusOf)
      .sort((left, right) => left.createdAt - right.createdAt)
  }

  get(capabilityId: string): ModelProxyCapabilityStatus | undefined {
    const record = this.findRecord(capabilityId)
    if (record === undefined || record.capability.expiresAt <= this.now()) return undefined
    return statusOf(record)
  }

  private findRecord(capabilityId: string): CapabilityRecord | undefined {
    for (const record of this.records.values()) {
      if (record.capability.id === capabilityId) return record
    }
    return undefined
  }

  private cleanupExpired(): void {
    const now = this.now()
    let removed = false
    for (const [key, record] of this.records) {
      if (record.capability.expiresAt > now) continue
      this.records.delete(key)
      removed = true
    }
    if (removed) this.persist()
  }

  private persist(): void {
    this.store?.save({ savedAt: this.now(), records: [...this.records.values()] })
  }
}

function statusOf(record: CapabilityRecord): ModelProxyCapabilityStatus {
  return {
    ...record.capability,
    requestCount: record.requestCount,
    ...(record.lastUsedAt === undefined ? {} : { lastUsedAt: record.lastUsedAt }),
    promptTokens: record.promptTokens,
    completionTokens: record.completionTokens,
    totalTokens: record.totalTokens,
    ...(record.lastUsageAt === undefined ? {} : { lastUsageAt: record.lastUsageAt }),
    estimatedCostUsd: record.estimatedCostUsd,
    ...(record.lastCostUsd === undefined ? {} : { lastCostUsd: record.lastCostUsd }),
  }
}

const MAX_USAGE_CAPTURE_BYTES = 1024 * 1024

function nonNegativeInteger(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

function usageFromObject(value: unknown, accumulated?: ModelProxyTokenUsage): ModelProxyTokenUsage | undefined {
  if (typeof value !== 'object' || value === null) return accumulated
  const record = value as Record<string, unknown>
  const direct = typeof record.usage === 'object' && record.usage !== null
    ? record.usage as Record<string, unknown>
    : undefined
  const response = typeof record.response === 'object' && record.response !== null
    ? record.response as Record<string, unknown>
    : undefined
  const responseUsage = response !== undefined && typeof response.usage === 'object' && response.usage !== null
    ? response.usage as Record<string, unknown>
    : undefined
  const message = typeof record.message === 'object' && record.message !== null
    ? record.message as Record<string, unknown>
    : undefined
  const nestedMessageUsage = message !== undefined && typeof message.usage === 'object' && message.usage !== null
    ? message.usage as Record<string, unknown>
    : undefined
  const usage = direct ?? responseUsage ?? nestedMessageUsage
  if (usage === undefined) return accumulated
  const promptTokens = nonNegativeInteger(usage.prompt_tokens ?? usage.input_tokens) || accumulated?.promptTokens || 0
  const completionTokens = nonNegativeInteger(usage.completion_tokens ?? usage.output_tokens) || accumulated?.completionTokens || 0
  const explicitTotal = nonNegativeInteger(usage.total_tokens)
  const totalTokens = explicitTotal || promptTokens + completionTokens
  if (promptTokens === 0 && completionTokens === 0 && totalTokens === 0) return accumulated
  return { promptTokens, completionTokens, totalTokens }
}

function extractUsage(text: string): ModelProxyTokenUsage | undefined {
  if (text.trim() === '') return undefined
  try {
    return usageFromObject(JSON.parse(text) as unknown)
  } catch {
    // SSE responses are parsed event-by-event below.
  }
  let accumulated: ModelProxyTokenUsage | undefined
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (data === '' || data === '[DONE]') continue
    try {
      accumulated = usageFromObject(JSON.parse(data) as unknown, accumulated)
    } catch {
      // Ignore malformed SSE frames; the response has already been forwarded.
    }
  }
  return accumulated
}

function usageCollector(onUsage: (usage: ModelProxyTokenUsage) => void): Transform {
  let captured = ''
  let capturedBytes = 0
  let pendingLine = ''
  let streamedUsage: ModelProxyTokenUsage | undefined

  const consumeDataLine = (data: string): void => {
    if (data === '' || data === '[DONE]') return
    try {
      streamedUsage = usageFromObject(JSON.parse(data) as unknown, streamedUsage)
    } catch {
      // Ignore malformed SSE frames; the response has already been forwarded.
    }
  }

  return new Transform({
    transform(chunk: Buffer | string, _encoding, callback) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (capturedBytes < MAX_USAGE_CAPTURE_BYTES) {
        const remaining = MAX_USAGE_CAPTURE_BYTES - capturedBytes
        const slice = buffer.subarray(0, remaining)
        captured += slice.toString('utf8')
        capturedBytes += slice.byteLength
      }
      // Parse SSE frames incrementally so final usage events are not lost
      // when a long streamed response exceeds the JSON capture window.
      pendingLine += buffer.toString('utf8')
      while (true) {
        const index = pendingLine.indexOf('\n')
        if (index < 0) break
        let line = pendingLine.slice(0, index)
        pendingLine = pendingLine.slice(index + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        if (line.startsWith('data:')) consumeDataLine(line.slice(5).trim())
      }
      callback(null, chunk)
    },
    flush(callback) {
      try {
        if (pendingLine !== '') {
          let line = pendingLine
          pendingLine = ''
          if (line.endsWith('\r')) line = line.slice(0, -1)
          if (line.startsWith('data:')) consumeDataLine(line.slice(5).trim())
        }
        const usage = streamedUsage ?? extractUsage(captured)
        if (usage !== undefined) onUsage(usage)
      } catch {
        // Usage extraction is best-effort and never fails the proxied response.
      }
      callback()
    },
  })
}

function bearerToken(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization
  if (typeof header !== 'string') return undefined
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match?.[1]?.trim() || undefined
}

async function readBody(request: IncomingMessage, maxBytes = 8 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.byteLength
    if (total > maxBytes) throw new Error('request body exceeds proxy limit')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function isOpenCodeGoCapability(capability: ModelProxyCapability): boolean {
  if (capability.provider.trim().toLowerCase() === 'opencode-go') return true
  try {
    const upstream = new URL(capability.upstreamBaseUrl)
    return upstream.hostname === 'opencode.ai'
      && (upstream.pathname === '/inference/go' || upstream.pathname.startsWith('/inference/go/'))
  } catch {
    return false
  }
}

/**
 * Existing capabilities created before the OpenCode Go session-header repair
 * still need to work after a Core upgrade. Add a stable capability-scoped
 * session id at forward time when route metadata has not been rebound yet.
 */
function effectiveUpstreamHeaders(capability: ModelProxyCapability): Readonly<Record<string, string>> | undefined {
  const headers = { ...(capability.upstreamHeaders ?? {}) }
  const session = headers['x-opencode-session']
  if (isOpenCodeGoCapability(capability)
    && (session === undefined || session.trim().toLowerCase() === 'x-opencode-session')) {
    const hex = createHash('sha256').update(`${capability.id}\u0000${capability.upstreamBaseUrl}`).digest('hex')
    headers['x-opencode-session'] = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
  }
  return Object.keys(headers).length === 0 ? undefined : headers
}

function forwardedHeaders(
  request: IncomingMessage,
  credentialSecret: string,
  upstreamHeaders: Readonly<Record<string, string>> | undefined,
  authMode: ModelProxyAuthMode = 'bearer',
): Record<string, string> {
  const headers = new Headers()
  for (const [key, value] of Object.entries(request.headers)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    const skip = [
      'host', 'authorization', 'connection', 'content-length', 'transfer-encoding',
      'te', 'trailer', 'upgrade', 'proxy-authenticate', 'proxy-authorization', 'x-she-capability',
    ]
    if (authMode === 'x-api-key') skip.push('x-api-key')
    if (skip.includes(lower)) continue
    if (Array.isArray(value)) for (const item of value) headers.append(key, item)
    else headers.set(key, value)
  }
  for (const [name, value] of Object.entries(upstreamHeaders ?? {})) headers.set(name, value)
  if (authMode === 'x-api-key') headers.set('x-api-key', credentialSecret)
  else headers.set('authorization', `Bearer ${credentialSecret}`)
  return Object.fromEntries(headers.entries())
}

/** Default timeout for the first upstream response bytes (response headers). */
export const DEFAULT_MODEL_PROXY_FIRST_BYTE_TIMEOUT_MS = 600_000
/** Default maximum idle gap between upstream response body chunks. */
export const DEFAULT_MODEL_PROXY_STREAM_IDLE_TIMEOUT_MS = 600_000

function timeoutOptionMs(value: number | undefined, fallback: number, field: string): number {
  if (value === undefined) return fallback
  if (!Number.isFinite(value) || value < 0) throw new Error(`${field} must be a non-negative finite number`)
  return Math.floor(value)
}

export interface HostModelProxyOptions {
  readonly manager: ModelProxyCapabilityManager
  readonly credentials: Pick<FileCredentialStore, 'get'>
  readonly host?: string
  readonly port?: number
  /** Unix domain socket mode. When set, host/port are ignored. */
  readonly socketPath?: string
  readonly maxBodyBytes?: number
  /**
   * Maximum time from opening an upstream request until response headers
   * (the first upstream bytes) arrive. 0 disables the timer. Defaults to
   * 600 seconds, allowing long model reasoning before the provider responds.
   */
  readonly upstreamFirstByteTimeoutMs?: number
  /**
   * Maximum idle gap between upstream response body chunks once headers have
   * arrived. The timer is reset for every chunk, so long streamed responses
   * are allowed to run for more than this duration. 0 disables the timer.
   * Defaults to 600 seconds.
   */
  readonly upstreamStreamIdleTimeoutMs?: number
  /** Re-validated at connection time so DNS rebinding cannot bypass issue-time checks. */
  readonly upstreamPolicy?: ModelProxyUpstreamPolicy
  /** Optional resolver override used by tests; production uses dns.lookup. */
  readonly resolveHost?: (hostname: string) => Promise<readonly ResolvedModelProxyAddress[]>
  readonly onAudit?: (event: ModelProxyAuditEvent) => void | Promise<void>
  readonly onAuditError?: (error: unknown) => void
}

interface ProxyEndpoint {
  readonly endpoint: string
  readonly host?: string
  readonly port?: number
}

/**
 * Minimal OpenAI-compatible host proxy.
 *
 * The sandbox sends `Authorization: Bearer <opaque token>`. The proxy resolves
 * that capability, reads the real provider secret from the host credential
 * store, replaces the header, and forwards to the capability's fixed upstream.
 * It can listen on loopback TCP or a private Unix socket for a sidecar bridge.
 */
export class HostModelProxy {
  private readonly server: Server
  private readonly manager: ModelProxyCapabilityManager
  private readonly credentials: Pick<FileCredentialStore, 'get'>
  private readonly host: string
  private readonly port: number
  private readonly socketPath: string | undefined
  private readonly maxBodyBytes: number
  private readonly upstreamFirstByteTimeoutMs: number
  private readonly upstreamStreamIdleTimeoutMs: number
  private readonly upstreamPolicy: ModelProxyUpstreamPolicy | undefined
  private readonly resolveHost: (hostname: string) => Promise<readonly ResolvedModelProxyAddress[]>
  private readonly upstreamLookup: LookupFunction
  private readonly onAudit: ((event: ModelProxyAuditEvent) => void | Promise<void>) | undefined
  private readonly onAuditError: ((error: unknown) => void) | undefined
  private started: ProxyEndpoint | undefined

  constructor(options: HostModelProxyOptions) {
    this.manager = options.manager
    this.credentials = options.credentials
    this.host = options.host ?? '127.0.0.1'
    this.port = options.port ?? 0
    this.socketPath = options.socketPath
    this.maxBodyBytes = options.maxBodyBytes ?? 8 * 1024 * 1024
    this.upstreamFirstByteTimeoutMs = timeoutOptionMs(
      options.upstreamFirstByteTimeoutMs,
      DEFAULT_MODEL_PROXY_FIRST_BYTE_TIMEOUT_MS,
      'upstreamFirstByteTimeoutMs',
    )
    this.upstreamStreamIdleTimeoutMs = timeoutOptionMs(
      options.upstreamStreamIdleTimeoutMs,
      DEFAULT_MODEL_PROXY_STREAM_IDLE_TIMEOUT_MS,
      'upstreamStreamIdleTimeoutMs',
    )
    this.upstreamPolicy = options.upstreamPolicy
    this.resolveHost = options.resolveHost ?? (async hostname => await lookup(hostname, { all: true, verbatim: true }))
    this.upstreamLookup = (hostname, lookupOptions, callback) => {
      void this.resolveUpstreamAddresses(hostname).then(addresses => {
        const family = lookupOptions.family
        const eligible = family === 4 || family === 6
          ? addresses.filter(item => item.family === family)
          : addresses
        if (eligible.length === 0) {
          const error = new Error(`upstream host has no address for requested family: ${hostname}`) as NodeJS.ErrnoException
          error.code = 'ENOTFOUND'
          callback(error, [])
          return
        }
        if (lookupOptions.all === true) {
          callback(null, eligible.map(item => ({ address: item.address, family: item.family })))
          return
        }
        const first = eligible[0]!
        callback(null, first.address, first.family)
      }).catch(error => callback(error as NodeJS.ErrnoException, []))
    }
    this.onAudit = options.onAudit
    this.onAuditError = options.onAuditError
    this.server = createServer((request, response) => {
      void this.handle(request, response).catch(error => {
        this.onAuditError?.(error)
        if (response.headersSent) {
          response.destroy()
          return
        }
        response.writeHead(500, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { type: 'api_error', message: 'model proxy internal error' } }))
      })
    })
  }

  async start(): Promise<{ readonly host?: string; readonly port?: number; readonly endpoint: string }> {
    if (this.started !== undefined) return this.started
    if (this.socketPath !== undefined) {
      mkdirSync(dirname(this.socketPath), { recursive: true, mode: 0o700 })
      try {
        const info = lstatSync(this.socketPath)
        if (info.isSymbolicLink()) throw new Error(`model proxy socket must not be a symlink: ${this.socketPath}`)
        if (!info.isSocket()) throw new Error(`model proxy socket path is not a socket: ${this.socketPath}`)
        unlinkSync(this.socketPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    await new Promise<void>((resolvePromise, rejectPromise) => {
      this.server.once('error', rejectPromise)
      const done = (): void => {
        this.server.off('error', rejectPromise)
        resolvePromise()
      }
      if (this.socketPath === undefined) this.server.listen(this.port, this.host, done)
      else this.server.listen(this.socketPath, done)
    })
    if (this.socketPath !== undefined) {
      chmodSync(this.socketPath, 0o600)
      this.started = { endpoint: `unix://${this.socketPath}` }
      return this.started
    }
    const address = this.server.address()
    if (address === null || typeof address === 'string') throw new Error('proxy did not bind a TCP port')
    this.started = { endpoint: `http://${address.address}:${String(address.port)}`, host: address.address, port: address.port }
    return this.started
  }

  async close(): Promise<void> {
    if (this.started === undefined) return
    await new Promise<void>((resolvePromise, rejectPromise) => this.server.close(error => error === undefined ? resolvePromise() : rejectPromise(error)))
    if (this.socketPath !== undefined) {
      try {
        unlinkSync(this.socketPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    this.started = undefined
  }

  get endpoint(): string | undefined {
    return this.started?.endpoint
  }

  get url(): string | undefined {
    return this.started?.host === undefined || this.started.port === undefined
      ? undefined
      : `http://${this.started.host}:${String(this.started.port)}`
  }

  private async resolveUpstreamAddresses(hostname: string): Promise<readonly ResolvedModelProxyAddress[]> {
    const host = stripIpv6Brackets(hostname)
    const family = isIP(host)
    if (family !== 0) {
      const addresses: readonly ResolvedModelProxyAddress[] = [{ address: host, family }]
      assertResolvedAddressesAllowed(host, addresses, this.upstreamPolicy)
      return addresses
    }
    let addresses: readonly ResolvedModelProxyAddress[]
    try {
      addresses = await this.resolveHost(host)
    } catch {
      throw new Error(`upstream host resolution failed: ${host}`)
    }
    assertResolvedAddressesAllowed(host, addresses, this.upstreamPolicy)
    return addresses
  }

  /**
   * Connect through Node's http(s) client with a per-connection validated
   * lookup. The socket therefore connects to the exact address checked against
   * the SSRF policy while TLS SNI / certificate verification and Host stay
   * bound to the original upstream hostname. Redirects are never followed.
   */
  private async requestUpstream(
    upstreamUrl: URL,
    method: string,
    headers: Record<string, string>,
    body: Buffer | undefined,
  ): Promise<{ readonly statusCode: number; readonly headers: IncomingHttpHeaders; readonly body: IncomingMessage }> {
    validateUpstreamPolicy(upstreamUrl, this.upstreamPolicy)
    const transport = upstreamUrl.protocol === 'https:' ? httpsRequest : httpRequest
    const firstByteTimeoutMs = this.upstreamFirstByteTimeoutMs
    return await new Promise((resolve, reject) => {
      let settled = false
      let firstByteTimer: ReturnType<typeof setTimeout> | undefined
      const clearFirstByteTimer = (): void => {
        if (firstByteTimer === undefined) return
        clearTimeout(firstByteTimer)
        firstByteTimer = undefined
      }
      const fail = (error: Error): void => {
        if (settled) return
        settled = true
        clearFirstByteTimer()
        reject(error)
      }
      const request = transport(upstreamUrl, {
        method,
        headers: {
          ...headers,
          ...(body === undefined ? {} : { 'content-length': String(body.byteLength) }),
        },
        lookup: this.upstreamLookup,
      }, response => {
        if (settled) {
          response.resume()
          return
        }
        settled = true
        clearFirstByteTimer()
        const statusCode = response.statusCode ?? 502
        if (statusCode >= 300 && statusCode < 400) {
          response.resume()
          reject(new Error('upstream redirects are not allowed'))
          return
        }
        resolve({ statusCode, headers: response.headers, body: response })
      })
      if (firstByteTimeoutMs > 0) {
        firstByteTimer = setTimeout(() => {
          if (settled) return
          request.destroy(new Error('upstream model provider first byte timed out'))
        }, firstByteTimeoutMs)
        firstByteTimer.unref()
      }
      request.once('close', clearFirstByteTimer)
      request.once('error', fail)
      if (body === undefined) request.end()
      else request.end(body)
    })
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const startedAt = Date.now()
    if (request.method === 'GET' && request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify({ ok: true }))
      return
    }
    const token = bearerToken(request)
    const capability = token === undefined ? undefined : this.manager.resolve(token)
    if (capability === undefined) {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'invalid or expired proxy capability' } }))
      return
    }
    const rawPath = request.url ?? '/'
    const safePath = safeProxyPath(rawPath)
    if (safePath === undefined || !capability.allowedPathPrefixes.some(prefix => pathMatchesPrefix(safePath.pathname, prefix))) {
      await this.audit(request, capability, rawPath, 403, undefined, undefined, startedAt)
      response.writeHead(403, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'path is not allowed for this capability' } }))
      return
    }
    const path = safePath.pathWithQuery
    let body: Buffer
    try {
      body = await readBody(request, this.maxBodyBytes)
    } catch (error) {
      await this.audit(request, capability, path, 413, undefined, undefined, startedAt)
      response.writeHead(413, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: error instanceof Error ? error.message : String(error) } }))
      return
    }
    if (capability.maxRequestBytes !== undefined && body.byteLength > capability.maxRequestBytes) {
      await this.audit(request, capability, path, 413, undefined, body.byteLength, startedAt)
      response.writeHead(413, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'request body exceeds capability limit' } }))
      return
    }
    let model: string | undefined
    if (capability.allowedModels !== undefined && !isModelDiscoveryPath(safePath.pathname)) {
      let parsedModel: unknown
      try {
        const parsed = body.byteLength === 0 ? undefined : JSON.parse(body.toString('utf8')) as { model?: unknown }
        parsedModel = parsed?.model
      } catch {
        parsedModel = undefined
      }
      if (typeof parsedModel !== 'string' || parsedModel.trim() === '') {
        await this.audit(request, capability, path, 403, undefined, body.byteLength, startedAt)
        response.writeHead(403, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'model allowlist requires a JSON body with a model field' } }))
        return
      }
      model = parsedModel
      if (!capability.allowedModels.includes(model)) {
        await this.audit(request, capability, path, 403, model, body.byteLength, startedAt)
        response.writeHead(403, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: `model is not allowed: ${model}` } }))
        return
      }
    } else if (body.byteLength > 0) {
      try {
        const parsed = JSON.parse(body.toString('utf8')) as { model?: unknown }
        if (typeof parsed.model === 'string') model = parsed.model
      } catch {
        // No allowlist is configured; non-JSON requests are forwarded unchanged.
      }
    }
    let reserved: ModelProxyCapabilityStatus
    try {
      reserved = this.manager.reserve(capability.id)
    } catch (error) {
      if (error instanceof ModelProxyCapabilityError && error.code === 'quota_exceeded') {
        await this.audit(request, capability, path, 429, model, body.byteLength, startedAt)
        response.writeHead(429, {
          'content-type': 'application/json',
          'retry-after': '60',
          // Distinguishes SHE-local capability quota from an upstream provider 429.
          'x-she-error-code': 'model_proxy_quota_exceeded',
        })
        response.end(JSON.stringify({
          error: {
            type: 'she_model_proxy_quota_exceeded',
            code: 'model_proxy_quota_exceeded',
            message: 'model proxy capability quota exceeded (SHE local quota, not upstream provider rate limit); set the capability quota to unlimited to recover',
            retryable: false,
            repair: 'set_capability_unlimited',
          },
        }))
        return
      }
      await this.audit(request, capability, path, 401, model, body.byteLength, startedAt)
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'invalid or expired proxy capability' } }))
      return
    }
    let credential: Awaited<ReturnType<Pick<FileCredentialStore, 'get'>['get']>>
    try {
      credential = await this.credentials.get(capability.credentialId)
    } catch {
      await this.audit(request, reserved, path, 502, model, body.byteLength, startedAt)
      response.writeHead(502, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'api_error', message: 'host credential is unavailable' } }))
      return
    }
    if (credential === undefined) {
      await this.audit(request, reserved, path, 502, model, body.byteLength, startedAt)
      response.writeHead(502, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'api_error', message: 'host credential is unavailable' } }))
      return
    }
    const adapterContext = {
      pathname: safePath.pathname,
      provider: capability.provider,
      upstreamBaseUrl: capability.upstreamBaseUrl,
      method: request.method,
    }
    const clientProtocol = modelProxyClientProtocolForPath(safePath.pathname)
    const protocolAdapter = clientProtocol === undefined
      ? undefined
      : selectModelProxyProtocolAdapter(clientProtocol, capability.apiProtocols)
    const prepared = protocolAdapter?.prepareRequest(body, adapterContext)
    const querySuffix = safePath.pathWithQuery.slice(safePath.pathname.length)
    const upstreamPathname = prepared?.pathname ?? safePath.pathname
    const upstreamPathWithQuery = `${upstreamPathname}${querySuffix}`
    const upstreamUrl = new URL(upstreamPathWithQuery, `${capability.upstreamBaseUrl}/`)
    const sourceBody = prepared?.body ?? body
    const upstreamBody = request.method === 'GET' || request.method === 'HEAD'
      ? undefined
      : normalizeOpenAiChatRequestBody(sourceBody, {
          upstreamBaseUrl: capability.upstreamBaseUrl,
          requestPath: upstreamPathname,
          provider: capability.provider,
        })
    const upstreamRequestHeaders = forwardedHeaders(
      request,
      credential.secret,
      effectiveUpstreamHeaders(capability),
      capability.authMode ?? 'bearer',
    )
    if (prepared !== undefined) {
      // A translated body is synthesized locally; ask the upstream for an
      // uncompressed response so protocol conversion can parse it safely.
      delete upstreamRequestHeaders['accept-encoding']
    }
    let upstream: Awaited<ReturnType<HostModelProxy['requestUpstream']>>
    try {
      upstream = await this.requestUpstream(
        upstreamUrl,
        request.method ?? 'GET',
        upstreamRequestHeaders,
        upstreamBody,
      )
    } catch {
      await this.audit(request, reserved, path, 502, model, body.byteLength, startedAt)
      response.writeHead(502, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'api_error', message: 'upstream model provider is unavailable' } }))
      return
    }
    await this.audit(request, reserved, path, upstream.statusCode, model, body.byteLength, startedAt)
    const upstreamContentType = String(upstream.headers['content-type'] ?? '')
    const responseContext = {
      upstreamIsSse: upstreamContentType.toLowerCase().includes('text/event-stream'),
      upstreamContentType,
    }
    const responseTransform = prepared !== undefined
      && upstream.statusCode >= 200
      && upstream.statusCode < 300
      ? prepared.createResponseTransform(responseContext)
      : undefined
    const headers = new Headers()
    for (const [name, value] of Object.entries(upstream.headers)) {
      const lower = name.toLowerCase()
      const skip = [
        'set-cookie', 'content-length', 'connection', 'keep-alive',
        'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade',
        ...(responseTransform === undefined ? [] : ['content-encoding']),
      ]
      if (skip.includes(lower)) continue
      if (Array.isArray(value)) for (const item of value) headers.append(name, item)
      else if (value !== undefined) headers.set(name, value)
    }
    if (prepared !== undefined && responseTransform !== undefined) {
      const contentType = prepared.responseContentType(responseContext)
      headers.set('content-type', contentType)
      if (contentType.includes('text/event-stream')) headers.set('cache-control', 'no-cache')
    }
    response.writeHead(upstream.statusCode, Object.fromEntries(headers.entries()))
    if (request.method === 'HEAD' || upstream.statusCode === 204 || upstream.statusCode === 304) {
      upstream.body.resume()
      response.end()
      return
    }
    const collector = usageCollector(usage => {
      try {
        this.manager.recordUsage(reserved.id, usage, model)
      } catch (error) {
        this.onAuditError?.(error)
      }
    })
    const streamIdleTimeoutMs = this.upstreamStreamIdleTimeoutMs
    let streamIdleTimer: ReturnType<typeof setTimeout> | undefined
    const clearStreamIdleTimer = (): void => {
      if (streamIdleTimer === undefined) return
      clearTimeout(streamIdleTimer)
      streamIdleTimer = undefined
    }
    const resetStreamIdleTimer = (): void => {
      clearStreamIdleTimer()
      if (streamIdleTimeoutMs <= 0) return
      streamIdleTimer = setTimeout(() => {
        upstream.body.destroy(new Error('upstream model provider stream idle timed out'))
      }, streamIdleTimeoutMs)
      streamIdleTimer.unref()
    }
    // Reset the idle window per upstream chunk. This is deliberately separate
    // from the first-byte timeout so a long but active stream is not capped by
    // a total request duration.
    const streamIdleReset = new Transform({
      transform(chunk, _encoding, callback) {
        resetStreamIdleTimer()
        callback(null, chunk)
      },
      flush(callback) {
        clearStreamIdleTimer()
        callback()
      },
    })
    resetStreamIdleTimer()
    try {
      if (responseTransform === undefined) await pipeline(upstream.body, streamIdleReset, collector, response)
      else await pipeline(upstream.body, streamIdleReset, responseTransform, collector, response)
    } catch {
      response.destroy()
    } finally {
      clearStreamIdleTimer()
    }
  }

  private async audit(
    request: IncomingMessage,
    capability: ModelProxyCapabilityStatus | ModelProxyCapability,
    path: string,
    status: number,
    model: string | undefined,
    requestBytes: number | undefined,
    startedAt: number,
  ): Promise<void> {
    if (this.onAudit === undefined) return
    const event: ModelProxyAuditEvent = {
      at: Date.now(),
      capabilityId: capability.id,
      sandboxName: capability.sandboxName,
      provider: capability.provider,
      credentialId: capability.credentialId,
      method: request.method ?? 'UNKNOWN',
      path,
      upstreamHost: new URL(capability.upstreamBaseUrl).host,
      status,
      requestCount: 'requestCount' in capability ? capability.requestCount : 0,
      ...(capability.maxRequests === undefined ? {} : { maxRequests: capability.maxRequests }),
      ...(requestBytes === undefined ? {} : { requestBytes }),
      ...(model === undefined ? {} : { model }),
      durationMs: Date.now() - startedAt,
    }
    try {
      await this.onAudit(event)
    } catch (error) {
      this.onAuditError?.(error)
    }
  }
}

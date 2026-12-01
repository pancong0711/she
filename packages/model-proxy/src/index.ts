/** Host-side model credential proxy. Sandboxes receive opaque capabilities, never provider keys. */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { FileCredentialStore } from '@she/credential-store'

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
}

export interface ModelProxyCapability {
  readonly id: string
  readonly sandboxName: string
  readonly provider: string
  readonly credentialId: string
  readonly upstreamBaseUrl: string
  readonly allowedPathPrefixes: readonly string[]
  readonly allowedModels?: readonly string[]
  readonly createdAt: number
  readonly expiresAt: number
}

export interface IssuedModelProxyCapability {
  readonly token: string
  readonly capability: ModelProxyCapability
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
}

export interface ModelProxyManagerOptions {
  readonly now?: () => number
}

interface CapabilityRecord {
  readonly tokenHash: string
  readonly capability: ModelProxyCapability
}

/** Issues and revokes opaque per-sandbox proxy credentials. */
export class ModelProxyCapabilityManager {
  private readonly now: () => number
  private readonly records = new Map<string, CapabilityRecord>()

  constructor(options: ModelProxyManagerOptions = {}) {
    this.now = options.now ?? Date.now
  }

  issue(input: ModelProxyCapabilityInput): IssuedModelProxyCapability {
    const sandboxName = input.sandboxName.trim()
    if (sandboxName === '') throw new Error('sandboxName must not be empty')
    const provider = input.provider.trim()
    if (provider === '') throw new Error('provider must not be empty')
    const credentialId = input.credentialId.trim()
    if (credentialId === '') throw new Error('credentialId must not be empty')
    let upstream: URL
    try {
      upstream = new URL(input.upstreamBaseUrl)
    } catch {
      throw new Error('upstreamBaseUrl must be an absolute http(s) URL')
    }
    if (upstream.protocol !== 'https:' && upstream.protocol !== 'http:') throw new Error('upstreamBaseUrl must be http(s)')
    if (upstream.username !== '' || upstream.password !== '') throw new Error('upstreamBaseUrl must not contain userinfo')
    const ttlMs = input.ttlMs ?? 60 * 60_000
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000) throw new Error('ttlMs must be at least 1000')
    const token = randomBytes(32).toString('base64url')
    const createdAt = this.now()
    const capability: ModelProxyCapability = {
      id: randomUUID(),
      sandboxName,
      provider,
      credentialId,
      upstreamBaseUrl: upstream.toString().replace(/\/+$/, ''),
      allowedPathPrefixes: input.allowedPathPrefixes ?? ['/v1/'],
      ...(input.allowedModels === undefined ? {} : { allowedModels: input.allowedModels }),
      createdAt,
      expiresAt: createdAt + ttlMs,
    }
    this.records.set(hashToken(token), { tokenHash: hashToken(token), capability })
    return { token, capability }
  }

  resolve(token: string): ModelProxyCapability | undefined {
    if (token.trim() === '') return undefined
    const record = this.records.get(hashToken(token))
    if (record === undefined) return undefined
    if (record.capability.expiresAt <= this.now()) {
      this.records.delete(record.tokenHash)
      return undefined
    }
    return record.capability
  }

  revoke(tokenOrCapabilityId: string): boolean {
    const byToken = this.records.get(hashToken(tokenOrCapabilityId))
    if (byToken !== undefined) {
      this.records.delete(byToken.tokenHash)
      return true
    }
    for (const [key, record] of this.records) {
      if (record.capability.id !== tokenOrCapabilityId) continue
      this.records.delete(key)
      return true
    }
    return false
  }

  list(): readonly ModelProxyCapability[] {
    return [...this.records.values()]
      .map(record => record.capability)
      .filter(capability => capability.expiresAt > this.now())
      .sort((left, right) => left.createdAt - right.createdAt)
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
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

function forwardedHeaders(request: IncomingMessage, credentialSecret: string): Record<string, string> {
  const headers = new Headers()
  for (const [key, value] of Object.entries(request.headers)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    if (['host', 'authorization', 'connection', 'content-length', 'transfer-encoding', 'x-she-capability'].includes(lower)) continue
    if (Array.isArray(value)) for (const item of value) headers.append(key, item)
    else headers.set(key, value)
  }
  headers.set('authorization', `Bearer ${credentialSecret}`)
  return Object.fromEntries(headers.entries())
}

export interface HostModelProxyOptions {
  readonly manager: ModelProxyCapabilityManager
  readonly credentials: Pick<FileCredentialStore, 'get'>
  readonly host?: string
  readonly port?: number
  readonly maxBodyBytes?: number
  readonly onAudit?: (event: ModelProxyAuditEvent) => void
}

/**
 * Minimal OpenAI-compatible host proxy.
 *
 * The sandbox sends `Authorization: Bearer <opaque token>`. The proxy resolves
 * that capability, reads the real provider secret from the host credential
 * store, replaces the header, and forwards to the capability's fixed upstream.
 */
export class HostModelProxy {
  private readonly server: Server
  private readonly manager: ModelProxyCapabilityManager
  private readonly credentials: Pick<FileCredentialStore, 'get'>
  private readonly host: string
  private readonly port: number
  private readonly maxBodyBytes: number
  private readonly onAudit: ((event: ModelProxyAuditEvent) => void) | undefined
  private started: { readonly host: string; readonly port: number } | undefined

  constructor(options: HostModelProxyOptions) {
    this.manager = options.manager
    this.credentials = options.credentials
    this.host = options.host ?? '127.0.0.1'
    this.port = options.port ?? 0
    this.maxBodyBytes = options.maxBodyBytes ?? 8 * 1024 * 1024
    this.onAudit = options.onAudit
    this.server = createServer((request, response) => { void this.handle(request, response) })
  }

  async start(): Promise<{ readonly host: string; readonly port: number }> {
    if (this.started !== undefined) return this.started
    await new Promise<void>((resolvePromise, rejectPromise) => {
      this.server.once('error', rejectPromise)
      this.server.listen(this.port, this.host, () => {
        this.server.off('error', rejectPromise)
        resolvePromise()
      })
    })
    const address = this.server.address()
    if (address === null || typeof address === 'string') throw new Error('proxy did not bind a TCP port')
    this.started = { host: address.address, port: address.port }
    return this.started
  }

  async close(): Promise<void> {
    if (this.started === undefined) return
    await new Promise<void>((resolvePromise, rejectPromise) => this.server.close(error => error === undefined ? resolvePromise() : rejectPromise(error)))
    this.started = undefined
  }

  get url(): string | undefined {
    return this.started === undefined ? undefined : `http://${this.started.host}:${String(this.started.port)}`
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const token = bearerToken(request)
    const capability = token === undefined ? undefined : this.manager.resolve(token)
    if (capability === undefined) {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'invalid or expired proxy capability' } }))
      return
    }
    const path = request.url ?? '/'
    if (!capability.allowedPathPrefixes.some(prefix => path.startsWith(prefix))) {
      this.audit(request, capability, path, 403)
      response.writeHead(403, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'path is not allowed for this capability' } }))
      return
    }
    let body: Buffer
    try {
      body = await readBody(request, this.maxBodyBytes)
    } catch (error) {
      this.audit(request, capability, path, 413)
      response.writeHead(413, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: error instanceof Error ? error.message : String(error) } }))
      return
    }
    if (capability.allowedModels !== undefined && body.byteLength > 0) {
      try {
        const parsed = JSON.parse(body.toString('utf8')) as { model?: unknown }
        if (typeof parsed.model === 'string' && !capability.allowedModels.includes(parsed.model)) {
          this.audit(request, capability, path, 403)
          response.writeHead(403, { 'content-type': 'application/json' })
          response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: `model is not allowed: ${parsed.model}` } }))
          return
        }
      } catch {
        // Non-JSON requests are forwarded; model allowlisting only applies to JSON bodies.
      }
    }
    const credential = await this.credentials.get(capability.credentialId)
    if (credential === undefined) {
      this.audit(request, capability, path, 502)
      response.writeHead(502, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'api_error', message: 'host credential is unavailable' } }))
      return
    }
    const upstreamUrl = new URL(path, `${capability.upstreamBaseUrl}/`)
    let upstream: Response
    try {
      upstream = await fetch(upstreamUrl, {
        method: request.method ?? 'GET',
        headers: forwardedHeaders(request, credential.secret),
        ...(request.method === 'GET' || request.method === 'HEAD' ? {} : { body }),
        redirect: 'error',
        signal: AbortSignal.timeout(120_000),
      })
    } catch {
      this.audit(request, capability, path, 502)
      response.writeHead(502, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'api_error', message: 'upstream model provider is unavailable' } }))
      return
    }
    this.audit(request, capability, path, upstream.status)
    const headers = new Headers(upstream.headers)
    headers.delete('set-cookie')
    headers.delete('content-encoding')
    headers.delete('content-length')
    response.writeHead(upstream.status, Object.fromEntries(headers.entries()))
    if (upstream.body === null) {
      response.end()
      return
    }
    try {
      await pipeline(Readable.fromWeb(upstream.body as never), response)
    } catch {
      response.destroy()
    }
  }

  private audit(request: IncomingMessage, capability: ModelProxyCapability, path: string, status: number): void {
    this.onAudit?.({
      at: Date.now(),
      capabilityId: capability.id,
      sandboxName: capability.sandboxName,
      provider: capability.provider,
      credentialId: capability.credentialId,
      method: request.method ?? 'UNKNOWN',
      path,
      upstreamHost: new URL(capability.upstreamBaseUrl).host,
      status,
    })
  }
}

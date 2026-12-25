/** HTTP/JSON-over-Unix-socket server for the SHE sandbox broker. */

import { createHash, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type {
  CapabilitySet,
  SandboxBrokerHealth,
  SandboxAgentImageCheckRequest,
  SandboxImageInspectRequest,
  SandboxInboxFileRequest,
  SandboxMessageRequest,
  SandboxModelProxyAssignmentRequest,
  SandboxOutboxFileExportRequest,
  SandboxOutboxFileTransferRequest,
  SandboxSpec,
} from '@she/protocol'
import { SANDBOX_PROTOCOL_VERSION, makeCapabilitySet, sheError } from '@she/protocol'
import { BrokerError, brokerErrorStatus } from './errors.js'
import type { SandboxBrokerService } from './service.js'

export interface BrokerServerOptions {
  readonly socketPath: string
  readonly service: SandboxBrokerService
  readonly token?: string
  readonly brokerVersion: string
  readonly capabilities?: CapabilitySet
  readonly maxBodyBytes?: number
  /** Per-route body budget for `/v1/sandboxes/:name/inbox-files` JSON/base64 payloads. */
  readonly maxInboxBodyBytes?: number
}

/**
 * Compute the JSON request-body budget needed to carry one base64-encoded
 * inbox file of `maxInboxFileBytes` plus metadata. Keeps at least the legacy
 * 20 MiB body limit so normal broker traffic is never tightened.
 */
export function inboxFileRequestBodyLimit(maxInboxFileBytes: number): number {
  if (!Number.isSafeInteger(maxInboxFileBytes) || maxInboxFileBytes < 1) {
    throw new Error('maxInboxFileBytes must be a positive integer')
  }
  // Base64 expands 3 bytes to 4 chars (unpadded final group may be slightly larger).
  return Math.max(20 * 1024 * 1024, Math.ceil(maxInboxFileBytes / 3) * 4 + 64 * 1024)
}

function resultOk<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

function resultErr(message: string, code: 'invalid_request' | 'not_found' | 'forbidden' | 'unavailable' = 'invalid_request', status = 400): { status: number; body: unknown } {
  return {
    status,
    body: {
      ok: false,
      error: sheError(code, message, { retryable: code === 'unavailable' }),
    },
  }
}

/** Revalidatable broker reads; mutations, logs/exec and health stay no-store where volatile. */
const CACHEABLE_GET_PREFIXES = [
  '/v1/sandboxes',
  '/v1/shared-resources',
  '/v1/model-proxy/audit',
] as const

function requestPathname(request: IncomingMessage): string {
  try {
    return new URL(request.url ?? '/', 'http://broker.local').pathname
  } catch {
    return ''
  }
}

function cacheableGet(request: IncomingMessage | undefined, status: number): boolean {
  if (request === undefined || request.method !== 'GET' || status !== 200) return false
  const pathname = requestPathname(request)
  return CACHEABLE_GET_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

function etagFor(body: string): string {
  return `"${createHash('sha256').update(body).digest('base64url').slice(0, 32)}"`
}

function ifNoneMatchMatches(header: string | string[] | undefined, etag: string): boolean {
  if (header === undefined) return false
  const normalize = (value: string): string => value.trim().replace(/^W\//, '')
  const target = normalize(etag)
  return (Array.isArray(header) ? header : [header])
    .flatMap(value => value.split(','))
    .some(value => {
      const token = value.trim()
      return token === '*' || normalize(token) === target
    })
}

function jsonWrite(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  const request = (response as ServerResponse & { readonly req?: IncomingMessage }).req
  if (cacheableGet(request, status)) {
    const etag = etagFor(body)
    if (ifNoneMatchMatches(request?.headers['if-none-match'], etag)) {
      response.writeHead(304, {
        etag,
        'cache-control': 'private, no-cache',
      })
      response.end()
      return
    }
    response.writeHead(status, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'private, no-cache',
      etag,
    })
    response.end(body)
    return
  }
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  response.end(body)
}

async function readJson(request: IncomingMessage, maxBodyBytes: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk)
    size += buffer.byteLength
    if (size > maxBodyBytes) throw new BrokerError('too_large', 'request body too large')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new BrokerError('invalid_request', 'request body must be a JSON object')
    }
    return parsed as Record<string, unknown>
  } catch (error) {
    throw error instanceof BrokerError ? error : new BrokerError('invalid_request', 'invalid JSON body')
  }
}

/**
 * Broker HTTP API. It never exposes a generic Docker endpoint: every route maps
 * to a fixed broker operation and policy check.
 */
export class BrokerServer {
  private readonly socketPath: string
  private readonly service: SandboxBrokerService
  private readonly token: string | undefined
  private readonly brokerVersion: string
  private readonly capabilities: CapabilitySet
  private readonly maxBodyBytes: number
  private readonly maxInboxBodyBytes: number
  private httpServer: Server | undefined

  constructor(options: BrokerServerOptions) {
    if (options.socketPath.trim() === '') throw new Error('socketPath must not be empty')
    this.socketPath = options.socketPath
    this.service = options.service
    this.token = options.token
    this.brokerVersion = options.brokerVersion
    this.capabilities = options.capabilities ?? makeCapabilitySet([
      'sandbox.create', 'sandbox.start', 'sandbox.stop', 'sandbox.restart',
      'sandbox.destroy', 'sandbox.inspect', 'sandbox.stats', 'sandbox.message', 'sandbox.inbox_file',
      'sandbox.registry', 'sandbox.audit', 'sandbox.host-mount', 'sandbox.shared-mount', 'sandbox.command', 'sandbox.exec', 'sandbox.scrub', 'sandbox.apply-settings', 'sandbox.network-migrate', 'image.pull', 'image.inspect',
    ])
    this.maxBodyBytes = options.maxBodyBytes ?? 20 * 1024 * 1024
    this.maxInboxBodyBytes = options.maxInboxBodyBytes ?? this.maxBodyBytes
  }

  async start(): Promise<void> {
    if (this.httpServer !== undefined) return
    await mkdir(dirname(this.socketPath), { recursive: true, mode: 0o700 })
    await chmod(dirname(this.socketPath), 0o700).catch(() => undefined)
    await unlink(this.socketPath).catch(() => undefined)
    const server = createServer((request, response) => {
      void this.handle(request, response)
    })
    this.httpServer = server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.socketPath, () => resolve())
    })
    await chmod(this.socketPath, 0o600)
  }

  async close(): Promise<void> {
    const server = this.httpServer
    this.httpServer = undefined
    if (server !== undefined) await new Promise<void>(resolve => server.close(() => resolve()))
    await unlink(this.socketPath).catch(() => undefined)
  }

  private authorized(request: IncomingMessage): boolean {
    const header = request.headers.authorization
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false
    const presented = Buffer.from(header.slice('Bearer '.length), 'utf8')
    const expected = Buffer.from(this.token ?? '', 'utf8')
    return presented.byteLength === expected.byteLength && timingSafeEqual(presented, expected)
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      if (this.token !== undefined && this.token !== '' && !this.authorized(request)) {
        jsonWrite(response, 401, resultErr('missing or invalid bearer token', 'forbidden', 401).body)
        return
      }
      const url = new URL(request.url ?? '/', 'http://broker.local')
      if (request.method === 'GET' && url.pathname === '/v1/health') {
        const health = await this.service.health()
        const payload: SandboxBrokerHealth = {
          status: health.ok ? 'ok' : 'degraded',
          provider: 'she-broker',
          version: this.brokerVersion,
          protocolVersion: SANDBOX_PROTOCOL_VERSION,
          capabilities: this.capabilities,
          checkedAt: health.checkedAt,
        }
        jsonWrite(response, 200, payload)
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/sandboxes') {
        jsonWrite(response, 200, resultOk(await this.service.list()))
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/shared-resources') {
        jsonWrite(response, 200, resultOk(await this.service.listSharedResources()))
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/shared-resources') {
        const body = await readJson(request, this.maxBodyBytes)
        jsonWrite(response, 201, resultOk(await this.service.createSharedResource(
          body as unknown as import('@she/protocol').CreateSandboxSharedResourceRequest,
        )))
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/model-proxy/audit') {
        const rawLimit = url.searchParams.get('limit')
        const limit = rawLimit === null ? 100 : Number(rawLimit)
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
          jsonWrite(response, 400, resultErr('limit must be an integer between 1 and 500'))
          return
        }
        jsonWrite(response, 200, resultOk(await this.service.modelProxyAuditAll(limit)))
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/images/agent-check') {
        const body = await readJson(request, this.maxBodyBytes)
        jsonWrite(response, 200, resultOk(await this.service.checkAgentImage(body as unknown as SandboxAgentImageCheckRequest)))
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/images/inspect') {
        const body = await readJson(request, this.maxBodyBytes)
        jsonWrite(response, 200, resultOk(await this.service.inspectImage(body as unknown as SandboxImageInspectRequest)))
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/images/pull') {
        const body = await readJson(request, this.maxBodyBytes)
        const image = String(body.image ?? '').trim()
        response.writeHead(200, {
          'content-type': 'application/x-ndjson',
          'cache-control': 'no-store',
          'x-accel-buffering': 'no',
        })
        try {
          await this.service.pullImage(image, event => {
            response.write(`${JSON.stringify(event)}\n`)
          })
          response.end()
        } catch (error) {
          const code = error instanceof BrokerError && error.code === 'docker_failed' ? 'unavailable' : 'invalid_request'
          response.write(`${JSON.stringify({ type: 'error', error: sheError(code, error instanceof Error ? error.message : String(error), { retryable: code === 'unavailable' }) })}\n`)
          response.end()
        }
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/sandboxes') {
        const body = await readJson(request, this.maxBodyBytes)
        jsonWrite(response, 201, resultOk(await this.service.create(body as unknown as SandboxSpec)))
        return
      }
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
      if (parts[0] === 'v1' && parts[1] === 'shared-resources' && parts[2] !== undefined) {
        const resourceId = parts[2]
        if (parts.length === 3 && request.method === 'GET') {
          const resource = await this.service.inspectSharedResource(resourceId)
          if (resource === undefined) {
            jsonWrite(response, 404, resultErr(`shared resource not found: ${resourceId}`, 'not_found', 404).body)
          } else {
            jsonWrite(response, 200, resultOk(resource))
          }
          return
        }
        if (parts.length === 3 && request.method === 'DELETE') {
          const purge = url.searchParams.get('purge') === 'true'
          await this.service.deleteSharedResource(resourceId, { purge })
          jsonWrite(response, 200, resultOk(null))
          return
        }
        if (parts.length === 4 && parts[3] === 'deletion-plan' && request.method === 'GET') {
          jsonWrite(response, 200, resultOk(await this.service.inspectSharedResourceDeletion(resourceId)))
          return
        }
        if (parts.length === 4 && parts[3] === 'files' && request.method === 'POST') {
          const body = await readJson(request, this.maxInboxBodyBytes)
          jsonWrite(response, 200, resultOk(await this.service.writeSharedResourceFile(
            resourceId,
            body as unknown as import('@she/protocol').SandboxSharedResourceFileWriteRequest,
          )))
          return
        }
      }
      if (parts[0] === 'v1' && parts[1] === 'sandboxes' && parts[2] !== undefined) {
        const name = parts[2]
        if (parts.length === 3 && request.method === 'GET') {
          const sandbox = await this.service.inspect(name)
          if (sandbox === undefined) {
            jsonWrite(response, 404, resultErr(`sandbox not found: ${name}`, 'not_found', 404).body)
          } else {
            jsonWrite(response, 200, resultOk(sandbox))
          }
          return
        }
        if (parts.length === 3 && request.method === 'DELETE') {
          const preserveData = url.searchParams.get('preserveData') !== 'false'
          await this.service.destroy(name, { preserveData })
          jsonWrite(response, 200, resultOk(null))
          return
        }
        if (parts.length === 5 && parts[3] === 'shared-mounts' && parts[4] === 'detach' && request.method === 'POST') {
          const body = await readJson(request, this.maxBodyBytes)
          jsonWrite(response, 200, resultOk(await this.service.detachSharedMountsPolicyOnly(
            name,
            body as unknown as import('@she/protocol').SandboxSharedMountDetachRequest,
          )))
          return
        }
        if (parts.length === 4 && parts[3] === 'stats' && request.method === 'GET') {
          jsonWrite(response, 200, resultOk(await this.service.stats(name) ?? null))
          return
        }
        if (parts.length === 4 && parts[3] === 'start' && request.method === 'POST') {
          jsonWrite(response, 200, resultOk(await this.service.start(name)))
          return
        }
        if (parts.length === 4 && parts[3] === 'stop' && request.method === 'POST') {
          jsonWrite(response, 200, resultOk(await this.service.stop(name)))
          return
        }
        if (parts.length === 4 && parts[3] === 'restart' && request.method === 'POST') {
          jsonWrite(response, 200, resultOk(await this.service.restart(name)))
          return
        }
        if (parts.length === 4 && parts[3] === 'diagnostics' && request.method === 'GET') {
          jsonWrite(response, 200, resultOk(await this.service.diagnostics(name)))
          return
        }
        if (parts.length === 4 && parts[3] === 'repair' && request.method === 'POST') {
          jsonWrite(response, 200, resultOk(await this.service.repair(name)))
          return
        }
        if (parts.length === 4 && parts[3] === 'recreate' && request.method === 'POST') {
          const body = await readJson(request, this.maxBodyBytes)
          jsonWrite(response, 200, resultOk(await this.service.recreate(name, body as unknown as import('@she/protocol').SandboxRecreateRequest)))
          return
        }
        if (parts.length === 4 && parts[3] === 'apply-settings' && request.method === 'POST') {
          const body = await readJson(request, this.maxBodyBytes)
          jsonWrite(response, 200, resultOk(await this.service.applySettings(
            name,
            body as unknown as import('@she/protocol').SandboxApplySettingsRequest,
          )))
          return
        }
        if (parts.length === 4 && parts[3] === 'network-migrate' && request.method === 'POST') {
          const body = await readJson(request, this.maxBodyBytes)
          jsonWrite(response, 200, resultOk(await this.service.migrateNetworkMode(
            name,
            body as unknown as import('@she/protocol').SandboxNetworkMigrationRequest,
          )))
          return
        }
        if (parts.length === 4 && parts[3] === 'logs' && request.method === 'GET') {
          const rawTail = url.searchParams.get('tail')
          const tail = rawTail === null ? 200 : Number(rawTail)
          if (!Number.isSafeInteger(tail) || tail < 1 || tail > 1_000) {
            jsonWrite(response, 400, resultErr('tail must be an integer between 1 and 1000'))
            return
          }
          jsonWrite(response, 200, resultOk(await this.service.logs(name, tail)))
          return
        }
        if (parts.length === 4 && parts[3] === 'exec' && request.method === 'POST') {
          const body = await readJson(request, this.maxBodyBytes)
          jsonWrite(response, 200, resultOk(await this.service.exec(name, body as unknown as import('@she/protocol').SandboxExecRequest)))
          return
        }
        if (parts.length === 5 && parts[3] === 'data' && parts[4] === 'scrub' && request.method === 'POST') {
          const body = await readJson(request, this.maxBodyBytes)
          jsonWrite(response, 200, resultOk(await this.service.scrubData(name, body as unknown as import('@she/protocol').SandboxDataScrubRequest)))
          return
        }
        if (parts.length === 5 && parts[3] === 'model-proxy' && parts[4] === 'rotate' && request.method === 'POST') {
          jsonWrite(response, 200, resultOk(await this.service.rotateModelProxy(name)))
          return
        }
        if (parts.length === 5 && parts[3] === 'model-proxy' && parts[4] === 'convert' && request.method === 'POST') {
          const body = await readJson(request, this.maxBodyBytes)
          jsonWrite(response, 200, resultOk(await this.service.convertToModelProxy(name, body as unknown as import('@she/protocol').SandboxModelProxyConversionRequest)))
          return
        }
        if (parts.length === 5 && parts[3] === 'model-proxy' && parts[4] === 'assign' && request.method === 'POST') {
          const body = await readJson(request, this.maxBodyBytes)
          jsonWrite(response, 200, resultOk(await this.service.assignModelProxyCredential(name, body as unknown as SandboxModelProxyAssignmentRequest)))
          return
        }
        if (parts.length === 5 && parts[3] === 'model-proxy' && parts[4] === 'detach' && request.method === 'POST') {
          jsonWrite(response, 200, resultOk(await this.service.detachModelProxyCredential(name)))
          return
        }
        if (parts.length === 5 && parts[3] === 'model-proxy' && parts[4] === 'health' && request.method === 'GET') {
          jsonWrite(response, 200, resultOk(await this.service.modelProxyHealth(name)))
          return
        }
        if (parts.length === 5 && parts[3] === 'model-proxy' && parts[4] === 'audit' && request.method === 'GET') {
          const rawLimit = url.searchParams.get('limit')
          const limit = rawLimit === null ? 50 : Number(rawLimit)
          if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
            jsonWrite(response, 400, resultErr('limit must be an integer between 1 and 200'))
            return
          }
          jsonWrite(response, 200, resultOk(await this.service.modelProxyAudit(name, limit)))
          return
        }
        if (parts.length === 4 && parts[3] === 'messages' && request.method === 'POST') {
          const body = await readJson(request, this.maxBodyBytes)
          const message: SandboxMessageRequest = {
            ...(body as unknown as SandboxMessageRequest),
            to: name,
          }
          jsonWrite(response, 201, resultOk(await this.service.sendMessage(message)))
          return
        }
        if (parts.length === 4 && parts[3] === 'outbox-publish' && request.method === 'POST') {
          const body = await readJson(request, this.maxBodyBytes)
          jsonWrite(response, 201, resultOk(await this.service.publishOutboxFileToSharedResource(
            name,
            body as unknown as import('@she/protocol').SandboxSharedResourcePublishRequest,
          )))
          return
        }
        if (parts.length === 4 && parts[3] === 'outbox-transfers' && request.method === 'POST') {
          const body = await readJson(request, this.maxBodyBytes)
          jsonWrite(response, 201, resultOk(await this.service.transferOutboxFile(
            name,
            body as unknown as SandboxOutboxFileTransferRequest,
          )))
          return
        }
        if (parts.length === 4 && parts[3] === 'outbox-exports' && request.method === 'POST') {
          const body = await readJson(request, this.maxBodyBytes)
          jsonWrite(response, 200, resultOk(await this.service.exportOutboxFile(
            name,
            body as unknown as SandboxOutboxFileExportRequest,
          )))
          return
        }
        if (parts.length === 4 && parts[3] === 'inbox-files' && request.method === 'POST') {
          const body = await readJson(request, this.maxInboxBodyBytes)
          jsonWrite(response, 200, resultOk(await this.service.stageInboxFile(
            name,
            body as unknown as SandboxInboxFileRequest,
          )))
          return
        }
      }
      jsonWrite(response, 404, resultErr('not found', 'not_found', 404).body)
    } catch (error) {
      if (error instanceof BrokerError) {
        jsonWrite(response, brokerErrorStatus(error), {
          ok: false,
          error: sheError(
            error.code === 'unavailable'
              ? 'unavailable'
              : error.code === 'not_found'
                ? 'not_found'
                : error.code === 'forbidden'
                  ? 'forbidden'
                  : error.code === 'conflict'
                    ? 'conflict'
                    : 'invalid_request',
            error.message,
            {
              retryable: error.code === 'unavailable' || error.code === 'docker_failed',
              details: { ...(error.details ?? {}), brokerCode: error.code },
            },
          ),
        })
        return
      }
      jsonWrite(response, 500, {
        ok: false,
        error: sheError('internal', error instanceof Error ? error.message : String(error)),
      })
    }
  }
}

/** Thin client for the SHE sandbox broker Unix-socket API. */

import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http'
import type {
  Result,
  SandboxAgentImageCheckRequest,
  SandboxAgentImageCheckResult,
  SandboxApplySettingsRequest,
  SandboxApplySettingsResult,
  SandboxBrokerHealth,
  SandboxDataScrubRequest,
  SandboxDataScrubResult,
  SandboxDiagnosticsView,
  SandboxExecRequest,
  SandboxExecResult,
  SandboxRepairResultView,
  SandboxRecreateRequest,
  SandboxImageInspectRequest,
  SandboxImageInspectResult,
  SandboxImagePullEvent,
  SandboxInboxFileReceipt,
  SandboxInboxFileRequest,
  SandboxLogView,
  SandboxMessageReceipt,
  SandboxMessageRequest,
  SandboxModelProxyAssignmentRequest,
  SandboxModelProxyAuditEventView,
  SandboxOutboxFileExportReceipt,
  SandboxOutboxFileExportRequest,
  SandboxOutboxFileTransferReceipt,
  SandboxOutboxFileTransferRequest,
  SandboxModelProxyConversionRequest,
  SandboxNetworkMigrationRequest,
  SandboxNetworkMigrationResult,
  SandboxModelProxyHealthView,
  SandboxSharedMountDetachRequest,
  SandboxSharedResourceDeletionView,
  SandboxSharedResourceFileWriteReceipt,
  SandboxSharedResourceFileWriteRequest,
  SandboxSharedResourcePublishReceipt,
  SandboxSharedResourcePublishRequest,
  SandboxSharedResourceView,
  CreateSandboxSharedResourceRequest,
  SandboxSpec,
  SandboxStats,
  SandboxView,
  SheError,
} from '@she/protocol'
import { SheClientError } from './errors.js'

export interface SandboxBrokerClientOptions {
  readonly socketPath: string
  readonly token?: string
  readonly timeoutMs?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSheError(value: unknown): value is SheError {
  return isRecord(value) && typeof value.code === 'string' && typeof value.message === 'string' && typeof value.retryable === 'boolean'
}

function unwrapResult<T>(payload: unknown, fallback: string): T {
  if (!isRecord(payload) || typeof payload.ok !== 'boolean') {
    throw new SheClientError('internal', `invalid broker response: ${fallback}`)
  }
  if (!payload.ok) {
    if (isSheError(payload.error)) {
      throw new SheClientError(payload.error.code, payload.error.message, {
        retryable: payload.error.retryable,
        ...(payload.error.details === undefined ? {} : { details: payload.error.details }),
      })
    }
    throw new SheClientError('internal', `invalid broker error: ${fallback}`)
  }
  return payload.value as T
}

export class SandboxBrokerClient {
  private readonly socketPath: string
  private readonly token: string | undefined
  private readonly timeoutMs: number

  constructor(options: SandboxBrokerClientOptions) {
    if (options.socketPath.trim() === '') throw new SheClientError('invalid_request', 'socketPath must not be empty')
    this.socketPath = options.socketPath
    this.token = options.token
    this.timeoutMs = options.timeoutMs ?? 15_000
  }

  /**
   * Explicit image pull with streaming NDJSON progress. The broker does not
   * impose a total pull deadline; it aborts only after a no-progress stall.
   */
  async pullImage(
    image: string,
    onEvent?: (event: SandboxImagePullEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const payload = Buffer.from(JSON.stringify({ image }), 'utf8')
    const headers: Record<string, string> = {
      accept: 'application/x-ndjson',
      'content-type': 'application/json',
      'content-length': String(payload.byteLength),
    }
    if (this.token !== undefined && this.token !== '') headers.authorization = `Bearer ${this.token}`
    const response = await new Promise<IncomingMessage>((resolvePromise, rejectPromise) => {
      const request: ClientRequest = httpRequest({
        socketPath: this.socketPath,
        path: '/v1/images/pull',
        method: 'POST',
        headers,
        ...(signal === undefined ? {} : { signal }),
      }, resolvePromise)
      request.on('error', error => rejectPromise(new SheClientError('transport_error', `cannot reach SHE broker: ${error.message}`, {
        retryable: true,
        details: { socketPath: this.socketPath },
      })))
      request.write(payload)
      request.end()
    })
    if (response.statusCode === undefined || response.statusCode < 200 || response.statusCode >= 300) {
      const chunks: Buffer[] = []
      for await (const chunk of response) chunks.push(Buffer.from(chunk))
      throw new SheClientError('unavailable', `SHE broker returned HTTP ${String(response.statusCode)}`, { retryable: true })
    }
    let buffer = ''
    for await (const chunk of response) {
      buffer += chunk.toString('utf8')
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line !== '') {
          let event: SandboxImagePullEvent
          try { event = JSON.parse(line) as SandboxImagePullEvent } catch {
            throw new SheClientError('internal', 'invalid image pull progress event')
          }
          onEvent?.(event)
          if (event.type === 'error') {
            throw new SheClientError(event.error.code, event.error.message, {
              retryable: event.error.retryable,
              ...(event.error.details === undefined ? {} : { details: event.error.details }),
            })
          }
        }
        newline = buffer.indexOf('\n')
      }
    }
  }

  async checkAgentImage(input: SandboxAgentImageCheckRequest): Promise<SandboxAgentImageCheckResult> {
    return unwrapResult(await this.requestJson<unknown>('POST', '/v1/images/agent-check', input), 'checkAgentImage')
  }

  async inspectImage(input: SandboxImageInspectRequest): Promise<SandboxImageInspectResult> {
    return unwrapResult(await this.requestJson<unknown>('POST', '/v1/images/inspect', input), 'inspectImage')
  }

  async health(): Promise<SandboxBrokerHealth> {
    return this.requestJson<SandboxBrokerHealth>('GET', '/v1/health')
  }

  async list(): Promise<readonly SandboxView[]> {
    return unwrapResult(await this.requestJson<unknown>('GET', '/v1/sandboxes'), 'list')
  }

  async inspect(name: string): Promise<SandboxView | undefined> {
    try {
      return unwrapResult<SandboxView>(await this.requestJson<unknown>('GET', `/v1/sandboxes/${encodeURIComponent(name)}`), 'inspect')
    } catch (error) {
      if (error instanceof SheClientError && error.code === 'not_found') return undefined
      throw error
    }
  }

  async create(spec: SandboxSpec): Promise<SandboxView> {
    return unwrapResult(await this.requestJson<unknown>('POST', '/v1/sandboxes', spec), 'create')
  }

  async listSharedResources(): Promise<readonly SandboxSharedResourceView[]> {
    return unwrapResult(
      await this.requestJson<unknown>('GET', '/v1/shared-resources'),
      'listSharedResources',
    )
  }

  async inspectSharedResource(id: string): Promise<SandboxSharedResourceView | undefined> {
    try {
      return unwrapResult<SandboxSharedResourceView>(
        await this.requestJson<unknown>('GET', `/v1/shared-resources/${encodeURIComponent(id)}`),
        'inspectSharedResource',
      )
    } catch (error) {
      if (error instanceof SheClientError && error.code === 'not_found') return undefined
      throw error
    }
  }

  async createSharedResource(input: CreateSandboxSharedResourceRequest): Promise<SandboxSharedResourceView> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', '/v1/shared-resources', input),
      'createSharedResource',
    )
  }

  async writeSharedResourceFile(
    id: string,
    input: SandboxSharedResourceFileWriteRequest,
  ): Promise<SandboxSharedResourceFileWriteReceipt> {
    return unwrapResult(
      await this.requestJson<unknown>(
        'POST',
        `/v1/shared-resources/${encodeURIComponent(id)}/files`,
        input,
      ),
      'writeSharedResourceFile',
    )
  }

  async publishOutboxFileToSharedResource(
    sourceName: string,
    input: SandboxSharedResourcePublishRequest,
  ): Promise<SandboxSharedResourcePublishReceipt> {
    return unwrapResult(
      await this.requestJson<unknown>(
        'POST',
        `/v1/sandboxes/${encodeURIComponent(sourceName)}/outbox-publish`,
        input,
      ),
      'publishOutboxFileToSharedResource',
    )
  }

  async deleteSharedResource(id: string, options: { readonly purge?: boolean } = {}): Promise<void> {
    unwrapResult(
      await this.requestJson<unknown>(
        'DELETE',
        `/v1/shared-resources/${encodeURIComponent(id)}?purge=${String(options.purge === true)}`,
      ),
      'deleteSharedResource',
    )
  }

  async inspectSharedResourceDeletion(id: string): Promise<SandboxSharedResourceDeletionView> {
    return unwrapResult(
      await this.requestJson<unknown>(
        'GET',
        `/v1/shared-resources/${encodeURIComponent(id)}/deletion-plan`,
      ),
      'inspectSharedResourceDeletion',
    )
  }

  /** Remove shared mounts from a stopped sandbox policy and mark it pendingRecreate. */
  async detachSharedMountsPolicyOnly(
    name: string,
    input: SandboxSharedMountDetachRequest = {},
  ): Promise<SandboxView> {
    return unwrapResult(
      await this.requestJson<unknown>(
        'POST',
        `/v1/sandboxes/${encodeURIComponent(name)}/shared-mounts/detach`,
        input,
      ),
      'detachSharedMountsPolicyOnly',
    )
  }

  async start(name: string): Promise<SandboxView> {
    return unwrapResult(await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/start`), 'start')
  }

  async stop(name: string): Promise<SandboxView> {
    return unwrapResult(await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/stop`), 'stop')
  }

  async restart(name: string): Promise<SandboxView> {
    return unwrapResult(await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/restart`), 'restart')
  }

  async recreate(name: string, input: SandboxRecreateRequest = {}): Promise<SandboxView> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/recreate`, input),
      'recreate',
    )
  }

  async applySettings(name: string, input: SandboxApplySettingsRequest): Promise<SandboxApplySettingsResult> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/apply-settings`, input),
      'applySettings',
    )
  }

  async migrateNetworkMode(name: string, input: SandboxNetworkMigrationRequest): Promise<SandboxNetworkMigrationResult> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/network-migrate`, input),
      'migrateNetworkMode',
    )
  }

  async rotateModelProxy(name: string): Promise<SandboxView> {
    return unwrapResult(await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/model-proxy/rotate`, {}), 'rotateModelProxy')
  }

  async convertToModelProxy(name: string, input: SandboxModelProxyConversionRequest): Promise<SandboxView> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/model-proxy/convert`, input),
      'convertToModelProxy',
    )
  }

  async assignModelProxyCredential(name: string, input: SandboxModelProxyAssignmentRequest): Promise<SandboxView> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/model-proxy/assign`, input),
      'assignModelProxyCredential',
    )
  }

  async modelProxyAuditAll(limit = 100): Promise<readonly SandboxModelProxyAuditEventView[]> {
    const safeLimit = Math.max(1, Math.min(500, Math.trunc(limit)))
    return unwrapResult(
      await this.requestJson<unknown>('GET', `/v1/model-proxy/audit?limit=${String(safeLimit)}`),
      'modelProxyAuditAll',
    )
  }

  async modelProxyAudit(name: string, limit = 50): Promise<readonly SandboxModelProxyAuditEventView[]> {
    return unwrapResult(
      await this.requestJson<unknown>(
        'GET',
        `/v1/sandboxes/${encodeURIComponent(name)}/model-proxy/audit?limit=${String(Math.max(1, Math.min(200, Math.trunc(limit))))}`,
      ),
      'modelProxyAudit',
    )
  }

  async detachModelProxyCredential(name: string): Promise<SandboxView> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/model-proxy/detach`, {}),
      'detachModelProxyCredential',
    )
  }

  async modelProxyHealth(name: string): Promise<SandboxModelProxyHealthView> {
    return unwrapResult(
      await this.requestJson<unknown>('GET', `/v1/sandboxes/${encodeURIComponent(name)}/model-proxy/health`),
      'modelProxyHealth',
    )
  }

  async destroy(name: string, options: { readonly preserveData: boolean } = { preserveData: true }): Promise<void> {
    unwrapResult(await this.requestJson<unknown>(
      'DELETE',
      `/v1/sandboxes/${encodeURIComponent(name)}?preserveData=${String(options.preserveData)}`,
    ), 'destroy')
  }

  async diagnostics(name: string): Promise<SandboxDiagnosticsView> {
    return unwrapResult(await this.requestJson<unknown>('GET', `/v1/sandboxes/${encodeURIComponent(name)}/diagnostics`), 'diagnostics')
  }

  async repair(name: string): Promise<SandboxRepairResultView> {
    return unwrapResult(await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/repair`, {}), 'repair')
  }

  async logs(name: string, tail = 200): Promise<SandboxLogView> {
    const safeTail = Math.max(1, Math.min(1_000, Math.trunc(tail)))
    return unwrapResult(await this.requestJson<unknown>('GET', `/v1/sandboxes/${encodeURIComponent(name)}/logs?tail=${String(safeTail)}`), 'logs')
  }

  async stats(name: string): Promise<SandboxStats | undefined> {
    const value = unwrapResult<SandboxStats | null>(
      await this.requestJson<unknown>('GET', `/v1/sandboxes/${encodeURIComponent(name)}/stats`),
      'stats',
    )
    return value ?? undefined
  }

  async exec(name: string, request: SandboxExecRequest): Promise<SandboxExecResult> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/exec`, request),
      'exec',
    )
  }

  async scrubData(name: string, request: SandboxDataScrubRequest): Promise<SandboxDataScrubResult> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/data/scrub`, request),
      'scrubData',
    )
  }

  async sendMessage(message: SandboxMessageRequest): Promise<SandboxMessageReceipt> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(message.to)}/messages`, message),
      'sendMessage',
    )
  }

  async stageInboxFile(name: string, request: SandboxInboxFileRequest): Promise<SandboxInboxFileReceipt> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/inbox-files`, request),
      'stageInboxFile',
    )
  }

  async transferOutboxFile(
    name: string,
    request: SandboxOutboxFileTransferRequest,
  ): Promise<SandboxOutboxFileTransferReceipt> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/outbox-transfers`, request),
      'transferOutboxFile',
    )
  }

  async exportOutboxFile(
    name: string,
    request: SandboxOutboxFileExportRequest,
  ): Promise<SandboxOutboxFileExportReceipt> {
    return unwrapResult(
      await this.requestJson<unknown>('POST', `/v1/sandboxes/${encodeURIComponent(name)}/outbox-exports`, request),
      'exportOutboxFile',
    )
  }

  private async requestJson<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
    const headers: Record<string, string> = { accept: 'application/json' }
    if (payload !== undefined) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = String(payload.byteLength)
    }
    if (this.token !== undefined && this.token !== '') headers.authorization = `Bearer ${this.token}`
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request: ClientRequest = httpRequest({
        socketPath: this.socketPath,
        path,
        method,
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      }, resolve)
      request.on('error', error => reject(new SheClientError('transport_error', `cannot reach SHE broker: ${error.message}`, {
        retryable: true,
        details: { socketPath: this.socketPath },
      })))
      if (payload !== undefined) request.write(payload)
      request.end()
    })
    const chunks: Buffer[] = []
    for await (const chunk of response) chunks.push(Buffer.from(chunk))
    const text = Buffer.concat(chunks).toString('utf8')
    let parsed: unknown
    try {
      parsed = text === '' ? undefined : JSON.parse(text)
    } catch {
      throw new SheClientError('internal', 'invalid JSON response from SHE broker')
    }
    if (response.statusCode === undefined || response.statusCode < 200 || response.statusCode >= 300) {
      if (isRecord(parsed) && isSheError(parsed.error)) {
        throw new SheClientError(parsed.error.code, parsed.error.message, {
          retryable: parsed.error.retryable,
          ...(parsed.error.details === undefined ? {} : { details: parsed.error.details }),
        })
      }
      throw new SheClientError('unavailable', `SHE broker returned HTTP ${String(response.statusCode)}`, { retryable: true })
    }
    return parsed as T
  }
}

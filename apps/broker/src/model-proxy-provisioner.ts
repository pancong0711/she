/** Broker -> control-plane capability provisioning over the private control socket. */

import { readFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import type { SandboxModelProxySpec } from '@she/protocol'

export interface ModelProxyCapabilityProvisionInput extends SandboxModelProxySpec {
  readonly sandboxName: string
}

/** Non-secret fields that can be rebound on an existing capability. */
export interface ModelProxyCapabilityRebindInput {
  readonly provider: string
  readonly credentialId: string
  readonly upstreamBaseUrl: string
  readonly allowedPathPrefixes?: readonly string[]
  readonly allowedModels?: readonly string[]
  readonly apiProtocols?: SandboxModelProxySpec['apiProtocols']
  readonly authMode?: SandboxModelProxySpec['authMode']
  readonly upstreamHeaders?: Readonly<Record<string, string>>
  readonly maxRequests?: number
  readonly maxRequestBytes?: number
  readonly maxTotalTokens?: number
  readonly maxEstimatedCostUsd?: number
}

export interface ModelProxyCapabilityProvision {
  readonly capabilityId: string
  readonly token: string
  readonly expiresAt: number
}

/** Injectable capability lifecycle interface used by SandboxBrokerService. */
export interface ModelProxyCapabilityInspection {
  readonly capabilityId: string
  readonly expiresAt: number
}

export interface ModelProxyProvisioner {
  issue(input: ModelProxyCapabilityProvisionInput): Promise<ModelProxyCapabilityProvision>
  /** Read-only capability lookup used to renew expired/near-expiry grants. */
  inspect(capabilityId: string): Promise<ModelProxyCapabilityInspection | undefined>
  rotate(capabilityId: string): Promise<ModelProxyCapabilityProvision>
  rebind(capabilityId: string, input: ModelProxyCapabilityRebindInput): Promise<void>
  revoke(capabilityId: string): Promise<void>
}

export interface ControlPlaneModelProxyProvisionerOptions {
  readonly socketPath: string
  readonly tokenFile?: string
  readonly timeoutMs?: number
}

interface ControlResponse {
  readonly status: number
  readonly body: unknown
}

async function readOptionalToken(path: string | undefined): Promise<string | undefined> {
  if (path === undefined) return undefined
  try {
    const value = (await readFile(path, 'utf8')).trim()
    return value === '' ? undefined : value
  } catch {
    return undefined
  }
}

/** Issues/revokes capabilities through the control-plane admin API. */
export class ControlPlaneModelProxyProvisioner implements ModelProxyProvisioner {
  private readonly timeoutMs: number

  constructor(private readonly options: ControlPlaneModelProxyProvisionerOptions) {
    if (options.socketPath.trim() === '') throw new Error('control-plane socket path must not be empty')
    this.timeoutMs = options.timeoutMs ?? 15_000
  }

  async issue(input: ModelProxyCapabilityProvisionInput): Promise<ModelProxyCapabilityProvision> {
    const response = await this.request('POST', '/v1/admin/model-proxy/capabilities', {
      sandboxName: input.sandboxName,
      provider: input.provider,
      credentialId: input.credentialId,
      upstreamBaseUrl: input.upstreamBaseUrl,
      ...(input.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: input.allowedPathPrefixes }),
      ...(input.allowedModels === undefined ? {} : { allowedModels: input.allowedModels }),
      ...(input.apiProtocols === undefined ? {} : { apiProtocols: input.apiProtocols }),
      ...(input.authMode === undefined ? {} : { authMode: input.authMode }),
      ...(input.upstreamHeaders === undefined ? {} : { upstreamHeaders: input.upstreamHeaders }),
      ...(input.ttlMs === undefined ? {} : { ttlMs: input.ttlMs }),
      ...(input.maxRequests === undefined ? {} : { maxRequests: input.maxRequests }),
      ...(input.maxRequestBytes === undefined ? {} : { maxRequestBytes: input.maxRequestBytes }),
      ...(input.maxTotalTokens === undefined ? {} : { maxTotalTokens: input.maxTotalTokens }),
      ...(input.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: input.maxEstimatedCostUsd }),
    })
    return this.parseProvision(response)
  }

  private parseProvision(response: { readonly value?: unknown }): ModelProxyCapabilityProvision {
    const value = response.value as {
      readonly token?: unknown
      readonly capability?: { readonly id?: unknown; readonly expiresAt?: unknown }
    } | undefined
    if (typeof value?.token !== 'string' || value.token === '') throw new Error('control-plane returned an invalid model proxy token')
    if (typeof value.capability?.id !== 'string' || value.capability.id === '') throw new Error('control-plane returned an invalid model proxy capability id')
    if (typeof value.capability.expiresAt !== 'number') throw new Error('control-plane returned an invalid model proxy expiry')
    return { capabilityId: value.capability.id, token: value.token, expiresAt: value.capability.expiresAt }
  }

  async inspect(capabilityId: string): Promise<ModelProxyCapabilityInspection | undefined> {
    const response = await this.request('GET', '/v1/admin/model-proxy/capabilities', undefined)
    if (!Array.isArray(response.value)) throw new Error('control-plane returned an invalid model proxy capability list')
    const found = response.value.find(item => typeof item === 'object' && item !== null
      && (item as { id?: unknown }).id === capabilityId) as { expiresAt?: unknown } | undefined
    if (found === undefined) return undefined
    if (typeof found.expiresAt !== 'number') throw new Error('control-plane returned an invalid model proxy expiry')
    return { capabilityId, expiresAt: found.expiresAt }
  }

  async rotate(capabilityId: string): Promise<ModelProxyCapabilityProvision> {
    const response = await this.request('POST', `/v1/admin/model-proxy/capabilities/${encodeURIComponent(capabilityId)}/rotate`, {})
    return this.parseProvision(response)
  }

  async rebind(capabilityId: string, input: ModelProxyCapabilityRebindInput): Promise<void> {
    const response = await this.request('PATCH', `/v1/admin/model-proxy/capabilities/${encodeURIComponent(capabilityId)}`, {
      provider: input.provider,
      credentialId: input.credentialId,
      upstreamBaseUrl: input.upstreamBaseUrl,
      ...(input.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: input.allowedPathPrefixes }),
      ...(input.allowedModels === undefined ? {} : { allowedModels: input.allowedModels }),
      ...(input.apiProtocols === undefined ? {} : { apiProtocols: input.apiProtocols }),
      ...(input.authMode === undefined ? {} : { authMode: input.authMode }),
      ...(input.upstreamHeaders === undefined ? {} : { upstreamHeaders: input.upstreamHeaders }),
      ...(input.maxRequests === undefined ? {} : { maxRequests: input.maxRequests }),
      ...(input.maxRequestBytes === undefined ? {} : { maxRequestBytes: input.maxRequestBytes }),
      ...(input.maxTotalTokens === undefined ? {} : { maxTotalTokens: input.maxTotalTokens }),
      ...(input.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: input.maxEstimatedCostUsd }),
    })
    if (response.ok === false) throw new Error(`model proxy capability rebind failed: ${response.errorMessage ?? `HTTP ${String(response.status)}`}`)
  }

  async revoke(capabilityId: string): Promise<void> {
    const response = await this.request('DELETE', `/v1/admin/model-proxy/capabilities/${encodeURIComponent(capabilityId)}`, undefined, true)
    if (response.status === 404) return
    if (response.ok === false) throw new Error(`model proxy capability revoke failed: ${response.errorMessage ?? `HTTP ${String(response.status)}`}`)
  }

  private async request(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    payload: unknown,
    allowNotFound = false,
  ): Promise<{ readonly status: number; readonly ok: boolean; readonly value?: unknown; readonly errorMessage?: string }> {
    const token = await readOptionalToken(this.options.tokenFile)
    const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload), 'utf8')
    const result = await new Promise<ControlResponse>((resolvePromise, rejectPromise) => {
      const request = httpRequest({
        socketPath: this.options.socketPath,
        path,
        method,
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(body.byteLength) }),
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        timeout: this.timeoutMs,
      }, response => {
        const chunks: Buffer[] = []
        response.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed: unknown
          try { parsed = text === '' ? null : JSON.parse(text) } catch { parsed = null }
          resolvePromise({ status: response.statusCode ?? 500, body: parsed })
        })
      })
      request.on('timeout', () => request.destroy(new Error('control-plane request timed out')))
      request.on('error', rejectPromise)
      request.end(body)
    })
    const record = typeof result.body === 'object' && result.body !== null ? result.body as Record<string, unknown> : {}
    const ok = result.status < 400 && record.ok === true
    const error = typeof record.error === 'object' && record.error !== null ? record.error as Record<string, unknown> : undefined
    if (!ok && !(allowNotFound && result.status === 404)) {
      throw new Error(typeof error?.message === 'string' ? error.message : `control-plane HTTP ${String(result.status)}`)
    }
    return {
      status: result.status,
      ok,
      ...(record.value === undefined ? {} : { value: record.value }),
      ...(typeof error?.message === 'string' ? { errorMessage: error.message } : {}),
    }
  }
}

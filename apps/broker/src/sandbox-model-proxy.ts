/** Model-proxy sidecar naming, validation and token-file lifecycle for sandboxes. */

import { chmod, lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import type { SandboxSpec } from '@she/protocol'
import { BrokerError } from './errors.js'

export function modelProxyContainerName(sandboxName: string): string {
  return `she-${sandboxName}-model-proxy`
}

export function modelProxyTokenPath(root: string): string {
  return join(root, 'model-proxy', 'token')
}

/** Host Unix socket created by the sidecar to forward the agent HTTP API. */
export function modelProxyAgentSocketPath(root: string): string {
  return join(root, 'agent-runtime', 'agent.sock')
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

export function assertModelProxySpec(spec: SandboxSpec): void {
  const modelProxy = spec.modelProxy
  if (modelProxy === undefined) return
  if (spec.networkMode !== 'model-proxy') {
    throw new BrokerError('invalid_request', 'modelProxy provisioning requires networkMode=model-proxy')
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
  if (modelProxy.upstreamHeaders !== undefined) {
    const entries = Object.entries(modelProxy.upstreamHeaders)
    if (entries.length === 0 || entries.length > 16) {
      throw new BrokerError('invalid_request', 'modelProxy.upstreamHeaders must contain 1-16 headers')
    }
    for (const [name, value] of entries) {
      if (!/^[!#$%&'*+.^_`|~0-9a-z-]{1,128}$/i.test(name.trim())) {
        throw new BrokerError('invalid_request', `modelProxy.upstreamHeaders has an invalid name: ${name}`)
      }
      const normalized = name.trim().toLowerCase()
      if (['authorization', 'host', 'content-length', 'transfer-encoding', 'connection', 'cookie', 'set-cookie', 'te', 'trailer', 'upgrade'].includes(normalized)
        || normalized.startsWith('proxy-')) {
        throw new BrokerError('invalid_request', `modelProxy.upstreamHeaders must not override ${normalized}`)
      }
      if (typeof value !== 'string' || value.length === 0 || value.length > 1_024 || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new BrokerError('invalid_request', `modelProxy.upstreamHeaders value is invalid: ${name}`)
      }
    }
  }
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

/** Policy-enforcing sandbox broker service. */

import { createHash, randomUUID } from 'node:crypto'
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from 'node:path'
import type { SandboxProvider } from '@she/sandbox-sdk'
import type {
  ArtifactRef,
  SandboxEvent,
  SandboxExecRequest,
  SandboxExecResult,
  SandboxAgentImageCheckRequest,
  SandboxAgentImageCheckResult,
  SandboxAgentImageMetadataView,
  SandboxAgentImagePin,
  SandboxAgentRuntimePolicyPatch,
  SandboxApplySettingsRequest,
  SandboxApplySettingsResult,
  SandboxDataScrubRequest,
  SandboxDataScrubResult,
  SandboxDiagnosticCheckView,
  SandboxDiagnosticsView,
  SandboxMessageReceipt,
  SandboxMessageRequest,
  SandboxOutboxFileExportReceipt,
  SandboxOutboxFileExportRequest,
  SandboxOutboxFileTransferReceipt,
  SandboxOutboxFileTransferRequest,
  SandboxModelProxyAgentConfigView,
  SandboxModelProxyAssignmentRequest,
  SandboxModelProxyAuditEventView,
  SandboxModelProxyConversionRequest,
  SandboxModelProxyHealthView,
  SandboxModelProxySpec,
  SandboxNetworkMigrationRequest,
  SandboxNetworkMigrationResult,
  SandboxProviderHealth,
  SandboxRepairResultView,
  SandboxRecreateRequest,
  SandboxResources,
  SandboxImageInspectRequest,
  SandboxImageInspectResult,
  SandboxImagePullEvent,
  SandboxInboxFileReceipt,
  SandboxInboxFileRequest,
  SandboxLogView,
  SandboxSharedMount,
  SandboxSharedMountDetachRequest,
  SandboxSharedMountView,
  SandboxSharedResourceDeleteBlocker,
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
} from '@she/protocol'
import { BrokerError } from './errors.js'
import { assertSharedResourceId, resolveHostMounts, resolveSharedMounts as resolveSharedMountList, sharedResourceMountPath, type ResolvedHostMounts } from './host-mounts.js'
import { BrokerAuditLog, BrokerRegistryStore, type BrokerModelProxyRouteRecord, type BrokerRegistry, type BrokerSandboxRecord, type BrokerSharedResourceRecord } from './registry.js'
import type { DockerContainerSpec, DockerExtraMount, DockerImagePullResult, DockerInspectResult, DockerRuntime } from './docker-runtime.js'
import { relativeTo, sandboxPaths, safeJoin, assertSafeRelative, assertSandboxName } from './paths.js'
import type { ModelProxyCapabilityProvision, ModelProxyProvisioner } from './model-proxy-provisioner.js'
import { MODEL_PROXY_SOCKET_ID_LABEL, assertModelProxySocket, assertModelProxySpec, isCredentialProxyMode, modelProxyAgentSocketPath, modelProxyContainerName, modelProxyEndpoint, modelProxyEnvironment, modelProxyRouteEndpoint, modelProxyRoutesOf, modelProxyRoutesPath, modelProxySocketIdentity, modelProxyTokenPath, normalizeModelProxyRouteModels, normalizeModelProxySpec, removeModelProxyAgentSocket, removeModelProxyToken, writeModelProxyBinding, writeModelProxyRoutes, writeModelProxyToken } from './sandbox-model-proxy.js'
import { agentModelProxyConfigSignature, agentModelProxySessionSignature, cleanupAgentForModelProxy, configureAgentForModelProxy, snapshotAgentModelProxyConfig, type AgentModelProxyConfigInput } from './agent-model-proxy-config.js'

export interface BrokerModelProxyOptions {
  /** Host-side control-plane proxy Unix socket. It is mounted read-only into the sidecar. */
  readonly socketPath: string
  /** Prebuilt image containing /opt/she/model-proxy-bridge.mjs. */
  readonly sidecarImage: string
  /** Container-internal sidecar listen port. Defaults to 8080. */
  readonly sidecarPort?: number
  /** Optional local Node-capable image used to build the sidecar image when it is missing. */
  readonly sidecarBaseImage?: string
  /** Host path to sidecar/model-proxy-bridge.mjs for on-demand sidecar image builds. */
  readonly bridgePath?: string
  /**
   * Optional short host directory for Agent HTTP UDS fallback paths.
   * Required only when `<dataRoot>/<sandbox>/agent-runtime/agent.sock` exceeds
   * the platform Unix socket path limit.
   */
  readonly agentSocketRoot?: string
}

export interface BrokerServiceOptions {
  readonly dataRoot: string
  /** Broker-managed shared resource root. Defaults to `<dataRoot>/../shared`. */
  readonly sharedRoot?: string
  readonly registryPath: string
  readonly auditPath: string
  readonly docker: DockerRuntime
  readonly mainActorId: string
  readonly brokerVersion?: string
  readonly homeDir?: string
  readonly modelProxy?: BrokerModelProxyOptions
  /** Required when a sandbox spec carries automatic modelProxy provisioning intent. */
  readonly modelProxyProvisioner?: ModelProxyProvisioner
  readonly maxInboxFileBytes?: number
  readonly now?: () => number
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 8)
}

/** Keep only a display basename; the store still owns the final safe path. */
function safeInboxFileName(fileName: string, fallback: string): string {
  const base = fileName.replace(/\\/g, '/').split('/').pop()?.trim() ?? ''
  const cleaned = base
    .replace(/[\x00-\x1f<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120)
  return cleaned === '' ? fallback : cleaned
}

const MODEL_PROXY_AUDIT_TYPES = new Set([
  'sandbox.created',
  'sandbox.model_proxy_rotated',
  'sandbox.model_proxy_rotate_failed',
  'sandbox.model_proxy_credential_assigned',
  'sandbox.model_proxy_config_updated',
  'sandbox.model_proxy_token_repaired',
  'sandbox.model_proxy_sidecar_recreated',
  'sandbox.model_proxy_capability_reissued',
  'sandbox.model_proxy_capability_inspect_failed',
  'sandbox.model_proxy_capability_revoke_failed',
  'sandbox.model_proxy_detached',
  'sandbox.model_proxy_converted',
  'sandbox.model_proxy_convert_failed',
  'sandbox.model_proxy_convert_rollback_failed',
  'sandbox.container_recreated',
  'sandbox.container_recreate_failed',
  'sandbox.settings_applied',
  'sandbox.settings_apply_failed',
  'sandbox.network_migrated',
  'sandbox.network_migration_failed',
  'sandbox.network_migration_rollback_failed',
  'sandbox.rollback',
  'sandbox.rollback_failed',
])

const DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS = 30 * 24 * 60 * 60_000
const MODEL_PROXY_CAPABILITY_REFRESH_MIN_MS = 5 * 60_000
const MODEL_PROXY_CAPABILITY_REFRESH_MAX_MS = 60 * 60_000

function normalizeAgentImagePin(input: unknown): SandboxAgentImagePin | undefined {
  if (input === undefined || input === null) return undefined
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new BrokerError('invalid_request', 'agentImage must be an object')
  }
  const value = input as Record<string, unknown>
  const allowed = new Set(['expectedImageId', 'expectedImageDigest', 'expectedAgentId', 'expectedVersion', 'expectedAssetRevision', 'requireMetadata'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new BrokerError('invalid_request', `agentImage.${key} is not supported`)
  }
  const expectedImageId = value.expectedImageId === undefined ? undefined : String(value.expectedImageId).trim()
  const expectedImageDigest = value.expectedImageDigest === undefined ? undefined : String(value.expectedImageDigest).trim()
  const expectedAgentId = value.expectedAgentId === undefined ? undefined : String(value.expectedAgentId).trim()
  const expectedVersion = value.expectedVersion === undefined ? undefined : String(value.expectedVersion).trim()
  const expectedAssetRevision = value.expectedAssetRevision === undefined ? undefined : String(value.expectedAssetRevision).trim()
  const requireMetadata = value.requireMetadata === undefined ? undefined : value.requireMetadata
  if (expectedImageId !== undefined && !/^sha256:[a-f0-9]{64}$/.test(expectedImageId)) {
    throw new BrokerError('invalid_request', 'agentImage.expectedImageId must be a sha256:<64 lowercase hex> image ID')
  }
  if (expectedImageDigest !== undefined
    && !/^(?:[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,235}@)?sha256:[a-f0-9]{64}$/.test(expectedImageDigest)) {
    throw new BrokerError('invalid_request', 'agentImage.expectedImageDigest must be repo@sha256:<64 lowercase hex> or sha256:<64 lowercase hex>')
  }
  if (expectedAgentId !== undefined && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(expectedAgentId)) {
    throw new BrokerError('invalid_request', 'agentImage.expectedAgentId is invalid')
  }
  if (expectedVersion !== undefined && !/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(expectedVersion)) {
    throw new BrokerError('invalid_request', 'agentImage.expectedVersion is invalid')
  }
  if (expectedAssetRevision !== undefined && !/^[a-f0-9]{16,64}$/.test(expectedAssetRevision)) {
    throw new BrokerError('invalid_request', 'agentImage.expectedAssetRevision must be a 16-64 character lowercase hex digest')
  }
  if (requireMetadata !== undefined && typeof requireMetadata !== 'boolean') {
    throw new BrokerError('invalid_request', 'agentImage.requireMetadata must be a boolean')
  }
  if (expectedImageId === undefined && expectedImageDigest === undefined && expectedAgentId === undefined
    && expectedVersion === undefined && expectedAssetRevision === undefined && requireMetadata === undefined) {
    return undefined
  }
  return {
    ...(expectedImageId === undefined ? {} : { expectedImageId }),
    ...(expectedImageDigest === undefined ? {} : { expectedImageDigest }),
    ...(expectedAgentId === undefined ? {} : { expectedAgentId }),
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
    ...(expectedAssetRevision === undefined ? {} : { expectedAssetRevision }),
    ...(requireMetadata === undefined ? {} : { requireMetadata }),
  }
}

function normalizeSandboxResources(input: unknown): SandboxResources {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BrokerError('invalid_request', 'resources must be an object')
  }
  const record = input as Record<string, unknown>
  const allowed = new Set(['cpus', 'memoryMb', 'pids'])
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) throw new BrokerError('invalid_request', `resources.${key} is not supported`)
  }
  const cpus = record.cpus
  const memoryMb = record.memoryMb
  const pids = record.pids
  if (cpus !== undefined && (typeof cpus !== 'number' || !Number.isFinite(cpus) || cpus <= 0 || cpus > 2048)) {
    throw new BrokerError('invalid_request', 'resources.cpus must be a positive number no greater than 2048')
  }
  if (memoryMb !== undefined && (typeof memoryMb !== 'number' || !Number.isInteger(memoryMb) || memoryMb <= 0 || memoryMb > 1_048_576)) {
    throw new BrokerError('invalid_request', 'resources.memoryMb must be a positive integer no greater than 1048576')
  }
  if (pids !== undefined && (typeof pids !== 'number' || !Number.isInteger(pids) || pids <= 0 || pids > 4_194_304)) {
    throw new BrokerError('invalid_request', 'resources.pids must be a positive integer no greater than 4194304')
  }
  return {
    ...(cpus === undefined ? {} : { cpus }),
    ...(memoryMb === undefined ? {} : { memoryMb }),
    ...(pids === undefined ? {} : { pids }),
  }
}

function normalizeAgentRuntimePolicyPatch(input: unknown): SandboxAgentRuntimePolicyPatch {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BrokerError('invalid_request', 'agentRuntime must be an object')
  }
  const record = input as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'teamToolsPolicy') {
      throw new BrokerError('invalid_request', `agentRuntime.${key} cannot be changed by apply-settings`)
    }
  }
  const policy = record.teamToolsPolicy
  if (policy !== undefined && policy !== 'none' && policy !== 'worker' && policy !== 'coordinator') {
    throw new BrokerError('invalid_request', 'agentRuntime.teamToolsPolicy must be none, worker or coordinator')
  }
  return policy === undefined ? {} : { teamToolsPolicy: policy }
}

function specWithoutAgentImage(spec: SandboxSpec): SandboxSpec {
  const { agentImage: _ignored, ...rest } = spec
  return rest
}

function agentImageMetadataOf(input: {
  readonly imageId?: string
  readonly imageDigest?: string
  readonly labels?: Readonly<Record<string, string>>
}): SandboxAgentImageMetadataView {
  const labels = input.labels ?? {}
  const buildSchema = labels['she.agent.build-schema'] === undefined ? undefined : Number(labels['she.agent.build-schema'])
  return {
    ...(input.imageId === undefined ? {} : { imageId: input.imageId }),
    ...(input.imageDigest === undefined ? {} : { imageDigest: input.imageDigest }),
    ...(labels['she.agent.id'] === undefined ? {} : { agentId: labels['she.agent.id'] }),
    ...(labels['she.agent.version'] === undefined ? {} : { agentVersion: labels['she.agent.version'] }),
    ...(labels['she.agent.package'] === undefined ? {} : { packageName: labels['she.agent.package'] }),
    ...(labels['she.agent.binary'] === undefined ? {} : { binary: labels['she.agent.binary'] }),
    ...(labels['she.agent.runtime'] === undefined ? {} : { runtimeKind: labels['she.agent.runtime'] }),
    ...(labels['she.agent.model-proxy'] === undefined ? {} : { modelProxyMode: labels['she.agent.model-proxy'] }),
    ...(labels['she.agent.model-proxy-compatible'] === undefined
      ? {}
      : { modelProxyCompatible: labels['she.agent.model-proxy-compatible'] === 'true' }),
    ...(buildSchema === undefined || !Number.isSafeInteger(buildSchema) || buildSchema <= 0 ? {} : { buildSchema }),
    ...(labels['she.agent.base-image'] === undefined ? {} : { baseImage: labels['she.agent.base-image'] }),
    ...(labels['she.agent.install-prefix'] === undefined ? {} : { installPrefix: labels['she.agent.install-prefix'] }),
    ...(labels['she.agent.asset-revision'] === undefined || labels['she.agent.asset-revision'] === ''
      ? {}
      : { assetRevision: labels['she.agent.asset-revision'] }),
  }
}

function digestOnly(value: string): string {
  const separator = value.lastIndexOf('@')
  return separator >= 0 ? value.slice(separator + 1) : value
}

function unquoteYamlScalar(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"'))
    || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/** Read `sandbox-policy.additionalWritableRoots` from the DSH overlay text. */
function dshAdditionalWritableRoots(content: string): readonly string[] {
  const lines = content.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const inline = /^(\s*)additionalWritableRoots\s*:\s*(\[.*\])\s*(?:#.*)?$/.exec(line)
    if (inline !== null) {
      return [...inline[2]!.trim().slice(1, -1).split(',')]
        .map(unquoteYamlScalar)
        .filter(value => value !== '')
    }
    const start = /^(\s*)additionalWritableRoots\s*:\s*(?:#.*)?$/.exec(line)
    if (start === null) continue
    const keyIndent = start[1]!.length
    const roots: string[] = []
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const candidate = lines[cursor] ?? ''
      const trimmed = candidate.trim()
      if (trimmed === '' || trimmed.startsWith('#')) continue
      const indent = /^(\s*)/.exec(candidate)?.[1]?.length ?? 0
      if (indent <= keyIndent) break
      const item = /^\s*-\s*(.+?)\s*(?:#.*)?$/.exec(candidate)
      if (item === null) break
      const value = unquoteYamlScalar(item[1]!)
      if (value !== '') roots.push(value)
    }
    return roots
  }
  return []
}

function agentImagePinIssues(
  pin: SandboxAgentImagePin | undefined,
  metadata: SandboxAgentImageMetadataView | undefined,
): string[] {
  if (pin === undefined) return []
  const issues: string[] = []
  if (pin.requireMetadata === true && (metadata?.agentId === undefined || metadata.agentVersion === undefined)) {
    issues.push('image does not declare the required she.agent.id and she.agent.version labels')
  }
  if (pin.expectedImageId !== undefined) {
    if (metadata?.imageId === undefined) issues.push('image ID is unavailable')
    else if (metadata.imageId !== pin.expectedImageId) {
      issues.push(`image ID mismatch: expected ${pin.expectedImageId}, got ${metadata.imageId}`)
    }
  }
  if (pin.expectedImageDigest !== undefined) {
    if (metadata?.imageDigest === undefined) issues.push('repository image digest is unavailable')
    else if (digestOnly(metadata.imageDigest) !== digestOnly(pin.expectedImageDigest)) {
      issues.push(`image digest mismatch: expected ${pin.expectedImageDigest}, got ${metadata.imageDigest}`)
    }
  }
  if (pin.expectedAgentId !== undefined) {
    if (metadata?.agentId === undefined) issues.push('image does not declare she.agent.id')
    else if (metadata.agentId !== pin.expectedAgentId) {
      issues.push(`Agent recipe mismatch: expected ${pin.expectedAgentId}, got ${metadata.agentId}`)
    }
  }
  if (pin.expectedVersion !== undefined) {
    if (metadata?.agentVersion === undefined) issues.push('image does not declare she.agent.version')
    else if (metadata.agentVersion !== pin.expectedVersion) {
      issues.push(`Agent version mismatch: expected ${pin.expectedVersion}, got ${metadata.agentVersion}`)
    }
  }
  if (pin.expectedAssetRevision !== undefined) {
    if (metadata?.assetRevision === undefined) {
      issues.push('image does not declare she.agent.asset-revision; rebuild the runtime-worker image')
    } else if (metadata.assetRevision !== pin.expectedAssetRevision) {
      issues.push(`asset revision mismatch: expected ${pin.expectedAssetRevision}, got ${metadata.assetRevision}; rebuild the image instead of reusing the tag`)
    }
  }
  return issues
}

function modelProxyAuditViewOf(record: Readonly<Record<string, unknown>>): SandboxModelProxyAuditEventView | undefined {
  const type = typeof record.type === 'string' ? record.type : ''
  const sandboxName = typeof record.name === 'string' ? record.name : ''
  if (sandboxName === '' || !MODEL_PROXY_AUDIT_TYPES.has(type)) return undefined
  const at = typeof record.at === 'number' && Number.isFinite(record.at) ? record.at : Date.now()
  const capabilityId = typeof record.capabilityId === 'string'
    ? record.capabilityId
    : typeof record.modelProxyCapabilityId === 'string'
      ? record.modelProxyCapabilityId
      : undefined
  const provider = typeof record.provider === 'string' ? record.provider : undefined
  const credentialId = typeof record.credentialId === 'string' ? record.credentialId : undefined
  const detail = typeof record.error === 'string'
    ? record.error
    : typeof record.image === 'string'
      ? `image: ${record.image}`
      : typeof record.modelProxyAgentConfigStatus === 'string'
        ? `agent config: ${record.modelProxyAgentConfigStatus}`
        : undefined
  return {
    at,
    type,
    sandboxName,
    ...(capabilityId === undefined ? {} : { capabilityId }),
    ...(provider === undefined ? {} : { provider }),
    ...(credentialId === undefined ? {} : { credentialId }),
    ...(detail === undefined ? {} : { detail }),
  }
}

function assertMessageId(value: string): string {
  if (!/^msg-[a-zA-Z0-9._-]{1,100}$/.test(value)) {
    throw new BrokerError('invalid_request', 'invalid message id')
  }
  return value
}

function mapStatus(inspect: DockerInspectResult): SandboxView['status'] {
  switch (inspect.state) {
    case 'running': return 'running'
    case 'stopped': return 'stopped'
    case 'missing': return 'unknown'
    default: return 'failed'
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function pathIsSocket(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isSocket()
  } catch {
    return false
  }
}

interface TextFileSnapshot {
  readonly path: string
  readonly exists: boolean
  readonly text?: string
}

async function snapshotTextFile(path: string): Promise<TextFileSnapshot> {
  try {
    return { path, exists: true, text: await readFile(path, 'utf8') }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path, exists: false }
    throw error
  }
}

async function restoreTextFile(snapshot: TextFileSnapshot): Promise<void> {
  if (!snapshot.exists) {
    await rm(snapshot.path, { force: true })
    return
  }
  await mkdir(dirname(snapshot.path), { recursive: true, mode: 0o700 })
  await writeFile(snapshot.path, snapshot.text ?? '', { mode: 0o600 })
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined'
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const MODEL_PROXY_SPEC_FIELDS = new Set([
  'provider',
  'credentialId',
  'upstreamBaseUrl',
  'apiProtocols',
  'authMode',
  'allowedPathPrefixes',
  'allowedModels',
  'upstreamHeaders',
  'ttlMs',
  'maxRequests',
  'maxRequestBytes',
  'maxTotalTokens',
  'maxEstimatedCostUsd',
  'routes',
  'defaultRouteId',
  'defaultModelId',
  'autoConfigureAgent',
])

const MODEL_PROXY_ROUTE_FIELDS = new Set([
  'id',
  'provider',
  'credentialId',
  'upstreamBaseUrl',
  'apiProtocols',
  'authMode',
  'allowedPathPrefixes',
  'allowedModels',
  'models',
  'upstreamHeaders',
  'ttlMs',
  'maxRequests',
  'maxRequestBytes',
  'maxTotalTokens',
  'maxEstimatedCostUsd',
])

/**
 * Build the same route list the native config writers receive from a bridge
 * spec. The endpoint only matters for config-content signatures; provider-key
 * and model-set signatures ignore it.
 */
function modelProxyAgentConfigInput(
  sandboxName: string,
  spec: SandboxModelProxySpec | undefined,
  sidecarPort: number | undefined,
): AgentModelProxyConfigInput | undefined {
  if (spec === undefined) return undefined
  const routes = modelProxyRoutesOf(spec)
    .filter(route => (route.allowedModels?.length ?? 0) > 0)
    .map(route => ({
      id: route.id,
      provider: route.provider,
      upstreamBaseUrl: route.upstreamBaseUrl,
      endpoint: modelProxyRouteEndpoint(sandboxName, route.id, sidecarPort, route.upstreamBaseUrl),
      allowedModels: route.allowedModels ?? [],
      ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
      ...(route.models === undefined ? {} : { models: route.models }),
    }))
  return {
    homeRoot: '',
    agentKind: 'dsh',
    endpoint: modelProxyEndpoint(sandboxName, sidecarPort, spec.upstreamBaseUrl),
    upstreamBaseUrl: spec.upstreamBaseUrl,
    ...(spec.allowedModels === undefined ? {} : { allowedModels: spec.allowedModels }),
    ...(routes.length === 0 ? {} : { routes }),
    ...(spec.defaultRouteId === undefined ? {} : { defaultRouteId: spec.defaultRouteId }),
    ...(spec.defaultModelId === undefined ? {} : { defaultModelId: spec.defaultModelId }),
  }
}

function normalizeModelProxySetting(value: unknown): SandboxModelProxySpec {
  if (!isPlainObject(value)) {
    throw new BrokerError('invalid_request', 'settings.modelProxy must be an object')
  }
  for (const key of Object.keys(value)) {
    if (!MODEL_PROXY_SPEC_FIELDS.has(key)) {
      throw new BrokerError('invalid_request', `settings.modelProxy.${key} is not supported`)
    }
  }
  for (const key of ['provider', 'credentialId', 'upstreamBaseUrl'] as const) {
    if (typeof value[key] !== 'string' || value[key].trim() === '') {
      throw new BrokerError('invalid_request', `settings.modelProxy.${key} must be a non-empty string`)
    }
  }
  if (value.routes !== undefined) {
    if (!Array.isArray(value.routes) || value.routes.length === 0 || value.routes.length > 16) {
      throw new BrokerError('invalid_request', 'settings.modelProxy.routes must contain 1-16 entries')
    }
    for (const [index, candidate] of value.routes.entries()) {
      if (!isPlainObject(candidate)) {
        throw new BrokerError('invalid_request', `settings.modelProxy.routes[${String(index)}] must be an object`)
      }
      for (const key of Object.keys(candidate)) {
        if (!MODEL_PROXY_ROUTE_FIELDS.has(key)) {
          throw new BrokerError('invalid_request', `settings.modelProxy.routes[${String(index)}].${key} is not supported`)
        }
      }
      for (const key of ['id', 'provider', 'credentialId', 'upstreamBaseUrl'] as const) {
        if (typeof candidate[key] !== 'string' || candidate[key].trim() === '') {
          throw new BrokerError('invalid_request', `settings.modelProxy.routes[${String(index)}].${key} must be a non-empty string`)
        }
      }
      if (candidate.allowedModels !== undefined && !Array.isArray(candidate.allowedModels)) {
        throw new BrokerError('invalid_request', `settings.modelProxy.routes[${String(index)}].allowedModels must be an array`)
      }
      if (candidate.apiProtocols !== undefined && !Array.isArray(candidate.apiProtocols)) {
        throw new BrokerError('invalid_request', `settings.modelProxy.routes[${String(index)}].apiProtocols must be an array`)
      }
      if (candidate.allowedPathPrefixes !== undefined && !Array.isArray(candidate.allowedPathPrefixes)) {
        throw new BrokerError('invalid_request', `settings.modelProxy.routes[${String(index)}].allowedPathPrefixes must be an array`)
      }
      if (candidate.models !== undefined && !Array.isArray(candidate.models)) {
        throw new BrokerError('invalid_request', `settings.modelProxy.routes[${String(index)}].models must be an array`)
      }
      if (candidate.upstreamHeaders !== undefined && !isPlainObject(candidate.upstreamHeaders)) {
        throw new BrokerError('invalid_request', `settings.modelProxy.routes[${String(index)}].upstreamHeaders must be an object`)
      }
    }
  }
  if (value.allowedModels !== undefined && !Array.isArray(value.allowedModels)) {
    throw new BrokerError('invalid_request', 'settings.modelProxy.allowedModels must be an array')
  }
  if (value.apiProtocols !== undefined && !Array.isArray(value.apiProtocols)) {
    throw new BrokerError('invalid_request', 'settings.modelProxy.apiProtocols must be an array')
  }
  if (value.allowedPathPrefixes !== undefined && !Array.isArray(value.allowedPathPrefixes)) {
    throw new BrokerError('invalid_request', 'settings.modelProxy.allowedPathPrefixes must be an array')
  }
  if (value.upstreamHeaders !== undefined && !isPlainObject(value.upstreamHeaders)) {
    throw new BrokerError('invalid_request', 'settings.modelProxy.upstreamHeaders must be an object')
  }
  if (value.autoConfigureAgent !== undefined && typeof value.autoConfigureAgent !== 'boolean') {
    throw new BrokerError('invalid_request', 'settings.modelProxy.autoConfigureAgent must be a boolean')
  }
  return normalizeModelProxySpec(value as unknown as SandboxModelProxySpec)
}

interface PreparedModelProxySettingsUpdate {
  readonly routeCountBefore: number
  readonly routeCountAfter: number
  readonly agentConfigStatus?: SandboxModelProxyAgentConfigView['status']
  commit(): Promise<void>
  rollback(): Promise<readonly string[]>
}

function assertCommand(command: readonly string[] | undefined): readonly string[] | undefined {
  if (command === undefined) return undefined
  if (command.length > 32) throw new BrokerError('invalid_request', 'command has too many arguments')
  let total = 0
  for (const arg of command) {
    if (typeof arg !== 'string' || arg.includes('\u0000')) {
      throw new BrokerError('invalid_request', 'command arguments must be strings without NUL bytes')
    }
    total += Buffer.byteLength(arg)
  }
  if (total > 16 * 1024) throw new BrokerError('invalid_request', 'command is too large')
  return [...command]
}

function assertExecRequest(request: SandboxExecRequest): { readonly command: readonly string[]; readonly cwd: string; readonly timeoutMs: number; readonly stdin?: string } {
  if (!Array.isArray(request.command) || request.command.length === 0) {
    throw new BrokerError('invalid_request', 'exec command must contain at least one argument')
  }
  const command = assertCommand(request.command)
  if (command === undefined || command.length === 0) throw new BrokerError('invalid_request', 'exec command must not be empty')
  const cwd = request.cwd ?? '/workspace'
  if (typeof cwd !== 'string' || !cwd.startsWith('/') || cwd.includes('\u0000')) {
    throw new BrokerError('invalid_request', 'exec cwd must be an absolute container path')
  }
  const normalized = cwd.replace(/\/+/g, '/').replace(/\/$/, '') || '/'
  if (normalized.split('/').includes('..')) throw new BrokerError('invalid_request', 'exec cwd must not contain ..')
  const allowedRoots = ['/workspace', '/home/agent', '/cache', '/tmp', '/outbox', '/legacy', '/shared']
  if (!allowedRoots.some(root => normalized === root || normalized.startsWith(`${root}/`))) {
    throw new BrokerError('invalid_request', `exec cwd must be under one of: ${allowedRoots.join(', ')}`)
  }
  const timeoutMs = Number(request.timeoutMs ?? 30_000)
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 300_000) {
    throw new BrokerError('invalid_request', 'exec timeoutMs must be between 1000 and 300000')
  }
  let stdin: string | undefined
  if (request.stdin !== undefined) {
    if (typeof request.stdin !== 'string') throw new BrokerError('invalid_request', 'exec stdin must be a string')
    if (Buffer.byteLength(request.stdin) > 1024 * 1024) throw new BrokerError('invalid_request', 'exec stdin exceeds 1 MiB')
    stdin = request.stdin
  }
  return { command, cwd: normalized, timeoutMs, ...(stdin === undefined ? {} : { stdin }) }
}


async function resetSandboxDirectory(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true })
  await mkdir(path, { recursive: true, mode: 0o700 })
}

/**
 * SandboxBrokerService is the only component allowed to call the Docker
 * runtime. It owns the registry, fixed sandbox path template, lifecycle policy
 * and inbox/outbox routing.
 */
/**
 * Agent identity used by the control plane is `sandbox:<name>:<runtimeKind>`,
 * while SandboxSpec.agentId may still hold the recipe/legacy key. Shared
 * resource ownership must accept either spelling so control-plane-created
 * personal shared folders can be mounted read-write without changing schema.
 */
function sandboxAgentIdCandidates(spec: SandboxSpec): readonly string[] {
  const ids = new Set<string>()
  if (typeof spec.agentId === 'string' && spec.agentId.trim() !== '') ids.add(spec.agentId.trim())
  if (spec.agentRuntime !== undefined && typeof spec.agentRuntime.kind === 'string' && spec.agentRuntime.kind.trim() !== '') {
    ids.add(`sandbox:${spec.name}:${spec.agentRuntime.kind.trim()}`)
  }
  return [...ids]
}

function sandboxControlPlaneAgentId(sandbox: BrokerSandboxRecord): string {
  const runtimeKind = sandbox.spec.agentRuntime?.kind?.trim()
  return runtimeKind === undefined || runtimeKind === ''
    ? sandbox.agentId
    : `sandbox:${sandbox.name}:${runtimeKind}`
}

export class SandboxBrokerService implements SandboxProvider {
  private readonly now: () => number
  private readonly store: BrokerRegistryStore
  private readonly audit: BrokerAuditLog
  private registry: BrokerRegistry

  private readonly maxInboxFileBytes: number
  private readonly sharedRoot: string

  constructor(private readonly options: BrokerServiceOptions) {
    this.now = options.now ?? (() => Date.now())
    this.maxInboxFileBytes = options.maxInboxFileBytes ?? 10 * 1024 * 1024
    this.sharedRoot = resolve(options.sharedRoot ?? join(dirname(options.dataRoot), 'shared'))
    this.store = new BrokerRegistryStore(options.registryPath)
    this.audit = new BrokerAuditLog(options.auditPath)
    this.registry = { schema: 1, mainActorId: options.mainActorId, sandboxes: [], updatedAt: this.now() }
  }

  async init(): Promise<void> {
    this.registry = await this.store.load(this.options.mainActorId, this.now())
  }

  get registryView(): BrokerRegistry {
    return this.registry
  }

  /** Explicit image pull used by the PWA to show progress before sandbox create. */
  async pullImage(image: string, onEvent?: (event: SandboxImagePullEvent) => void): Promise<DockerImagePullResult> {
    const text = String(image ?? '').trim()
    if (text === '') throw new BrokerError('invalid_request', 'image must not be empty')
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,299}$/.test(text)) throw new BrokerError('invalid_request', 'image name is invalid')
    return await this.options.docker.pull(text, onEvent)
  }

  /**
   * Read-only image identity inspection for the PWA recreate/upgrade wizard.
   * Returns the immutable local image ID, repository digest and non-secret
   * SHE Agent labels without starting a probe container or mutating anything.
   */
  async inspectImage(input: SandboxImageInspectRequest): Promise<SandboxImageInspectResult> {
    const image = String(input?.image ?? '').trim()
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,299}$/.test(image)) {
      throw new BrokerError('invalid_request', 'image name is invalid')
    }
    const checkedAt = this.now()
    const inspected = await this.options.docker.inspectImage(image)
    if (inspected === undefined) {
      return {
        image,
        available: false,
        detail: 'image is not available locally; pull or build it before inspecting its identity',
        checkedAt,
      }
    }
    const metadata = agentImageMetadataOf({
      imageId: inspected.imageId,
      ...(inspected.repoDigests.length === 0 ? {} : { imageDigest: inspected.repoDigests[0] }),
      labels: inspected.labels,
    })
    return { image, available: true, metadata, checkedAt }
  }

  /** Validates that a local image contains the expected agent binary without starting the agent network. */
  async checkAgentImage(input: SandboxAgentImageCheckRequest): Promise<SandboxAgentImageCheckResult> {
    const image = String(input.image ?? '').trim()
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,299}$/.test(image)) {
      throw new BrokerError('invalid_request', 'image name is invalid')
    }
    const binary = String(input.binary ?? '').trim()
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(binary)) {
      throw new BrokerError('invalid_request', 'agent binary name is invalid')
    }
    const pin = normalizeAgentImagePin({
      ...(input.expectedImageId === undefined ? {} : { expectedImageId: input.expectedImageId }),
      ...(input.expectedImageDigest === undefined ? {} : { expectedImageDigest: input.expectedImageDigest }),
      ...(input.expectedAgentId === undefined ? {} : { expectedAgentId: input.expectedAgentId }),
      ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
      ...(input.expectedAssetRevision === undefined ? {} : { expectedAssetRevision: input.expectedAssetRevision }),
      ...(input.requireMetadata === undefined ? {} : { requireMetadata: input.requireMetadata }),
    })
    if (!(await this.options.docker.hasImage(image))) {
      return {
        image,
        binary,
        available: false,
        compatible: false,
        issues: [],
        detail: 'image is not available locally; pull it before checking the agent binary',
        checkedAt: this.now(),
      }
    }
    const result = await this.options.docker.checkImageBinary(image, binary)
    const metadata = agentImageMetadataOf({
      ...(result.imageId === undefined ? {} : { imageId: result.imageId }),
      ...(result.imageDigest === undefined ? {} : { imageDigest: result.imageDigest }),
      ...(result.labels === undefined ? {} : { labels: result.labels }),
    })
    const issues = agentImagePinIssues(pin, metadata)
    return {
      image,
      binary,
      available: result.available,
      compatible: result.available && issues.length === 0,
      issues,
      ...(result.detail === undefined ? {} : { detail: result.detail }),
      ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
      checkedAt: this.now(),
    }
  }

  /** Read-only lifecycle diagnostics for container, network, sidecar and token drift. */
  async diagnostics(name: string): Promise<SandboxDiagnosticsView> {
    const record = this.requireRecord(name)
    const checks: SandboxDiagnosticCheckView[] = []
    const main = await this.options.docker.inspect(record.containerName)
    checks.push({
      id: 'container',
      label: 'Sandbox container',
      status: main.state === 'running' ? 'ok' : main.state === 'missing' || main.state === 'unknown' ? 'fail' : 'warn',
      detail: main.state === 'running'
        ? 'container is running'
        : main.state === 'stopped'
          ? `container is stopped${main.exitCode === undefined ? '' : ` (exit ${String(main.exitCode)})`}`
          : `container state is ${main.state}${main.detail === undefined ? '' : `: ${main.detail}`}`,
      repairable: main.state === 'stopped',
    })
    const imageAvailable = await this.options.docker.hasImage(record.image)
    checks.push({
      id: 'image',
      label: 'Sandbox image',
      status: imageAvailable ? 'ok' : 'fail',
      detail: imageAvailable ? `image ${record.image} is local` : `image ${record.image} is not available locally`,
      repairable: false,
    })
    const homeAvailable = await pathExists(record.paths.home)
    checks.push({
      id: 'home',
      label: 'Persistent home',
      status: homeAvailable ? 'ok' : 'fail',
      detail: homeAvailable ? record.paths.home : `missing persistent home: ${record.paths.home}`,
      repairable: false,
    })

    if (record.spec.agentRuntime !== undefined) {
      const mode = record.spec.agentRuntime.mode ?? 'http'
      if (mode === 'http') {
        if (record.spec.networkMode === 'model-proxy') {
          const sidecar = await this.options.docker.inspect(modelProxyContainerName(record.name))
          const agentSocketPath = modelProxyAgentSocketPath(record.paths.root, this.options.modelProxy?.agentSocketRoot)
          const socketReady = await pathIsSocket(agentSocketPath)
          checks.push({
            id: 'agent-runtime',
            label: 'Agent HTTP tunnel',
            status: main.state !== 'running' ? 'warn' : sidecar.state === 'running' && socketReady ? 'ok' : 'fail',
            detail: main.state !== 'running'
              ? 'sandbox container is not running'
              : sidecar.state !== 'running'
                ? `Agent tunnel sidecar is ${sidecar.state}`
                : socketReady
                  ? `internal Agent port ${String(record.spec.agentRuntime.containerPort)} is exposed through ${agentSocketPath}`
                  : 'Agent tunnel socket is missing; repair can recreate the sidecar with the current bridge image',
            repairable: main.state === 'running' && sidecar.state !== 'unknown',
          })
        } else {
          const port = record.spec.agentRuntime.containerPort
          const hostPort = port === undefined ? undefined : main.publishedPorts?.[`${String(port)}/tcp`]
          checks.push({
            id: 'agent-runtime',
            label: 'Agent runtime port',
            status: main.state !== 'running' ? 'warn' : hostPort === undefined ? 'fail' : 'ok',
            detail: main.state !== 'running'
              ? 'sandbox container is not running'
              : hostPort === undefined
                ? `HTTP Agent port ${String(port ?? '?')} is not published on 127.0.0.1; use “用当前镜像重建容器”`
                : `published on 127.0.0.1:${String(hostPort)}`,
            repairable: false,
          })
        }
      } else {
        checks.push({
          id: 'agent-runtime',
          label: 'Agent command runtime',
          status: main.state === 'running' ? 'ok' : 'warn',
          detail: main.state === 'running' ? 'command runtime uses broker exec; no host port required' : 'sandbox container is not running',
          repairable: false,
        })
      }
    }

    if (isCredentialProxyMode(record.spec.networkMode)) {
      const network = await this.options.docker.networkExists(record.networkName)
      checks.push({
        id: 'network',
        label: 'Internal network',
        status: network ? 'ok' : 'fail',
        detail: network ? record.networkName : `internal network is missing: ${record.networkName}`,
        repairable: false,
      })
      const sidecar = await this.options.docker.inspect(modelProxyContainerName(record.name))
      const expectedSidecarImage = this.options.modelProxy?.sidecarImage.trim()
      const sidecarImageDrift = sidecar.state !== 'missing'
        && sidecar.image !== undefined
        && expectedSidecarImage !== undefined
        && expectedSidecarImage !== ''
        && sidecar.image !== expectedSidecarImage
      const expectedSidecarSocketId = this.options.modelProxy === undefined
        ? undefined
        : await modelProxySocketIdentity(this.options.modelProxy.socketPath)
      const sidecarSocketDrift = sidecar.state !== 'missing'
        && expectedSidecarSocketId !== undefined
        && sidecar.labels?.[MODEL_PROXY_SOCKET_ID_LABEL] !== expectedSidecarSocketId
      const sidecarDrift = sidecarImageDrift || sidecarSocketDrift
      checks.push({
        id: 'sidecar',
        label: 'Model proxy sidecar',
        status: sidecar.state !== 'running' || sidecarDrift
          ? sidecar.state === 'missing' || sidecarDrift ? 'fail' : 'warn'
          : 'ok',
        detail: sidecarImageDrift
          ? `sidecar image ${sidecar.image ?? 'unknown'} does not match ${expectedSidecarImage}; repair recreates it`
          : sidecarSocketDrift
            ? 'sidecar is bound to a previous host model-proxy socket; repair recreates it'
            : sidecar.state === 'running' ? 'sidecar is running' : `sidecar state is ${sidecar.state}`,
        repairable: network && record.modelProxyCapabilityId !== undefined && sidecar.state !== 'unknown',
      })
      if (record.spec.modelProxy === undefined) {
        checks.push({
          id: 'capability',
          label: 'Proxy capability',
          status: 'warn',
          detail: 'model-proxy sandbox has no automatic capability template',
          repairable: false,
        })
      } else if (record.modelProxyCapabilityId === undefined) {
        checks.push({
          id: 'capability',
          label: 'Proxy capability',
          status: 'warn',
          detail: 'detached: assign an API key in Model Access to reprovision',
          repairable: false,
        })
      } else {
        const now = this.now()
        const ttlMs = record.spec.modelProxy?.ttlMs ?? DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS
        const refreshWindowMs = Math.min(
          MODEL_PROXY_CAPABILITY_REFRESH_MAX_MS,
          Math.max(MODEL_PROXY_CAPABILITY_REFRESH_MIN_MS, Math.floor(ttlMs / 10)),
        )
        const expiresAt = record.modelProxyCapabilityExpiresAt
        const capabilityStatus = expiresAt === undefined
          ? 'warn'
          : expiresAt <= now
            ? 'fail'
            : expiresAt <= now + refreshWindowMs ? 'warn' : 'ok'
        checks.push({
          id: 'capability',
          label: 'Proxy capability',
          status: capabilityStatus,
          detail: [
            record.modelProxyCapabilityId,
            expiresAt === undefined
              ? 'expiry not recorded; repair/health will inspect and renew'
              : `expires ${new Date(expiresAt).toISOString()}`,
          ].join(' · '),
          repairable: this.options.modelProxyProvisioner !== undefined,
        })
        const tokenExists = await pathExists(modelProxyTokenPath(record.paths.root))
        checks.push({
          id: 'capability-token',
          label: 'Sidecar capability token',
          status: tokenExists ? 'ok' : 'fail',
          detail: tokenExists ? 'token file is readable by the sidecar mount' : 'token file is missing; start repair can rotate it',
          repairable: this.options.modelProxyProvisioner !== undefined,
        })
      }
    }
    if (record.spec.agentImage?.expectedAssetRevision !== undefined) {
      const actualRevision = imageAvailable
        ? (await this.options.docker.inspectImage(record.image))?.labels?.['she.agent.asset-revision']
        : undefined
      const expectedRevision = record.spec.agentImage.expectedAssetRevision
      checks.push({
        id: 'image-asset-revision',
        label: 'Worker image asset revision',
        status: actualRevision === expectedRevision ? 'ok' : 'fail',
        detail: actualRevision === undefined
          ? 'image does not declare she.agent.asset-revision; rebuild the runtime-worker image'
          : actualRevision === expectedRevision
            ? actualRevision
            : `image asset revision ${actualRevision} does not match expected ${expectedRevision}; rebuild and recreate the sandbox`,
        repairable: false,
      })
    }

    if (record.spec.agentRuntime?.kind === 'dsh') {
      if (main.state !== 'running') {
        checks.push({
          id: 'dsh-writable-roots',
          label: 'DSH writable roots (/shared, /outbox)',
          status: 'warn',
          detail: 'sandbox container is not running; start or recreate it before probing DSH writable roots',
          repairable: main.state === 'stopped',
        })
      } else {
        const overlay = await this.options.docker.exec(record.containerName, {
          command: [
            'sh',
            '-lc',
            'p="${SHE_DSH_REQUIRED_PATCH:-/opt/she/dsh-acp/acp-outbox.cordis.patch.yml}"; printf "%s\\n" "$p"; cat "$p"',
          ],
          cwd: '/tmp',
          timeoutMs: 10_000,
        }).catch(() => undefined)
        if (overlay === undefined || overlay.exitCode !== 0) {
          checks.push({
            id: 'dsh-writable-roots',
            label: 'DSH writable roots (/shared, /outbox)',
            status: 'fail',
            detail: 'cannot read the required DSH overlay inside the sandbox; rebuild the runtime-worker image and recreate the sandbox',
            repairable: false,
          })
        } else {
          const [overlayPath = '/opt/she/dsh-acp/acp-outbox.cordis.patch.yml', ...rest] = overlay.stdout.split(/\r?\n/)
          const roots = dshAdditionalWritableRoots(rest.join('\n'))
          const missing = ['/shared', '/outbox'].filter(root => !roots.includes(root))
          checks.push({
            id: 'dsh-writable-roots',
            label: 'DSH writable roots (/shared, /outbox)',
            status: missing.length === 0 ? 'ok' : 'fail',
            detail: missing.length === 0
              ? `${overlayPath} grants ${roots.join(', ')}`
              : `${overlayPath} is missing ${missing.join(', ')} in additionalWritableRoots; rebuild the runtime-worker image and recreate the sandbox`,
            repairable: false,
          })
        }
      }
    }

    const sharedMounts = record.spec.sharedMounts ?? []
    if (sharedMounts.length > 0) {
      if (main.state !== 'running') {
        checks.push({
          id: 'shared-write-probe',
          label: 'Shared directory write permissions',
          status: 'warn',
          detail: 'sandbox container is not running; start it before probing shared mounts',
          repairable: main.state === 'stopped',
        })
      } else {
        const issues: string[] = []
        let rwChecked = 0
        let roChecked = 0
        for (const mount of sharedMounts) {
          const path = `${sharedResourceMountPath(mount.resourceId)}/.she-write-probe`
          const readOnly = mount.readOnly !== false
          if (readOnly) {
            roChecked += 1
            const probe = await this.options.docker.exec(record.containerName, {
              command: [
                'sh',
                '-lc',
                `p=${path}; if ( : > "$p" ) 2>/dev/null; then rm -f "$p"; exit 1; else exit 0; fi`,
              ],
              cwd: '/tmp',
              timeoutMs: 10_000,
            }).catch(() => undefined)
            if (probe === undefined || probe.exitCode !== 0) {
              issues.push(`ro mount ${mount.resourceId} accepted a write`)
            }
          } else {
            rwChecked += 1
            const probe = await this.options.docker.exec(record.containerName, {
              command: ['sh', '-lc', `p=${path}; trap 'rm -f "$p"' EXIT; : > "$p"`],
              cwd: '/tmp',
              timeoutMs: 10_000,
            }).catch(() => undefined)
            if (probe === undefined || probe.exitCode !== 0) {
              issues.push(`rw mount ${mount.resourceId} is not writable (DSH overlay or Docker mount policy)`)
            }
          }
        }
        checks.push({
          id: 'shared-write-probe',
          label: 'Shared directory write permissions',
          status: issues.length === 0 ? 'ok' : 'fail',
          detail: issues.length === 0
            ? `rw writable: ${String(rwChecked)}; ro write-blocked: ${String(roChecked)}`
            : issues.join('; '),
          repairable: false,
        })
      }
    }

    return {
      name,
      checkedAt: this.now(),
      ok: checks.every(check => check.status !== 'fail'),
      checks,
    }
  }

  /** Repair safe, reversible lifecycle drift without deleting sandbox data. */
  async repair(name: string): Promise<SandboxRepairResultView> {
    const before = await this.diagnostics(name)
    let record = this.requireRecord(name)
    const actions: string[] = []
    if (isCredentialProxyMode(record.spec.networkMode)) {
      const network = await this.options.docker.networkExists(record.networkName)
      if (!network) throw new BrokerError('unavailable', `internal network is missing; recreate sandbox ${name}`)
      const previousCapabilityId = record.modelProxyCapabilityId
      record = await this.ensureModelProxyCapability(record, 'sandbox-repair')
      if (record.modelProxyCapabilityId !== previousCapabilityId) actions.push('reissued expired model-proxy capability')
      const credentialFileMissing = record.modelProxyRoutes !== undefined
        ? !(await pathExists(modelProxyRoutesPath(record.paths.root)))
        : !(await pathExists(modelProxyTokenPath(record.paths.root)))
      if (record.spec.modelProxy !== undefined
        && record.modelProxyCapabilityId !== undefined
        && credentialFileMissing) {
        await this.ensureModelProxyTokenFile(record)
        actions.push('rotated capability and restored sidecar token')
      }
      const sidecarAction = await this.reconcileModelProxySidecar(record, 'sandbox-repair')
      if (sidecarAction !== undefined) actions.push(sidecarAction)
    }
    const main = await this.options.docker.inspect(record.containerName)
    if (main.state === 'missing' || main.state === 'unknown') {
      throw new BrokerError('unavailable', `sandbox container is ${main.state}; recreate sandbox ${name}`)
    }
    if (main.state === 'stopped') {
      await this.options.docker.start(record.containerName)
      actions.push('started stopped sandbox container')
    }
    if (actions.length > 0) await this.audit.append('sandbox.repaired', { name, actions }, this.now())
    const sandbox = await this.viewOf(record)
    const after = await this.diagnostics(name)
    return { before, after, actions, sandbox }
  }

  /** Returns bounded container logs for an explicit local diagnostic request. */
  async logs(name: string, tail = 200): Promise<SandboxLogView> {
    const record = this.requireRecord(name)
    const safeTail = Number.isSafeInteger(tail) && tail > 0 ? Math.min(tail, 1_000) : 200
    const result = await this.options.docker.logs(record.containerName, safeTail)
    return {
      name,
      lines: result.lines,
      truncated: result.truncated,
      collectedAt: this.now(),
    }
  }

  async health(): Promise<SandboxProviderHealth> {
    const health = await this.options.docker.health()
    return {
      providerId: 'she-broker',
      ok: health.ok,
      ...(health.version === undefined ? {} : { detail: `docker ${health.version}` }),
      checkedAt: this.now(),
    }
  }

  private sharedResourceRecords(): readonly BrokerSharedResourceRecord[] {
    return this.registry.sharedResources ?? []
  }

  private requireSharedResource(id: string): BrokerSharedResourceRecord {
    const normalized = assertSharedResourceId(id)
    const record = this.sharedResourceRecords().find(item => item.id === normalized)
    if (record === undefined) throw new BrokerError('not_found', `shared resource not found: ${normalized}`)
    return record
  }

  private sharedResourceView(record: BrokerSharedResourceRecord): SandboxSharedResourceView {
    const mounts = this.registry.sandboxes.flatMap(sandbox => {
      const mount = sandbox.spec.sharedMounts?.find(item => item.resourceId === record.id)
      if (mount === undefined) return []
      return [{ sandboxName: sandbox.name, agentId: sandboxControlPlaneAgentId(sandbox), readOnly: mount.readOnly !== false }]
    })
    return {
      id: record.id,
      name: record.name,
      ...(record.ownerAgentId === undefined ? {} : { ownerAgentId: record.ownerAgentId }),
      mountPath: sharedResourceMountPath(record.id),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
      mounts,
    }
  }

  private normalizeSharedMounts(
    mounts: readonly SandboxSharedMount[] | undefined,
  ): readonly SandboxSharedMount[] | undefined {
    if (mounts === undefined) return undefined
    if (!Array.isArray(mounts)) throw new BrokerError('invalid_request', 'sharedMounts must be an array')
    if (mounts.length > 16) throw new BrokerError('invalid_request', 'too many shared mounts')
    const seen = new Set<string>()
    return mounts.map(item => {
      if (item === null || typeof item !== 'object') {
        throw new BrokerError('invalid_request', 'shared mount entry is invalid')
      }
      const resourceId = assertSharedResourceId(String(item.resourceId ?? ''))
      if (seen.has(resourceId)) throw new BrokerError('invalid_request', `duplicate shared mount: ${resourceId}`)
      seen.add(resourceId)
      if (item.readOnly !== undefined && typeof item.readOnly !== 'boolean') {
        throw new BrokerError('invalid_request', 'shared mount readOnly must be a boolean')
      }
      return { resourceId, readOnly: item.readOnly !== false }
    })
  }

  private assertSharedMountPolicy(spec: SandboxSpec, currentSandboxName?: string): void {
    for (const mount of spec.sharedMounts ?? []) {
      const resource = this.requireSharedResource(mount.resourceId)
      if (mount.readOnly === false) {
        const candidates = sandboxAgentIdCandidates(spec)
        if (resource.ownerAgentId !== undefined && !candidates.includes(resource.ownerAgentId)) {
          throw new BrokerError(
            'forbidden',
            `shared resource ${resource.id} is owned by agent ${resource.ownerAgentId}; ${spec.agentId} may only mount it read-only`,
          )
        }
        const otherWriter = this.registry.sandboxes.find(sandbox =>
          sandbox.name !== currentSandboxName
          && sandbox.spec.sharedMounts?.some(item => item.resourceId === mount.resourceId && item.readOnly === false))
        if (otherWriter !== undefined) {
          throw new BrokerError(
            'conflict',
            `shared resource ${resource.id} already has a read-write mount in sandbox ${otherWriter.name}`,
          )
        }
      }
    }
  }

  private async resolveSandboxMounts(spec: SandboxSpec, scratch: string): Promise<ResolvedHostMounts> {
    const hostMounts = await resolveHostMounts(spec.hostMounts, scratch, this.options.homeDir ?? homedir())
    const sharedMounts = await resolveSharedMountList(spec.sharedMounts, this.sharedResourceRecords(), this.sharedRoot)
    return {
      ...hostMounts,
      extraMounts: [...hostMounts.extraMounts, ...sharedMounts],
    }
  }

  async listSharedResources(): Promise<readonly SandboxSharedResourceView[]> {
    return this.sharedResourceRecords().map(record => this.sharedResourceView(record))
  }

  async inspectSharedResource(id: string): Promise<SandboxSharedResourceView | undefined> {
    const normalized = assertSharedResourceId(id)
    const record = this.sharedResourceRecords().find(item => item.id === normalized)
    return record === undefined ? undefined : this.sharedResourceView(record)
  }

  private async sharedResourceDeleteBlockers(
    resourceId: string,
  ): Promise<readonly SandboxSharedResourceDeleteBlocker[]> {
    const mounted = this.registry.sandboxes.filter(sandbox =>
      sandbox.spec.sharedMounts?.some(item => item.resourceId === resourceId))
    return await Promise.all(mounted.map(async sandbox => {
      const mount = sandbox.spec.sharedMounts!.find(item => item.resourceId === resourceId)!
      const readOnly = mount.readOnly !== false
      const inspect = sandbox.pendingRecreate
        ? { state: 'missing' as const }
        : await this.options.docker.inspect(sandbox.containerName)
      const sandboxStatus = sandbox.pendingRecreate ? 'pending' as const : mapStatus(inspect)
      const requiresStop = sandboxStatus === 'running'
      const canPolicyDetach = sandboxStatus !== 'running'
      const suggestedAction: SandboxSharedResourceDeleteBlocker['suggestedAction'] = sandboxStatus === 'running'
        ? 'stop_then_detach'
        : sandboxStatus === 'stopped' || sandboxStatus === 'pending'
          ? 'policy_detach'
          : 'unbind'
      const detail = sandboxStatus === 'running'
        ? 'sandbox is running; stop it (respecting active work), then policy-detach this mount'
        : sandboxStatus === 'pending'
          ? 'sandbox is waiting for recreate; its policy mount can be detached immediately'
          : sandboxStatus === 'stopped'
            ? 'sandbox is stopped; policy-detach removes the old container and marks pendingRecreate'
            : `sandbox state is ${sandboxStatus}; detach the mount before deleting the resource`
      return {
        sandboxName: sandbox.name,
        // Downstream consumers (shared-workspace detachPolicy, busy probes and
        // PWA labels) resolve this through AgentRuntimeManager, which keys the
        // sandbox agent as `sandbox:<name>:<runtimeKind>`. Do not leak the
        // legacy recipe id (e.g. `codex-acp`) here.
        agentId: sandboxControlPlaneAgentId(sandbox),
        readOnly,
        sandboxStatus,
        canPolicyDetach,
        requiresStop,
        pendingRecreate: sandbox.pendingRecreate === true,
        suggestedAction,
        detail,
      }
    }))
  }

  async inspectSharedResourceDeletion(id: string): Promise<SandboxSharedResourceDeletionView> {
    const normalized = assertSharedResourceId(id)
    this.requireSharedResource(normalized)
    const blockers = await this.sharedResourceDeleteBlockers(normalized)
    return {
      resourceId: normalized,
      deletable: blockers.length === 0,
      blockers,
    }
  }

  /**
   * Policy-only shared-mount detach for a stopped sandbox.
   *
   * Removes the selected policy mounts, deletes the old container so it can
   * no longer keep physical bind mounts alive, preserves the sandbox record
   * and all persistent data, and marks `pendingRecreate` so `start()` refuses
   * to launch a stale container.
   */
  async detachSharedMountsPolicyOnly(
    name: string,
    input: SandboxSharedMountDetachRequest = {},
  ): Promise<SandboxView> {
    const normalizedName = assertSandboxName(name)
    const record = this.requireRecord(normalizedName)
    if (input === null || typeof input !== 'object') {
      throw new BrokerError('invalid_request', 'shared mount detach input is required')
    }
    if (input.all !== undefined && typeof input.all !== 'boolean') {
      throw new BrokerError('invalid_request', 'all must be a boolean')
    }
    if (input.resourceIds !== undefined && !Array.isArray(input.resourceIds)) {
      throw new BrokerError('invalid_request', 'resourceIds must be an array')
    }
    if (input.reason !== undefined && typeof input.reason !== 'string') {
      throw new BrokerError('invalid_request', 'reason must be a string')
    }
    const all = input.all === true
    if (!all && (input.resourceIds === undefined || input.resourceIds.length === 0)) {
      throw new BrokerError('invalid_request', 'resourceIds or all=true is required')
    }
    const currentMounts = record.spec.sharedMounts ?? []
    const requestedIds = all
      ? currentMounts.map(mount => mount.resourceId)
      : [...new Set(input.resourceIds!.map(value => assertSharedResourceId(String(value))))]
    if (requestedIds.length === 0) return await this.viewOf(record)
    const target = new Set(requestedIds)
    const removed = currentMounts.filter(mount => target.has(mount.resourceId)).map(mount => mount.resourceId)
    if (removed.length === 0) return await this.viewOf(record)
    const remaining = currentMounts.filter(mount => !target.has(mount.resourceId))
    const inspect = await this.options.docker.inspect(record.containerName)
    if (inspect.state === 'running') {
      throw new BrokerError(
        'conflict',
        `stop sandbox before policy-only shared-mount detach: ${normalizedName}`,
        {
          sandboxName: normalizedName,
          pendingRecreate: record.pendingRecreate === true,
          resourceIds: removed,
        },
      )
    }
    if (inspect.state === 'unknown') {
      throw new BrokerError('unavailable', `cannot inspect sandbox before policy detach: ${normalizedName}`)
    }
    // Remove the old stopped container first. `docker rm -f` is not called for
    // a missing container so repeated/partial recovery remains idempotent.
    if (inspect.state !== 'missing') {
      await this.options.docker.removeContainer(record.containerName)
    }
    const now = this.now()
    const reason = input.reason?.trim().slice(0, 200) || 'shared_mount_policy_detach'
    const nextSpec: SandboxSpec = {
      ...record.spec,
      sharedMounts: remaining.map(mount => ({ resourceId: mount.resourceId, readOnly: mount.readOnly !== false })),
    }
    const nextRecord: BrokerSandboxRecord = {
      ...record,
      spec: nextSpec,
      pendingRecreate: true,
      pendingRecreateReason: reason,
      updatedAt: now,
    }
    this.registry = {
      ...this.registry,
      sandboxes: this.registry.sandboxes.map(item => item.name === normalizedName ? nextRecord : item),
      updatedAt: now,
    }
    await this.store.save(this.registry)
    await writeFile(
      record.paths.descriptor,
      `${JSON.stringify({
        schema: 1,
        spec: nextSpec,
        paths: record.paths,
        pendingRecreate: true,
        pendingRecreateReason: reason,
      }, null, 2)}\n`,
      { mode: 0o600 },
    ).catch(() => undefined)
    await this.audit.append('sandbox.shared_mounts_policy_detached', {
      name: normalizedName,
      resourceIds: removed,
      remainingResourceIds: remaining.map(mount => mount.resourceId),
      pendingRecreate: true,
      containerRemoved: inspect.state !== 'missing',
      reason,
    }, now)
    return await this.viewOf(nextRecord)
  }

  async createSharedResource(input: CreateSandboxSharedResourceRequest): Promise<SandboxSharedResourceView> {
    if (input === null || typeof input !== 'object') throw new BrokerError('invalid_request', 'shared resource input is required')
    const id = input.id === undefined || String(input.id).trim() === ''
      ? `shr-${randomUUID().slice(0, 12)}`
      : assertSharedResourceId(String(input.id))
    if (this.sharedResourceRecords().some(item => item.id === id)) {
      throw new BrokerError('conflict', `shared resource already exists: ${id}`)
    }
    const name = typeof input.name === 'string' && input.name.trim() !== ''
      ? input.name.trim().slice(0, 120)
      : id
    const ownerAgentId = typeof input.ownerAgentId === 'string' && input.ownerAgentId.trim() !== ''
      ? input.ownerAgentId.trim()
      : undefined
    const expiresAt = input.expiresAt === undefined ? undefined : Number(input.expiresAt)
    if (expiresAt !== undefined && (!Number.isFinite(expiresAt) || expiresAt <= 0)) {
      throw new BrokerError('invalid_request', 'expiresAt must be a positive epoch millisecond timestamp')
    }

    await mkdir(this.sharedRoot, { recursive: true, mode: 0o700 })
    const realRoot = await realpath(this.sharedRoot)
    const candidate = resolve(realRoot, id)
    try {
      const existing = await realpath(candidate)
      const rel = relative(realRoot, existing)
      if (rel !== id) {
        throw new BrokerError('forbidden', `shared resource path is not a direct child of the broker shared root: ${id}`)
      }
      const info = await stat(existing)
      if (!info.isDirectory()) throw new BrokerError('conflict', `shared resource path is not a directory: ${id}`)
    } catch (error) {
      if (error instanceof BrokerError) throw error
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      await mkdir(candidate, { recursive: true, mode: 0o700 })
    }

    const now = this.now()
    const record: BrokerSharedResourceRecord = {
      id,
      name,
      ...(ownerAgentId === undefined ? {} : { ownerAgentId }),
      createdAt: now,
      updatedAt: now,
      ...(expiresAt === undefined ? {} : { expiresAt }),
    }
    this.registry = {
      ...this.registry,
      sharedResources: [...this.sharedResourceRecords(), record],
      updatedAt: now,
    }
    await this.store.save(this.registry)
    await this.audit.append('shared_resource.created', { id, name, ...(ownerAgentId === undefined ? {} : { ownerAgentId }) }, now)
    return this.sharedResourceView(record)
  }

  private async writeSharedResourceBytes(
    record: BrokerSharedResourceRecord,
    relativePath: string,
    bytes: Buffer,
  ): Promise<void> {
    const realRoot = await realpath(this.sharedRoot).catch(() => undefined)
    if (realRoot === undefined) throw new BrokerError('unavailable', 'shared resource root is unavailable')
    const resourceDir = await realpath(resolve(realRoot, record.id)).catch(() => undefined)
    if (resourceDir === undefined) throw new BrokerError('not_found', `shared resource directory does not exist: ${record.id}`)
    const resourceRel = relative(realRoot, resourceDir)
    if (resourceRel !== record.id) {
      throw new BrokerError('forbidden', `shared resource path is not a direct child of the broker shared root: ${record.id}`)
    }
    const desired = safeJoin(resourceDir, relativePath, 'relativePath')
    const parent = dirname(desired)
    await mkdir(parent, { recursive: true, mode: 0o700 })
    const realParent = await realpath(parent)
    const parentRel = relative(resourceDir, realParent)
    if (parentRel.startsWith('..') || isAbsolute(parentRel)) {
      throw new BrokerError('forbidden', 'shared resource file path escapes the resource root')
    }
    const finalPath = join(realParent, basename(desired))
    const temporary = join(realParent, `.she-upload-${randomUUID()}.tmp`)
    await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' })
    try {
      await rename(temporary, finalPath)
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined)
      throw error
    }
  }

  async writeSharedResourceFile(
    id: string,
    input: SandboxSharedResourceFileWriteRequest,
  ): Promise<SandboxSharedResourceFileWriteReceipt> {
    const record = this.requireSharedResource(id)
    if (input === null || typeof input !== 'object') {
      throw new BrokerError('invalid_request', 'shared resource file input is required')
    }
    const relativePath = assertSafeRelative(String(input.relativePath ?? ''), 'relativePath')
    if (typeof input.bytesBase64 !== 'string') {
      throw new BrokerError('invalid_request', 'bytesBase64 must be a string')
    }
    const bytes = Buffer.from(input.bytesBase64, 'base64')
    if (bytes.byteLength > this.maxInboxFileBytes) {
      throw new BrokerError('too_large', `shared resource file exceeds maximum size ${String(this.maxInboxFileBytes)} bytes`)
    }
    const digest = sha256(bytes)
    if (typeof input.sha256 === 'string' && input.sha256.trim() !== ''
      && input.sha256.trim().toLowerCase() !== digest) {
      throw new BrokerError('invalid_request', 'shared resource file sha256 does not match bytes')
    }
    await this.writeSharedResourceBytes(record, relativePath, bytes)
    await this.audit.append('shared_resource.file_written', {
      id: record.id,
      relativePath,
      bytes: bytes.byteLength,
      sha256: digest,
    }, this.now())
    return {
      resourceId: record.id,
      relativePath,
      bytes: bytes.byteLength,
      sha256: digest,
    }
  }

  async publishOutboxFileToSharedResource(
    sourceName: string,
    input: SandboxSharedResourcePublishRequest,
  ): Promise<SandboxSharedResourcePublishReceipt> {
    if (input === null || typeof input !== 'object') {
      throw new BrokerError('invalid_request', 'shared resource publish input is required')
    }
    const record = this.requireSharedResource(String(input.resourceId ?? ''))
    const sourceNameNormalized = assertSandboxName(sourceName)
    const sourceRecord = this.requireRecord(sourceNameNormalized)
    if (!sourceRecord.spec.sharedMounts?.some(mount => mount.resourceId === record.id && mount.readOnly === false)) {
      throw new BrokerError(
        'forbidden',
        `sandbox ${sourceNameNormalized} requires a read-write mount of shared resource ${record.id} to publish files`,
      )
    }
    const fromOutbox = assertSafeRelative(String(input.fromOutbox ?? ''), 'fromOutbox')
    const resourcePath = assertSafeRelative(String(input.toResourcePath ?? ''), 'toResourcePath')
    const expectedSha256 = typeof input.expectedSha256 === 'string' && input.expectedSha256.trim() !== ''
      ? input.expectedSha256.trim().toLowerCase()
      : undefined
    const { source, bytes, sha256: digest } = await this.readOutboxRegularFile(sourceName, {
      fromOutbox,
      ...(expectedSha256 === undefined ? {} : { expectedSha256 }),
    })
    await this.writeSharedResourceBytes(record, resourcePath, bytes)
    await this.audit.append('shared_resource.outbox_published', {
      resourceId: record.id,
      fromSandbox: source.name,
      fromOutbox,
      resourcePath,
      bytes: bytes.byteLength,
      sha256: digest,
    }, this.now())
    return {
      resourceId: record.id,
      fromOutbox,
      resourcePath,
      containerPath: `${sharedResourceMountPath(record.id)}/${resourcePath}`,
      bytes: bytes.byteLength,
      sha256: digest,
    }
  }

  async deleteSharedResource(id: string, options: { readonly purge?: boolean } = {}): Promise<void> {
    const normalized = assertSharedResourceId(id)
    const record = this.sharedResourceRecords().find(item => item.id === normalized)
    if (record === undefined) throw new BrokerError('not_found', `shared resource not found: ${normalized}`)
    const blockers = await this.sharedResourceDeleteBlockers(normalized)
    if (blockers.length > 0) {
      throw new BrokerError(
        'conflict',
        `shared resource ${normalized} is still mounted by: ${blockers.map(item => item.sandboxName).join(', ')}`,
        { resourceId: normalized, blockers },
      )
    }
    if (options.purge === true) await this.purgeSharedResourceDirectory(normalized)
    const now = this.now()
    this.registry = {
      ...this.registry,
      sharedResources: this.sharedResourceRecords().filter(item => item.id !== normalized),
      updatedAt: now,
    }
    await this.store.save(this.registry)
    await this.audit.append('shared_resource.deleted', { id: normalized, purged: options.purge === true }, now)
  }

  private async purgeSharedResourceDirectory(id: string): Promise<void> {
    const realRoot = await realpath(this.sharedRoot).catch(() => undefined)
    if (realRoot === undefined) return
    const existing = await realpath(resolve(realRoot, id)).catch(() => undefined)
    if (existing === undefined) return
    const rel = relative(realRoot, existing)
    if (rel !== id) {
      throw new BrokerError('forbidden', `shared resource path is not a direct child of the broker shared root: ${id}`)
    }
    await rm(existing, { recursive: true, force: true })
  }

  /** Purge expired shared resources that are no longer mounted by any sandbox. */
  async pruneExpiredSharedResources(
    now = this.now(),
  ): Promise<{ readonly pruned: readonly string[]; readonly skipped: readonly { readonly id: string; readonly reason: string }[] }> {
    const due = this.sharedResourceRecords()
      .filter(record => record.expiresAt !== undefined && record.expiresAt <= now)
    if (due.length === 0) return { pruned: [], skipped: [] }
    const pruned: string[] = []
    const skipped: Array<{ readonly id: string; readonly reason: string }> = []
    for (const record of due) {
      const mountedBy = this.registry.sandboxes.filter(sandbox =>
        sandbox.spec.sharedMounts?.some(item => item.resourceId === record.id))
      if (mountedBy.length > 0) {
        skipped.push({ id: record.id, reason: `mounted by ${mountedBy.map(item => item.name).join(', ')}` })
        continue
      }
      await this.purgeSharedResourceDirectory(record.id)
      pruned.push(record.id)
      await this.audit.append('shared_resource.expired', {
        id: record.id,
        expiresAt: record.expiresAt,
      }, now)
    }
    if (pruned.length === 0) return { pruned, skipped }
    const removed = new Set(pruned)
    this.registry = {
      ...this.registry,
      sharedResources: this.sharedResourceRecords().filter(item => !removed.has(item.id)),
      updatedAt: now,
    }
    await this.store.save(this.registry)
    return { pruned, skipped }
  }

  async list(): Promise<readonly SandboxView[]> {
    return await Promise.all(this.registry.sandboxes.map(record => this.viewOf(record)))
  }

  async inspect(name: string): Promise<SandboxView | undefined> {
    const record = this.recordOrUndefined(name)
    return record === undefined ? undefined : this.viewOf(record)
  }

  /**
   * Ensure the model-proxy sidecar image exists.
   *
   * Release installs cannot ship a Docker image. When the configured sidecar
   * image is absent, build it locally from an already-present Node-capable
   * image (the dedicated fallback image or the sandbox image itself). This
   * avoids trying to pull a local-only tag from Docker Hub and makes restricted
   * registry/mirror setups work without an extra manual build step.
   */
  private async ensureModelProxySidecarImage(sandboxImage: string): Promise<void> {
    const proxy = this.options.modelProxy
    if (proxy === undefined) throw new BrokerError('unavailable', 'model proxy sidecar configuration is unavailable')
    if (await this.options.docker.hasImage(proxy.sidecarImage)) return
    const bridgePath = proxy.bridgePath
    if (bridgePath === undefined || !(await pathExists(bridgePath))) {
      throw new BrokerError(
        'unavailable',
        `model proxy sidecar image ${proxy.sidecarImage} is missing and model-proxy-bridge.mjs could not be located; `
        + 'run pnpm model-proxy:sidecar-image or reinstall the core bundle',
      )
    }
    const candidates = [...new Set([proxy.sidecarBaseImage, sandboxImage].filter((value): value is string => typeof value === 'string' && value.trim() !== ''))]
    let baseImage: string | undefined
    for (const candidate of candidates) {
      if (await this.options.docker.hasImage(candidate)) {
        baseImage = candidate
        break
      }
    }
    if (baseImage === undefined) {
      throw new BrokerError(
        'unavailable',
        `model proxy sidecar image ${proxy.sidecarImage} is missing and no local Node-capable base image is available `
        + `(tried: ${candidates.join(', ')}). Pull the sandbox image first or run pnpm model-proxy:sidecar-image.`,
      )
    }
    const contextDir = await mkdtemp(join(this.options.dataRoot, '.sidecar-build-'))
    try {
      await copyFile(bridgePath, join(contextDir, 'model-proxy-bridge.mjs'))
      await writeFile(join(contextDir, 'Dockerfile'), [
        'ARG SHE_MODEL_PROXY_BASE_IMAGE',
        'FROM ${SHE_MODEL_PROXY_BASE_IMAGE}',
        'COPY model-proxy-bridge.mjs /opt/she/model-proxy-bridge.mjs',
        'RUN mkdir -p /run/she && chmod 0755 /run/she /opt/she/model-proxy-bridge.mjs',
        'CMD ["node", "/opt/she/model-proxy-bridge.mjs"]',
        '',
      ].join('\n'), { mode: 0o600 })
      await this.options.docker.buildImage({
        contextDir,
        dockerfile: join(contextDir, 'Dockerfile'),
        tag: proxy.sidecarImage,
        buildArgs: { SHE_MODEL_PROXY_BASE_IMAGE: baseImage },
      })
    } catch (error) {
      throw new BrokerError(
        'unavailable',
        `model proxy sidecar image ${proxy.sidecarImage} is missing and local build from ${baseImage} failed: `
        + (error instanceof Error ? error.message : String(error)),
      )
    } finally {
      await rm(contextDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /**
   * Labels for a model-proxy sidecar. The socket identity label lets later
   * health checks detect a bind mount that died when the control-plane model
   * proxy restarted and replaced its Unix socket inode.
   */
  private async modelProxySidecarLabels(sandboxName: string): Promise<Record<string, string>> {
    const proxy = this.options.modelProxy
    const socketId = proxy === undefined ? undefined : await modelProxySocketIdentity(proxy.socketPath)
    return {
      'she.sandbox': sandboxName,
      'she.role': 'model-proxy',
      ...(socketId === undefined ? {} : { [MODEL_PROXY_SOCKET_ID_LABEL]: socketId }),
    }
  }

  private async inspectModelProxySidecarRuntime(record: BrokerSandboxRecord): Promise<{
    readonly sidecar: DockerInspectResult
    readonly imageDrift: boolean
    readonly socketDrift: boolean
    readonly expectedSocketId: string
    readonly agentTunnel: { readonly agentUpstream?: string; readonly agentSocketFile?: string }
    readonly tunnelSocketMissing: boolean
    readonly needsRecreate: boolean
  }> {
    const proxy = this.options.modelProxy
    if (proxy === undefined) throw new BrokerError('unavailable', 'model proxy sidecar configuration is unavailable')
    const sidecar = await this.options.docker.inspect(modelProxyContainerName(record.name))
    const expectedImage = proxy.sidecarImage.trim()
    const imageDrift = sidecar.state !== 'missing'
      && sidecar.image !== undefined
      && expectedImage !== ''
      && sidecar.image !== expectedImage
    const expectedSocketId = await modelProxySocketIdentity(proxy.socketPath)
    if (expectedSocketId === undefined) {
      throw new BrokerError('unavailable', `host model proxy socket is unavailable: ${proxy.socketPath}`)
    }
    const socketDrift = sidecar.state !== 'missing'
      && sidecar.labels?.[MODEL_PROXY_SOCKET_ID_LABEL] !== expectedSocketId
    const agentTunnel = await this.modelProxyAgentTunnelOptions(record.name, record.spec, record.paths)
    const tunnelSocketMissing = agentTunnel.agentSocketFile !== undefined && !(await pathIsSocket(agentTunnel.agentSocketFile))
    return {
      sidecar,
      imageDrift,
      socketDrift,
      expectedSocketId,
      agentTunnel,
      tunnelSocketMissing,
      needsRecreate: sidecar.state === 'missing' || imageDrift || socketDrift || tunnelSocketMissing,
    }
  }

  /**
   * Reconcile the per-sandbox sidecar container with the configured runtime.
   *
   * Upgrading Core must not keep a running sidecar built from the previous
   * image. The old sidecar can silently omit the Authorization header for
   * multi-route capabilities, which surfaces to the agent as
   * `invalid or expired proxy capability`. Recreate the sidecar when its
   * image, host-socket mount, capability mount, or Agent tunnel socket is
   * stale.
   */
  private async reconcileModelProxySidecar(record: BrokerSandboxRecord, reason: string): Promise<string | undefined> {
    if (!isCredentialProxyMode(record.spec.networkMode)) return undefined
    const proxy = this.options.modelProxy
    if (proxy === undefined) throw new BrokerError('unavailable', 'model proxy sidecar configuration is unavailable')
    const sidecarName = modelProxyContainerName(record.name)
    const state = await this.inspectModelProxySidecarRuntime(record)
    if (state.needsRecreate) {
      await this.options.docker.removeContainer(sidecarName).catch(() => undefined)
      await this.ensureModelProxySidecarImage(record.image)
      const canUseCapabilityToken = record.spec.modelProxy !== undefined && record.modelProxyCapabilityId !== undefined
      await this.options.docker.createProxySidecar({
        containerName: sidecarName,
        sandboxName: record.name,
        image: proxy.sidecarImage,
        networkName: record.networkName,
        socketPath: proxy.socketPath,
        ...(record.modelProxyRoutes !== undefined && record.modelProxyRoutes.length > 0
          ? { capabilityRoutesFile: modelProxyRoutesPath(record.paths.root) }
          : canUseCapabilityToken
            ? { capabilityTokenFile: modelProxyTokenPath(record.paths.root) }
            : {}),
        ...state.agentTunnel,
        ...(proxy.sidecarPort === undefined ? {} : { listenPort: proxy.sidecarPort }),
        labels: await this.modelProxySidecarLabels(record.name),
      })
      const action = state.imageDrift
        ? 'recreated sidecar with current image'
        : state.socketDrift
          ? 'recreated sidecar for current host model-proxy socket'
          : state.tunnelSocketMissing
            ? 'recreated sidecar with Agent HTTP tunnel'
            : 'recreated missing sidecar'
      await this.audit.append('sandbox.model_proxy_sidecar_recreated', {
        name: record.name,
        reason,
        ...(state.sidecar.image === undefined ? {} : { previousImage: state.sidecar.image }),
        image: proxy.sidecarImage,
        ...(state.socketDrift
          ? { previousSocketId: state.sidecar.labels?.[MODEL_PROXY_SOCKET_ID_LABEL] ?? null, socketId: state.expectedSocketId }
          : {}),
      }, this.now()).catch(() => undefined)
      return action
    }
    if (state.sidecar.state === 'stopped') {
      await this.options.docker.start(sidecarName)
      return 'started stopped sidecar'
    }
    return undefined
  }

  /**
   * Periodic self-heal for model-proxy sandboxes.
   *
   * A Unix socket bind mount is inode-bound. When the core/control-plane
   * restarts it replaces the model-proxy socket, while Docker keeps the old
   * sidecar bound to the previous inode. Model calls then fail with
   * `502 host model proxy is unavailable`. This reconciler runs after the
   * broker starts and recreates sidecars for running sandboxes when the socket
   * identity (or the sidecar image / Agent tunnel) drifts.
   */
  async reconcileModelProxySidecars(reason = 'broker-supervisor'): Promise<readonly {
    readonly name: string
    readonly action?: string
    readonly error?: string
  }[]> {
    if (this.options.modelProxy === undefined) return []
    if (await modelProxySocketIdentity(this.options.modelProxy.socketPath) === undefined) return []
    const results: Array<{ readonly name: string; readonly action?: string; readonly error?: string }> = []
    for (const record of this.registry.sandboxes) {
      if (!isCredentialProxyMode(record.spec.networkMode)) continue
      try {
        const main = await this.options.docker.inspect(record.containerName)
        if (main.state !== 'running') continue
        const runtime = await this.inspectModelProxySidecarRuntime(record)
        if (!runtime.needsRecreate && runtime.sidecar.state !== 'stopped') continue
        const current = await this.ensureModelProxyCapability(record, reason)
        await this.ensureModelProxyTokenFile(current)
        const action = await this.reconcileModelProxySidecar(current, reason)
        if (action !== undefined) results.push({ name: record.name, action })
      } catch (error) {
        results.push({ name: record.name, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return results
  }

  private async modelProxyAgentTunnelOptions(
    name: string,
    spec: SandboxSpec,
    paths: import('./paths.js').SandboxPaths,
  ): Promise<{ readonly agentUpstream?: string; readonly agentSocketFile?: string }> {
    if (spec.networkMode !== 'model-proxy') return {}
    const runtime = spec.agentRuntime
    if (runtime === undefined || (runtime.mode ?? 'http') !== 'http') return {}
    const port = runtime.containerPort
    if (port === undefined) return {}
    const agentSocketFile = modelProxyAgentSocketPath(paths.root, this.options.modelProxy?.agentSocketRoot)
    await mkdir(dirname(agentSocketFile), { recursive: true, mode: 0o700 })
    await chmod(dirname(agentSocketFile), 0o700).catch(() => undefined)
    return {
      agentUpstream: `she-${name}:${String(port)}`,
      agentSocketFile,
    }
  }

  private mainContainerSpec(
    name: string,
    spec: SandboxSpec,
    paths: import('./paths.js').SandboxPaths,
    hostMounts: ResolvedHostMounts,
    command: readonly string[] | undefined,
    networkMode: SandboxSpec['networkMode'] = spec.networkMode,
    containerName = `she-${name}`,
  ): DockerContainerSpec {
    const usesModelProxy = isCredentialProxyMode(networkMode)
    return {
      containerName,
      sandboxName: name,
      role: spec.role,
      image: spec.image,
      networkMode,
      ...(usesModelProxy ? { networkName: `she-${name}` } : {}),
      workspacePath: hostMounts.workspacePath,
      workspaceReadOnly: hostMounts.workspaceReadOnly,
      inboxPath: paths.inbox,
      outboxPath: paths.outbox,
      homePath: paths.home,
      cachePath: paths.cache,
      ...(spec.resources === undefined ? {} : { resources: spec.resources }),
      ...(spec.labels === undefined ? {} : { labels: spec.labels }),
      ...(usesModelProxy
        ? (() => {
            const firstRoute = modelProxyRoutesOf(spec.modelProxy)[0]
            return {
              environment: modelProxyEnvironment({
                // The sidecar only accepts route-prefixed paths once a routes
                // file is mounted. Keep the generic env fallback usable by
                // pointing it at the first route instead of the sidecar root.
                endpoint: firstRoute === undefined
                  ? modelProxyEndpoint(name, this.options.modelProxy?.sidecarPort, spec.modelProxy?.upstreamBaseUrl)
                  : modelProxyRouteEndpoint(
                      name,
                      firstRoute.id,
                      this.options.modelProxy?.sidecarPort,
                      firstRoute.upstreamBaseUrl,
                    ),
                ...(firstRoute?.provider === undefined && spec.modelProxy?.provider === undefined
                  ? {}
                  : { provider: firstRoute?.provider ?? spec.modelProxy!.provider }),
                ...(firstRoute === undefined
                  ? spec.modelProxy?.credentialId === undefined ? {} : { credentialId: spec.modelProxy.credentialId }
                  : { credentialId: firstRoute.credentialId }),
                ...(firstRoute?.allowedModels === undefined ? {} : { allowedModels: firstRoute.allowedModels }),
              }),
            }
          })()
        : {}),
      ...(hostMounts.extraMounts.length === 0 ? {} : { extraMounts: hostMounts.extraMounts }),
      ...(command === undefined ? {} : { command }),
      ...(spec.agentRuntime === undefined || (spec.agentRuntime.mode ?? 'http') === 'command'
        ? {}
        : { publishedPorts: [spec.agentRuntime.containerPort!] }),
    }
  }

  async create(spec: SandboxSpec): Promise<SandboxView> {
    const name = assertSandboxName(spec.name)
    if (this.registry.sandboxes.some(record => record.name === name)) {
      throw new BrokerError('conflict', `sandbox already exists: ${name}`)
    }
    if (spec.agentId.trim() === '') throw new BrokerError('invalid_request', 'agentId must not be empty')
    if (spec.image.trim() === '') throw new BrokerError('invalid_request', 'image must not be empty')
    if (spec.agentRuntime !== undefined) {
      if (spec.agentRuntime.kind.trim() === '') throw new BrokerError('invalid_request', 'agentRuntime.kind must not be empty')
      const mode = spec.agentRuntime.mode ?? 'http'
      if (mode !== 'http' && mode !== 'command') throw new BrokerError('invalid_request', 'agentRuntime.mode must be http or command')
      if (spec.agentRuntime.teamToolsPolicy !== undefined
        && spec.agentRuntime.teamToolsPolicy !== 'none'
        && spec.agentRuntime.teamToolsPolicy !== 'worker'
        && spec.agentRuntime.teamToolsPolicy !== 'coordinator') {
        throw new BrokerError('invalid_request', 'agentRuntime.teamToolsPolicy must be none, worker or coordinator')
      }
      if (mode === 'http') {
        const port = spec.agentRuntime.containerPort
        if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
          throw new BrokerError('invalid_request', 'agentRuntime.containerPort must be a valid TCP port')
        }
      }
      if (spec.networkMode === 'none') {
        throw new BrokerError('invalid_request', 'agentRuntime requires egress/bridge networking')
      }
    }
    if (spec.modelProxy !== undefined) {
      spec = { ...spec, modelProxy: normalizeModelProxySpec(spec.modelProxy) }
    }
    assertModelProxySpec(spec)
    const usesModelProxy = isCredentialProxyMode(spec.networkMode)
    if (usesModelProxy) {
      if (this.options.modelProxy === undefined) {
        throw new BrokerError('unavailable', 'model-proxy network mode requires broker model proxy configuration')
      }
      if (this.options.modelProxy.sidecarImage.trim() === '') {
        throw new BrokerError('invalid_request', 'model proxy sidecar image must not be empty')
      }
      await assertModelProxySocket(this.options.modelProxy.socketPath)
      if (spec.modelProxy !== undefined && this.options.modelProxyProvisioner === undefined) {
        throw new BrokerError('unavailable', 'automatic model proxy provisioning is not configured')
      }
    }
    const command = assertCommand(spec.command)
    const paths = sandboxPaths(this.options.dataRoot, name)
    const normalizedSharedMounts = this.normalizeSharedMounts(spec.sharedMounts)
    const mountSpec: SandboxSpec = normalizedSharedMounts === undefined
      ? spec
      : { ...spec, sharedMounts: normalizedSharedMounts }
    this.assertSharedMountPolicy(mountSpec)
    const hostMounts = await this.resolveSandboxMounts(mountSpec, paths.scratch)
    const allowedCallers = spec.allowedCallers ?? ['main']
    const allowedTargets = spec.allowedTargets ?? []
    for (const value of [...allowedCallers, ...allowedTargets]) {
      if (value !== 'main' && !/^sbx-[a-z0-9][a-z0-9-]{0,59}$/.test(value)) {
        throw new BrokerError('invalid_request', `invalid sandbox actor reference: ${value}`)
      }
    }

    const agentImagePin = normalizeAgentImagePin(spec.agentImage)
    const normalizedSpec: SandboxSpec = {
      ...spec,
      ...(normalizedSharedMounts === undefined ? {} : { sharedMounts: normalizedSharedMounts }),
      ...(spec.agentRuntime === undefined
        ? {}
        : {
            agentRuntime: {
              ...spec.agentRuntime,
              // New Sandboxes default to worker-only Team tools. Coordinator
              // eligibility must be an explicit deployment choice.
              teamToolsPolicy: spec.agentRuntime.teamToolsPolicy ?? 'worker',
            },
          }),
      ...(agentImagePin === undefined ? {} : { agentImage: agentImagePin }),
    }
    const inspectedImage = await this.options.docker.inspectImage(spec.image)
    if (agentImagePin !== undefined && inspectedImage === undefined) {
      throw new BrokerError('invalid_request', `image is not available locally for identity pinning: ${spec.image}`)
    }
    const resolvedAgentImage = inspectedImage === undefined
      ? undefined
      : agentImageMetadataOf({
          imageId: inspectedImage.imageId,
          ...(inspectedImage.repoDigests.length === 0 ? {} : { imageDigest: inspectedImage.repoDigests[0] }),
          labels: inspectedImage.labels,
        })
    const pinIssues = agentImagePinIssues(agentImagePin, resolvedAgentImage)
    if (pinIssues.length > 0) {
      throw new BrokerError('invalid_request', `agent image identity check failed: ${pinIssues.join('; ')}`)
    }

    await Promise.all([
      mkdir(paths.root, { recursive: true, mode: 0o700 }),
      mkdir(paths.scratch, { recursive: true, mode: 0o700 }),
      mkdir(paths.inbox, { recursive: true, mode: 0o700 }),
      mkdir(paths.outbox, { recursive: true, mode: 0o700 }),
      mkdir(paths.home, { recursive: true, mode: 0o700 }),
      mkdir(paths.cache, { recursive: true, mode: 0o700 }),
      mkdir(paths.logs, { recursive: true, mode: 0o700 }),
    ])
    await writeFile(paths.descriptor, `${JSON.stringify({ schema: 1, spec: normalizedSpec, paths }, null, 2)}\n`, { mode: 0o600 })

    const containerName = `she-${name}`
    const networkName = `she-${name}`
    const proxyContainerName = modelProxyContainerName(name)
    const tokenPath = modelProxyTokenPath(paths.root)
    const proxyRoutes = modelProxyRoutesOf(spec.modelProxy)
    const proxyRoutesPath = modelProxyRoutesPath(paths.root)
    const previousRegistry = this.registry
    let issuedCapability: ModelProxyCapabilityProvision | undefined
    const issuedRouteCapabilities: Array<{
      routeId: string
      provider: string
      credentialId: string
      issued: ModelProxyCapabilityProvision
    }> = []
    let modelProxyAgentConfig: SandboxModelProxyAgentConfigView | undefined
    const rollback = async (): Promise<void> => {
      if (issuedCapability !== undefined) {
        await this.options.modelProxyProvisioner?.revoke(issuedCapability.capabilityId).catch(() => undefined)
      }
      for (const item of issuedRouteCapabilities) {
        await this.options.modelProxyProvisioner?.revoke(item.issued.capabilityId).catch(() => undefined)
      }
      await this.options.docker.removeContainer(proxyContainerName).catch(() => undefined)
      await this.options.docker.removeContainer(containerName).catch(() => undefined)
      if (isCredentialProxyMode(spec.networkMode)) await this.options.docker.removeNetwork(networkName).catch(() => undefined)
      await rm(paths.root, { recursive: true, force: true }).catch(() => undefined)
      this.registry = previousRegistry
      await this.store.save(previousRegistry).catch(() => undefined)
    }
    try {
      if (isCredentialProxyMode(spec.networkMode)) await this.options.docker.createNetwork(networkName, { internal: spec.networkMode === 'model-proxy' })
      await this.options.docker.createContainer(this.mainContainerSpec(name, mountSpec, paths, hostMounts, command))
      if (usesModelProxy) {
        for (const route of proxyRoutes) {
          const issued = await this.options.modelProxyProvisioner!.issue({
            sandboxName: name,
            provider: route.provider,
            credentialId: route.credentialId,
            upstreamBaseUrl: route.upstreamBaseUrl,
            ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
            ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
            ...(route.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: route.allowedPathPrefixes }),
            ...(route.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
            ...(route.upstreamHeaders === undefined ? {} : { upstreamHeaders: route.upstreamHeaders }),
            ...(route.maxRequests === undefined ? {} : { maxRequests: route.maxRequests }),
            ...(route.maxRequestBytes === undefined ? {} : { maxRequestBytes: route.maxRequestBytes }),
            ...(route.maxTotalTokens === undefined ? {} : { maxTotalTokens: route.maxTotalTokens }),
            ...(route.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: route.maxEstimatedCostUsd }),
            ttlMs: route.ttlMs ?? spec.modelProxy?.ttlMs ?? DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS,
          })
          issuedRouteCapabilities.push({ routeId: route.id, provider: route.provider, credentialId: route.credentialId, issued })
        }
        if (issuedRouteCapabilities.length > 0) {
          await writeModelProxyRoutes(paths.root, issuedRouteCapabilities.map(item => ({ id: item.routeId, token: item.issued.token })))
          issuedCapability = issuedRouteCapabilities[0]?.issued
          await writeModelProxyToken(paths.root, issuedCapability!.token)
        }
        await this.ensureModelProxySidecarImage(spec.image)
        const agentTunnel = await this.modelProxyAgentTunnelOptions(name, spec, paths)
        await this.options.docker.createProxySidecar({
          containerName: proxyContainerName,
          sandboxName: name,
          image: this.options.modelProxy!.sidecarImage,
          networkName,
          socketPath: this.options.modelProxy!.socketPath,
          ...(issuedRouteCapabilities.length > 0 ? { capabilityRoutesFile: proxyRoutesPath } : spec.modelProxy === undefined ? {} : { capabilityTokenFile: tokenPath }),
          ...agentTunnel,
          ...(this.options.modelProxy!.sidecarPort === undefined ? {} : { listenPort: this.options.modelProxy!.sidecarPort }),
          labels: await this.modelProxySidecarLabels(name),
        })
        const routeBindings = issuedRouteCapabilities.map(item => {
          const route = proxyRoutes.find(candidate => candidate.id === item.routeId)!
          return {
            id: item.routeId,
            provider: item.provider,
            credentialId: item.credentialId,
            endpoint: modelProxyRouteEndpoint(name, item.routeId, this.options.modelProxy?.sidecarPort, route.upstreamBaseUrl),
            ...(route.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
            ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
            ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
            ...(route.models === undefined ? {} : { models: route.models }),
            capabilityId: item.issued.capabilityId,
          }
        })
        const firstBinding = routeBindings[0]
        await writeModelProxyBinding(paths.home, {
          endpoint: firstBinding?.endpoint ?? modelProxyEndpoint(name, this.options.modelProxy?.sidecarPort, spec.modelProxy?.upstreamBaseUrl),
          ...(firstBinding === undefined ? {} : { provider: firstBinding.provider, credentialId: firstBinding.credentialId }),
          ...(firstBinding === undefined ? {} : { capabilityId: firstBinding.capabilityId }),
          ...(firstBinding?.allowedModels === undefined ? {} : { allowedModels: firstBinding.allowedModels }),
          ...(routeBindings.length === 0 ? {} : { routes: routeBindings }),
        })
        if (spec.modelProxy?.autoConfigureAgent !== false) {
          modelProxyAgentConfig = await configureAgentForModelProxy({
            homeRoot: paths.home,
            agentKind: spec.agentRuntime?.kind ?? spec.agentId,
            endpoint: firstBinding?.endpoint ?? modelProxyEndpoint(name, this.options.modelProxy?.sidecarPort, spec.modelProxy?.upstreamBaseUrl),
            ...(spec.modelProxy?.upstreamBaseUrl === undefined ? {} : { upstreamBaseUrl: spec.modelProxy.upstreamBaseUrl }),
            ...(spec.modelProxy?.defaultRouteId === undefined ? {} : { defaultRouteId: spec.modelProxy.defaultRouteId }),
            ...(spec.modelProxy?.defaultModelId === undefined ? {} : { defaultModelId: spec.modelProxy.defaultModelId }),
            ...(firstBinding?.allowedModels === undefined ? {} : { allowedModels: firstBinding.allowedModels }),
            ...(routeBindings.length === 0 ? {} : {
              routes: routeBindings.map(binding => {
                const upstreamBaseUrl = proxyRoutes.find(candidate => candidate.id === binding.id)?.upstreamBaseUrl
                return {
                  id: binding.id,
                  provider: binding.provider,
                  ...(upstreamBaseUrl === undefined ? {} : { upstreamBaseUrl }),
                  endpoint: binding.endpoint,
                  allowedModels: binding.allowedModels ?? [],
                  ...(binding.apiProtocols === undefined ? {} : { apiProtocols: binding.apiProtocols }),
                  ...(binding.models === undefined ? {} : { models: binding.models }),
                }
              }).filter(route => route.allowedModels.length > 0),
            }),
          })
        }
      }

      const now = this.now()
      const record: BrokerSandboxRecord = {
        name,
        role: spec.role,
        agentId: spec.agentId,
        image: spec.image,
        containerName,
        networkName,
        paths,
        spec: normalizedSpec,
        allowedCallers,
        allowedTargets,
        ...(resolvedAgentImage === undefined || Object.keys(resolvedAgentImage).length === 0 ? {} : { agentImage: resolvedAgentImage }),
        ...(issuedCapability === undefined ? {} : { modelProxyCapabilityId: issuedCapability.capabilityId }),
        ...(issuedCapability === undefined ? {} : { modelProxyCapabilityExpiresAt: issuedCapability.expiresAt }),
        ...(issuedRouteCapabilities.length === 0 ? {} : {
          modelProxyRoutes: issuedRouteCapabilities.map(item => ({
            routeId: item.routeId,
            provider: item.provider,
            credentialId: item.credentialId,
            capabilityId: item.issued.capabilityId,
            expiresAt: item.issued.expiresAt,
          })),
        }),
        ...(modelProxyAgentConfig === undefined ? {} : { modelProxyAgentConfig }),
        createdAt: now,
        updatedAt: now,
      }
      this.registry = {
        ...this.registry,
        sandboxes: [...this.registry.sandboxes, record],
        updatedAt: now,
      }
      await this.store.save(this.registry)
      await this.audit.append('sandbox.created', {
        name,
        role: spec.role,
        agentId: spec.agentId,
        ...(resolvedAgentImage?.imageId === undefined ? {} : { agentImageId: resolvedAgentImage.imageId }),
        ...(resolvedAgentImage?.agentId === undefined ? {} : { agentImageAgentId: resolvedAgentImage.agentId }),
        ...(resolvedAgentImage?.agentVersion === undefined ? {} : { agentImageVersion: resolvedAgentImage.agentVersion }),
        ...(agentImagePin === undefined ? {} : { agentImagePinned: true }),
        ...(issuedCapability === undefined ? {} : { modelProxyCapabilityId: issuedCapability.capabilityId }),
        ...(modelProxyAgentConfig === undefined ? {} : { modelProxyAgentConfigStatus: modelProxyAgentConfig.status, modelProxyAgentKind: modelProxyAgentConfig.agentKind }),
      }, now)
      return await this.viewOf(record)
    } catch (error) {
      await rollback()
      throw error
    }
  }

  /**
   * Convert a stopped egress sandbox to the internal model-proxy boundary.
   *
   * This is an explicit, fail-closed replacement: the old container is removed
   * only after the sidecar image and model-proxy socket are verified. The
   * persistent home/cache/inbox/outbox/workspace mounts are reused in place.
   * On failure the old egress container is recreated and no capability is kept.
   */
  async convertToModelProxy(name: string, input: SandboxModelProxyConversionRequest): Promise<SandboxView> {
    const record = this.requireRecord(name)
    if (record.spec.networkMode !== 'egress') {
      throw new BrokerError('invalid_request', `only egress sandboxes can be converted to model-proxy: ${name}`)
    }
    if (record.spec.modelProxy !== undefined || record.modelProxyCapabilityId !== undefined) {
      throw new BrokerError('conflict', `sandbox already has model-proxy state: ${name}`)
    }
    if (input === null || typeof input !== 'object' || input.modelProxy === null || typeof input.modelProxy !== 'object') {
      throw new BrokerError('invalid_request', 'modelProxy conversion input is required')
    }
    if (typeof input.modelProxy.provider !== 'string'
      || typeof input.modelProxy.credentialId !== 'string'
      || typeof input.modelProxy.upstreamBaseUrl !== 'string') {
      throw new BrokerError('invalid_request', 'modelProxy.provider, credentialId and upstreamBaseUrl are required strings')
    }
    if (this.options.modelProxy === undefined) {
      throw new BrokerError('unavailable', 'model-proxy network mode requires broker model proxy configuration')
    }
    if (this.options.modelProxy.sidecarImage.trim() === '') {
      throw new BrokerError('invalid_request', 'model proxy sidecar image must not be empty')
    }
    if (this.options.modelProxyProvisioner === undefined) {
      throw new BrokerError('unavailable', 'automatic model proxy provisioning is not configured')
    }
    await assertModelProxySocket(this.options.modelProxy.socketPath)

    const image = input.image === undefined ? record.spec.image : String(input.image).trim()
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,299}$/.test(image)) {
      throw new BrokerError('invalid_request', 'image name is invalid')
    }
    const expectedBinary = input.expectedBinary === undefined ? undefined : String(input.expectedBinary).trim()
    if (expectedBinary !== undefined && expectedBinary !== '' && !/^[A-Za-z0-9._-]{1,64}$/.test(expectedBinary)) {
      throw new BrokerError('invalid_request', 'expectedBinary must be a simple executable name')
    }
    const explicitAgentImage = input.agentImage === undefined
      ? undefined
      : input.agentImage === null
        ? null
        : normalizeAgentImagePin(input.agentImage)
    const agentImagePin = explicitAgentImage === null
      ? undefined
      : explicitAgentImage ?? (image === record.image ? normalizeAgentImagePin(record.spec.agentImage) : undefined)
    const inspectedImage = await this.options.docker.inspectImage(image)
    if (agentImagePin !== undefined && inspectedImage === undefined) {
      throw new BrokerError('invalid_request', `image is not available locally for identity pinning: ${image}`)
    }
    const resolvedAgentImage = inspectedImage === undefined
      ? undefined
      : agentImageMetadataOf({
          imageId: inspectedImage.imageId,
          ...(inspectedImage.repoDigests.length === 0 ? {} : { imageDigest: inspectedImage.repoDigests[0] }),
          labels: inspectedImage.labels,
        })
    const imagePinIssues = agentImagePinIssues(agentImagePin, resolvedAgentImage)
    if (imagePinIssues.length > 0) {
      throw new BrokerError('invalid_request', `agent image identity check failed: ${imagePinIssues.join('; ')}`)
    }
    const nextSpec: SandboxSpec = {
      ...specWithoutAgentImage(record.spec),
      image,
      networkMode: 'model-proxy',
      modelProxy: normalizeModelProxySpec(input.modelProxy),
      ...(agentImagePin === undefined ? {} : { agentImage: agentImagePin }),
    }
    assertModelProxySpec(nextSpec)
    const command = assertCommand(nextSpec.command)
    this.assertSharedMountPolicy(nextSpec, name)
    const hostMounts = await this.resolveSandboxMounts(nextSpec, record.paths.scratch)

    const state = await this.options.docker.inspect(record.containerName)
    if (state.state === 'running') {
      throw new BrokerError('conflict', `stop sandbox before converting it to model-proxy: ${name}`)
    }
    if (state.state === 'unknown') {
      throw new BrokerError('unavailable', `cannot inspect sandbox container before conversion: ${name}`)
    }

    await this.ensureModelProxySidecarImage(image)
    const previousRegistry = this.registry
    const previousDescriptor = await readFile(record.paths.descriptor, 'utf8').catch(() => undefined)
    const proxyContainerName = modelProxyContainerName(name)
    const tokenPath = modelProxyTokenPath(record.paths.root)
    const nextRoutes = modelProxyRoutesOf(nextSpec.modelProxy)
    const nextRoutesPath = modelProxyRoutesPath(record.paths.root)
    let issuedCapability: ModelProxyCapabilityProvision | undefined
    const issuedRouteCapabilities: Array<{
      routeId: string
      provider: string
      credentialId: string
      issued: ModelProxyCapabilityProvision
    }> = []
    let networkCreated = false
    let mainCreated = false
    let sidecarCreated = false
    let modelProxyAgentConfig: SandboxModelProxyAgentConfigView | undefined
    try {
      for (const route of nextRoutes) {
        const issued = await this.options.modelProxyProvisioner.issue({
          sandboxName: name,
          provider: route.provider,
          credentialId: route.credentialId,
          upstreamBaseUrl: route.upstreamBaseUrl,
          ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
          ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
          ...(route.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: route.allowedPathPrefixes }),
          ...(route.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
          ...(route.upstreamHeaders === undefined ? {} : { upstreamHeaders: route.upstreamHeaders }),
          ...(route.maxRequests === undefined ? {} : { maxRequests: route.maxRequests }),
          ...(route.maxRequestBytes === undefined ? {} : { maxRequestBytes: route.maxRequestBytes }),
          ...(route.maxTotalTokens === undefined ? {} : { maxTotalTokens: route.maxTotalTokens }),
          ...(route.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: route.maxEstimatedCostUsd }),
          ttlMs: route.ttlMs ?? nextSpec.modelProxy?.ttlMs ?? DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS,
        })
        issuedRouteCapabilities.push({ routeId: route.id, provider: route.provider, credentialId: route.credentialId, issued })
      }
      issuedCapability = issuedRouteCapabilities[0]?.issued
      if (issuedRouteCapabilities.length > 0) {
        await writeModelProxyRoutes(record.paths.root, issuedRouteCapabilities.map(item => ({ id: item.routeId, token: item.issued.token })))
        await writeModelProxyToken(record.paths.root, issuedCapability!.token)
      } else {
        await writeModelProxyToken(record.paths.root, issuedCapability!.token)
      }
      await this.options.docker.removeContainer(record.containerName)
      await this.options.docker.removeContainer(proxyContainerName).catch(() => undefined)
      await this.options.docker.removeNetwork(record.networkName)
      await this.options.docker.createNetwork(record.networkName, { internal: true })
      networkCreated = true
      await this.options.docker.createContainer(this.mainContainerSpec(name, nextSpec, record.paths, hostMounts, command))
      mainCreated = true
      const agentTunnel = await this.modelProxyAgentTunnelOptions(name, nextSpec, record.paths)
      await this.options.docker.createProxySidecar({
        containerName: proxyContainerName,
        sandboxName: name,
        image: this.options.modelProxy.sidecarImage,
        networkName: record.networkName,
        socketPath: this.options.modelProxy.socketPath,
        ...(issuedRouteCapabilities.length > 0 ? { capabilityRoutesFile: nextRoutesPath } : { capabilityTokenFile: tokenPath }),
        ...agentTunnel,
        ...(this.options.modelProxy.sidecarPort === undefined ? {} : { listenPort: this.options.modelProxy.sidecarPort }),
        labels: await this.modelProxySidecarLabels(name),
      })
      sidecarCreated = true
      const routeBindings = issuedRouteCapabilities.map(item => {
        const route = nextRoutes.find(candidate => candidate.id === item.routeId)!
        return {
          id: item.routeId,
          provider: item.provider,
          credentialId: item.credentialId,
          endpoint: modelProxyRouteEndpoint(name, item.routeId, this.options.modelProxy?.sidecarPort, route.upstreamBaseUrl),
          ...(route.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
          ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
          ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
          ...(route.models === undefined ? {} : { models: route.models }),
          capabilityId: item.issued.capabilityId,
        }
      })
      const firstBinding = routeBindings[0]
      await writeModelProxyBinding(record.paths.home, {
        endpoint: firstBinding?.endpoint ?? modelProxyEndpoint(name, this.options.modelProxy.sidecarPort, nextSpec.modelProxy?.upstreamBaseUrl),
        ...(firstBinding === undefined ? {} : { provider: firstBinding.provider, credentialId: firstBinding.credentialId, capabilityId: firstBinding.capabilityId }),
        ...(firstBinding?.allowedModels === undefined ? {} : { allowedModels: firstBinding.allowedModels }),
        ...(routeBindings.length === 0 ? {} : { routes: routeBindings }),
      })
      if (expectedBinary !== undefined && expectedBinary !== '') {
        const binaryCheck = await this.options.docker.exec(record.containerName, {
          command: ['sh', '-lc', `command -v ${expectedBinary}`],
          cwd: '/home/agent',
          timeoutMs: 30_000,
        })
        if (binaryCheck.exitCode !== 0) {
          throw new BrokerError(
            'unavailable',
            `conversion aborted: agent binary ${expectedBinary} is not available in the preserved home/PATH`,
          )
        }
      }
      if (nextSpec.modelProxy?.autoConfigureAgent !== false) {
        const firstBinding = issuedRouteCapabilities[0]
        modelProxyAgentConfig = await configureAgentForModelProxy({
          homeRoot: record.paths.home,
          agentKind: nextSpec.agentRuntime?.kind ?? nextSpec.agentId,
          endpoint: firstBinding === undefined
            ? modelProxyEndpoint(name, this.options.modelProxy.sidecarPort, nextSpec.modelProxy?.upstreamBaseUrl)
            : modelProxyRouteEndpoint(name, firstBinding.routeId, this.options.modelProxy.sidecarPort, nextRoutes.find(route => route.id === firstBinding.routeId)?.upstreamBaseUrl),
          ...(nextSpec.modelProxy?.upstreamBaseUrl === undefined ? {} : { upstreamBaseUrl: nextSpec.modelProxy.upstreamBaseUrl }),
          ...(nextSpec.modelProxy?.defaultRouteId === undefined ? {} : { defaultRouteId: nextSpec.modelProxy.defaultRouteId }),
          ...(nextSpec.modelProxy?.defaultModelId === undefined ? {} : { defaultModelId: nextSpec.modelProxy.defaultModelId }),
          ...(nextSpec.modelProxy?.allowedModels === undefined ? {} : { allowedModels: nextSpec.modelProxy.allowedModels }),
          ...(issuedRouteCapabilities.length === 0 ? {} : {
            routes: issuedRouteCapabilities.map(item => {
              const route = nextRoutes.find(candidate => candidate.id === item.routeId)
              return {
                id: item.routeId,
                provider: item.provider,
                ...(route?.upstreamBaseUrl === undefined ? {} : { upstreamBaseUrl: route.upstreamBaseUrl }),
                endpoint: modelProxyRouteEndpoint(name, item.routeId, this.options.modelProxy?.sidecarPort, route?.upstreamBaseUrl),
                allowedModels: route?.allowedModels ?? [],
                ...(route?.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
                ...(route?.models === undefined ? {} : { models: route.models }),
              }
            }).filter(route => route.allowedModels.length > 0),
          }),
        })
      }
      await writeFile(record.paths.descriptor, `${JSON.stringify({ schema: 1, spec: nextSpec, paths: record.paths }, null, 2)}\n`, { mode: 0o600 })
      const now = this.now()
      const nextRecord: BrokerSandboxRecord = {
        ...record,
        image: nextSpec.image,
        spec: nextSpec,
        ...(resolvedAgentImage === undefined ? {} : { agentImage: resolvedAgentImage }),
        ...(issuedCapability === undefined ? {} : { modelProxyCapabilityId: issuedCapability.capabilityId }),
        ...(issuedCapability === undefined ? {} : { modelProxyCapabilityExpiresAt: issuedCapability.expiresAt }),
        ...(issuedRouteCapabilities.length === 0 ? {} : {
          modelProxyRoutes: issuedRouteCapabilities.map(item => ({
            routeId: item.routeId,
            provider: item.provider,
            credentialId: item.credentialId,
            capabilityId: item.issued.capabilityId,
            expiresAt: item.issued.expiresAt,
          })),
        }),
        ...(modelProxyAgentConfig === undefined ? {} : { modelProxyAgentConfig }),
        updatedAt: now,
      }
      this.registry = {
        ...this.registry,
        sandboxes: this.registry.sandboxes.map(item => item.name === name ? nextRecord : item),
        updatedAt: now,
      }
      await this.store.save(this.registry)
      await this.audit.append('sandbox.model_proxy_converted', {
        name,
        previousNetworkMode: record.spec.networkMode,
        capabilityId: issuedCapability?.capabilityId,
        provider: nextSpec.modelProxy?.provider,
        credentialId: nextSpec.modelProxy?.credentialId,
        ...(resolvedAgentImage?.imageId === undefined ? {} : { agentImageId: resolvedAgentImage.imageId }),
        ...(resolvedAgentImage?.agentVersion === undefined ? {} : { agentImageVersion: resolvedAgentImage.agentVersion }),
        ...(modelProxyAgentConfig === undefined ? {} : { modelProxyAgentConfigStatus: modelProxyAgentConfig.status, modelProxyAgentKind: modelProxyAgentConfig.agentKind }),
      }, now)
      // Preserve the stopped lifecycle of the source sandbox; activation stays explicit.
      await this.options.docker.stop(record.containerName).catch(() => undefined)
      await this.options.docker.stop(proxyContainerName).catch(() => undefined)
      return await this.viewOf(nextRecord)
    } catch (error) {
      if (sidecarCreated) await this.options.docker.removeContainer(proxyContainerName).catch(() => undefined)
      if (mainCreated) await this.options.docker.removeContainer(record.containerName).catch(() => undefined)
      if (networkCreated) await this.options.docker.removeNetwork(record.networkName).catch(() => undefined)
      await removeModelProxyToken(record.paths.root).catch(() => undefined)
      if (issuedCapability !== undefined) {
        await this.options.modelProxyProvisioner?.revoke(issuedCapability.capabilityId).catch(() => undefined)
      }
      for (const item of issuedRouteCapabilities) {
        await this.options.modelProxyProvisioner?.revoke(item.issued.capabilityId).catch(() => undefined)
      }
      this.registry = previousRegistry
      await this.store.save(previousRegistry).catch(() => undefined)
      if (previousDescriptor !== undefined) {
        await writeFile(record.paths.descriptor, previousDescriptor, { mode: 0o600 }).catch(() => undefined)
      }
      // Best-effort restore of the original egress container. Persistent data was never deleted.
      try {
        const previousMounts = await this.resolveSandboxMounts(record.spec, record.paths.scratch)
        const previousCommand = assertCommand(record.spec.command)
        await this.options.docker.createContainer(
          this.mainContainerSpec(name, record.spec, record.paths, previousMounts, previousCommand, record.spec.networkMode),
        )
        await this.options.docker.stop(record.containerName).catch(() => undefined)
      } catch (restoreError) {
        await this.audit.append('sandbox.model_proxy_convert_rollback_failed', {
          name,
          error: restoreError instanceof Error ? restoreError.message : String(restoreError),
        }, this.now()).catch(() => undefined)
      }
      await this.audit.append('sandbox.model_proxy_convert_failed', {
        name,
        error: error instanceof Error ? error.message : String(error),
      }, this.now()).catch(() => undefined)
      throw error
    }
  }

  /**
   * Recreate a stopped sandbox container from its current (possibly rebuilt)
   * image while preserving the sandbox record, capability, home/cache and host
   * workspace mounts. The old container is renamed aside first so a failed
   * replacement can be rolled back without deleting persistent data.
   */
  async recreate(name: string, input: SandboxRecreateRequest = {}): Promise<SandboxView> {
    const record = this.requireRecord(name)
    if (input === null || typeof input !== 'object') throw new BrokerError('invalid_request', 'recreate input is invalid')
    const image = input.image === undefined ? record.image : String(input.image).trim()
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,299}$/.test(image)) {
      throw new BrokerError('invalid_request', 'image name is invalid')
    }
    const expectedBinary = input.expectedBinary === undefined ? undefined : String(input.expectedBinary).trim()
    if (expectedBinary !== undefined && expectedBinary !== '' && !/^[A-Za-z0-9._-]{1,64}$/.test(expectedBinary)) {
      throw new BrokerError('invalid_request', 'expectedBinary must be a simple executable name')
    }
    const explicitAgentImagePin = input.agentImage === undefined ? undefined : normalizeAgentImagePin(input.agentImage)
    const agentImagePin = explicitAgentImagePin
      ?? (image === record.image ? normalizeAgentImagePin(record.spec.agentImage) : undefined)
    const inspectedImage = await this.options.docker.inspectImage(image)
    if (agentImagePin !== undefined && inspectedImage === undefined) {
      throw new BrokerError('invalid_request', `image is not available locally for identity pinning: ${image}`)
    }
    const resolvedAgentImage = inspectedImage === undefined
      ? undefined
      : agentImageMetadataOf({
          imageId: inspectedImage.imageId,
          ...(inspectedImage.repoDigests.length === 0 ? {} : { imageDigest: inspectedImage.repoDigests[0] }),
          labels: inspectedImage.labels,
        })
    const imagePinIssues = agentImagePinIssues(agentImagePin, resolvedAgentImage)
    if (imagePinIssues.length > 0) {
      throw new BrokerError('invalid_request', `agent image identity check failed: ${imagePinIssues.join('; ')}`)
    }
    const sharedMounts = input.sharedMounts === undefined
      ? record.spec.sharedMounts
      : this.normalizeSharedMounts(input.sharedMounts)
    const resources = input.resources === undefined
      ? record.spec.resources
      : normalizeSandboxResources(input.resources)
    const runtimePatch = input.agentRuntime === undefined
      ? undefined
      : normalizeAgentRuntimePolicyPatch(input.agentRuntime)
    if (runtimePatch !== undefined && record.spec.agentRuntime === undefined) {
      throw new BrokerError('invalid_request', 'agentRuntime.teamToolsPolicy cannot be applied to a sandbox without agentRuntime')
    }
    const agentRuntime = runtimePatch === undefined
      ? record.spec.agentRuntime
      : {
          ...record.spec.agentRuntime!,
          ...(runtimePatch.teamToolsPolicy === undefined ? {} : { teamToolsPolicy: runtimePatch.teamToolsPolicy }),
        }
    // A patch with no teamToolsPolicy explicitly clears that field.
    if (runtimePatch !== undefined && runtimePatch.teamToolsPolicy === undefined && agentRuntime !== undefined) {
      delete (agentRuntime as { teamToolsPolicy?: unknown }).teamToolsPolicy
    }
    const nextSpec: SandboxSpec = {
      ...specWithoutAgentImage(record.spec),
      image,
      ...(sharedMounts === undefined ? {} : { sharedMounts }),
      ...(resources === undefined ? {} : { resources }),
      ...(agentRuntime === undefined ? {} : { agentRuntime }),
      ...(agentImagePin === undefined ? {} : { agentImage: agentImagePin }),
    }
    const command = assertCommand(nextSpec.command)
    this.assertSharedMountPolicy(nextSpec, name)
    const hostMounts = await this.resolveSandboxMounts(nextSpec, record.paths.scratch)
    const state = await this.options.docker.inspect(record.containerName)
    if (state.state === 'running') throw new BrokerError('conflict', `stop sandbox before recreating its container: ${name}`)
    if (state.state === 'unknown') throw new BrokerError('unavailable', `cannot inspect sandbox container before recreate: ${name}`)

    const usesModelProxy = isCredentialProxyMode(nextSpec.networkMode)
    const sidecarName = modelProxyContainerName(name)
    let sidecarWasRunning = false
    if (usesModelProxy) {
      if (!(await this.options.docker.networkExists(record.networkName))) {
        throw new BrokerError('unavailable', `internal network is missing; recreate sandbox is unsafe: ${name}`)
      }
      if (nextSpec.modelProxy !== undefined && record.modelProxyCapabilityId !== undefined
        && !(await pathExists(modelProxyTokenPath(record.paths.root)))) {
        await this.ensureModelProxyTokenFile(record)
      }
      const sidecar = await this.options.docker.inspect(sidecarName)
      sidecarWasRunning = sidecar.state === 'running'
      const agentTunnel = await this.modelProxyAgentTunnelOptions(name, nextSpec, record.paths)
      const canUseCapabilityToken = nextSpec.modelProxy !== undefined && record.modelProxyCapabilityId !== undefined
      if (agentTunnel.agentSocketFile !== undefined || (sidecar.state === 'missing' && canUseCapabilityToken)) {
        await this.options.docker.removeContainer(sidecarName).catch(() => undefined)
        await this.ensureModelProxySidecarImage(image)
        await this.options.docker.createProxySidecar({
          containerName: sidecarName,
          sandboxName: name,
          image: this.options.modelProxy!.sidecarImage,
          networkName: record.networkName,
          socketPath: this.options.modelProxy!.socketPath,
          ...(record.modelProxyRoutes !== undefined && record.modelProxyRoutes.length > 0
            ? { capabilityRoutesFile: modelProxyRoutesPath(record.paths.root) }
            : canUseCapabilityToken
              ? { capabilityTokenFile: modelProxyTokenPath(record.paths.root) }
              : {}),
          ...agentTunnel,
          ...(this.options.modelProxy!.sidecarPort === undefined ? {} : { listenPort: this.options.modelProxy!.sidecarPort }),
          labels: await this.modelProxySidecarLabels(name),
        })
        sidecarWasRunning = false
      }
    }

    const suffix = `${String(Date.now())}-${randomUUID().slice(0, 8)}`
    const temporaryName = `she-${name}-recreate-${suffix}`
    const backupName = `she-${name}-old-${suffix}`
    const previousDescriptor = await readFile(record.paths.descriptor, 'utf8').catch(() => undefined)
    let temporaryCreated = false
    let oldRenamed = false
    let newRenamed = false
    try {
      await this.options.docker.createContainer(
        this.mainContainerSpec(name, nextSpec, record.paths, hostMounts, command, nextSpec.networkMode, temporaryName),
      )
      temporaryCreated = true
      const replacement = await this.options.docker.inspect(temporaryName)
      if (replacement.state !== 'running') {
        throw new BrokerError(
          'unavailable',
          `replacement container did not stay running${replacement.error === undefined ? '' : `: ${replacement.error}`}`,
        )
      }
      if (expectedBinary !== undefined && expectedBinary !== '') {
        const probe = await this.options.docker.exec(temporaryName, {
          command: ['sh', '-lc', `export HOME=/home/agent; export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/agent/.local/bin"; command -v ${expectedBinary}`],
          cwd: '/home/agent',
          timeoutMs: 30_000,
        })
        if (probe.exitCode !== 0) {
          throw new BrokerError(
            'unavailable',
            `replacement container cannot find Agent binary ${expectedBinary} after applying home mounts`,
          )
        }
      }
      await this.options.docker.stop(temporaryName)
      const previous = await this.options.docker.inspect(record.containerName)
      if (previous.state === 'unknown') {
        throw new BrokerError(
          'unavailable',
          `cannot inspect sandbox container before recreate swap: ${name}${previous.detail === undefined ? '' : `: ${previous.detail}`}`,
        )
      }
      if (previous.state === 'running') {
        throw new BrokerError('conflict', `sandbox container became running before recreate swap: ${name}`)
      }
      if (previous.state === 'stopped') {
        await this.options.docker.renameContainer(record.containerName, backupName)
        oldRenamed = true
      }
      // previous.state === 'missing': the old container is already gone
      // (for example after a policy-only detach); rename the replacement
      // directly into the stable name without trying to back up nothing.
      await this.options.docker.renameContainer(temporaryName, record.containerName)
      newRenamed = true
      temporaryCreated = false

      await writeFile(record.paths.descriptor, `${JSON.stringify({ schema: 1, spec: nextSpec, paths: record.paths }, null, 2)}\n`, { mode: 0o600 })
      const now = this.now()
      const {
        pendingRecreate: _clearedPendingRecreate,
        pendingRecreateReason: _clearedPendingRecreateReason,
        ...baseRecord
      } = record
      const nextRecord: BrokerSandboxRecord = {
        ...baseRecord,
        image: nextSpec.image,
        spec: nextSpec,
        ...(resolvedAgentImage === undefined ? {} : { agentImage: resolvedAgentImage }),
        updatedAt: now,
      }
      this.registry = {
        ...this.registry,
        sandboxes: this.registry.sandboxes.map(item => item.name === name ? nextRecord : item),
        updatedAt: now,
      }
      await this.store.save(this.registry)
      await this.audit.append('sandbox.container_recreated', {
        name,
        image: nextSpec.image,
        sharedMounts: (nextSpec.sharedMounts ?? []).map(mount => ({ resourceId: mount.resourceId, readOnly: mount.readOnly !== false })),
        ...(expectedBinary === undefined ? {} : { expectedBinary }),
        ...(resolvedAgentImage?.imageId === undefined ? {} : { agentImageId: resolvedAgentImage.imageId }),
        ...(resolvedAgentImage?.agentVersion === undefined ? {} : { agentImageVersion: resolvedAgentImage.agentVersion }),
        ...(agentImagePin === undefined ? {} : { agentImagePinned: true }),
        ...(resources === undefined ? {} : { resources }),
        ...(agentRuntime?.teamToolsPolicy === undefined ? {} : { teamToolsPolicy: agentRuntime.teamToolsPolicy }),
        ...(record.modelProxyCapabilityId === undefined ? {} : { capabilityId: record.modelProxyCapabilityId }),
      }, now)
      if (oldRenamed) {
        await this.options.docker.removeContainer(backupName).catch(() => undefined)
        oldRenamed = false
      }
      if (usesModelProxy && !sidecarWasRunning) {
        await this.options.docker.stop(sidecarName).catch(() => undefined)
      }
      return await this.viewOf(nextRecord)
    } catch (error) {
      if (newRenamed) {
        await this.options.docker.renameContainer(record.containerName, temporaryName).catch(() => undefined)
        if (oldRenamed) await this.options.docker.renameContainer(backupName, record.containerName).catch(() => undefined)
        await this.options.docker.removeContainer(temporaryName).catch(() => undefined)
      } else {
        if (oldRenamed) await this.options.docker.renameContainer(backupName, record.containerName).catch(() => undefined)
        if (temporaryCreated) await this.options.docker.removeContainer(temporaryName).catch(() => undefined)
      }
      if (previousDescriptor !== undefined) {
        await writeFile(record.paths.descriptor, previousDescriptor, { mode: 0o600 }).catch(() => undefined)
      }
      await this.audit.append('sandbox.container_recreate_failed', {
        name,
        image,
        error: error instanceof Error ? error.message : String(error),
      }, this.now()).catch(() => undefined)
      throw error
    }
  }

  /** Prepare route capabilities and non-secret Agent config for a same-family model-proxy update. */
  private async prepareModelProxySettingsUpdate(
    record: BrokerSandboxRecord,
    nextSpec: SandboxSpec,
    nextModelProxy: SandboxModelProxySpec,
  ): Promise<PreparedModelProxySettingsUpdate> {
    if (!isCredentialProxyMode(record.spec.networkMode)) {
      throw new BrokerError('invalid_request', 'modelProxy settings require an existing model-proxy or egress-proxy sandbox')
    }
    const provisioner = this.options.modelProxyProvisioner
    if (provisioner === undefined) {
      throw new BrokerError('unavailable', `model proxy capability provisioning is not configured for sandbox: ${record.name}`)
    }
    const nextRoutes = modelProxyRoutesOf(nextModelProxy)
    if (nextRoutes.length === 0) {
      throw new BrokerError('invalid_request', 'modelProxy settings must resolve to at least one route')
    }
    const previousRoutes = record.spec.modelProxy === undefined ? [] : modelProxyRoutesOf(record.spec.modelProxy)
    const oldCapabilityIds = [...new Set([
      ...(record.modelProxyCapabilityId === undefined ? [] : [record.modelProxyCapabilityId]),
      ...(record.modelProxyRoutes ?? []).map(route => route.capabilityId),
    ])]
    const tokenSnapshot = await snapshotTextFile(modelProxyTokenPath(record.paths.root))
    const routesSnapshot = await snapshotTextFile(modelProxyRoutesPath(record.paths.root))
    const agentConfigSnapshot = await snapshotAgentModelProxyConfig(record.paths.home)
    const previousRegistry = this.registry
    const issued: Array<{
      readonly routeId: string
      readonly provider: string
      readonly credentialId: string
      readonly provision: ModelProxyCapabilityProvision
    }> = []
    let agentConfig = record.modelProxyAgentConfig
    try {
      for (const route of nextRoutes) {
        const provision = await provisioner.issue({
          sandboxName: record.name,
          provider: route.provider,
          credentialId: route.credentialId,
          upstreamBaseUrl: route.upstreamBaseUrl,
          ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
          ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
          ...(route.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: route.allowedPathPrefixes }),
          ...(route.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
          ...(route.upstreamHeaders === undefined ? {} : { upstreamHeaders: route.upstreamHeaders }),
          ...(route.maxRequests === undefined ? {} : { maxRequests: route.maxRequests }),
          ...(route.maxRequestBytes === undefined ? {} : { maxRequestBytes: route.maxRequestBytes }),
          ...(route.maxTotalTokens === undefined ? {} : { maxTotalTokens: route.maxTotalTokens }),
          ...(route.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: route.maxEstimatedCostUsd }),
          ttlMs: route.ttlMs ?? nextModelProxy.ttlMs ?? DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS,
        })
        issued.push({
          routeId: route.id,
          provider: route.provider,
          credentialId: route.credentialId,
          provision,
        })
      }
      const first = issued[0]
      if (first === undefined) {
        throw new BrokerError('unavailable', 'model proxy capability issuance returned no routes')
      }
      await writeModelProxyRoutes(
        record.paths.root,
        issued.map(item => ({ id: item.routeId, token: item.provision.token })),
      )
      await writeModelProxyToken(record.paths.root, first.provision.token)
      const routeBindings = nextRoutes.map((route, index) => {
        const capability = issued[index]!
        return {
          id: route.id,
          provider: route.provider,
          credentialId: route.credentialId,
          endpoint: modelProxyRouteEndpoint(
            record.name,
            route.id,
            this.options.modelProxy?.sidecarPort,
            route.upstreamBaseUrl,
          ),
          ...(route.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
          ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
          ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
          ...(route.models === undefined ? {} : { models: route.models }),
          capabilityId: capability.provision.capabilityId,
        }
      })
      const firstBinding = routeBindings[0]!
      const binding = {
        endpoint: firstBinding.endpoint,
        provider: firstBinding.provider,
        credentialId: firstBinding.credentialId,
        capabilityId: firstBinding.capabilityId,
        ...(firstBinding.allowedModels === undefined ? {} : { allowedModels: firstBinding.allowedModels }),
        routes: routeBindings,
      }
      await writeModelProxyBinding(record.paths.home, binding)
      if (nextModelProxy.autoConfigureAgent === false) {
        agentConfig = {
          status: 'preserved',
          agentKind: record.spec.agentRuntime?.kind ?? record.spec.agentId,
          path: join(record.paths.home, '.config', 'she', 'model-proxy.json'),
          detail: 'autoConfigureAgent=false; project binding was updated but the Agent native config was preserved',
        }
      } else {
        agentConfig = await configureAgentForModelProxy({
          homeRoot: record.paths.home,
          agentKind: record.spec.agentRuntime?.kind ?? record.spec.agentId,
          endpoint: binding.endpoint,
          upstreamBaseUrl: nextModelProxy.upstreamBaseUrl,
          ...(nextModelProxy.defaultRouteId === undefined ? {} : { defaultRouteId: nextModelProxy.defaultRouteId }),
          ...(nextModelProxy.defaultModelId === undefined ? {} : { defaultModelId: nextModelProxy.defaultModelId }),
          ...(nextModelProxy.allowedModels === undefined ? {} : { allowedModels: nextModelProxy.allowedModels }),
          routes: routeBindings
            .filter(route => (route.allowedModels?.length ?? 0) > 0)
            .map(route => {
              const routeSpec = nextRoutes.find(candidate => candidate.id === route.id)
              return {
                id: route.id,
                provider: route.provider,
                ...(routeSpec?.upstreamBaseUrl === undefined ? {} : { upstreamBaseUrl: routeSpec.upstreamBaseUrl }),
                endpoint: route.endpoint,
                allowedModels: route.allowedModels ?? [],
                ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
                ...(route.models === undefined ? {} : { models: route.models }),
              }
            }),
        })
      }
      const now = this.now()
      const nextRecord: BrokerSandboxRecord = {
        ...record,
        spec: nextSpec,
        modelProxyCapabilityId: first.provision.capabilityId,
        modelProxyCapabilityExpiresAt: first.provision.expiresAt,
        modelProxyRoutes: issued.map(item => ({
          routeId: item.routeId,
          provider: item.provider,
          credentialId: item.credentialId,
          capabilityId: item.provision.capabilityId,
          expiresAt: item.provision.expiresAt,
        })),
        ...(agentConfig === undefined ? {} : { modelProxyAgentConfig: agentConfig }),
        updatedAt: now,
      }
      this.registry = {
        ...this.registry,
        sandboxes: this.registry.sandboxes.map(item => item.name === record.name ? nextRecord : item),
        updatedAt: now,
      }
      await this.store.save(this.registry)
      return {
        routeCountBefore: previousRoutes.length,
        routeCountAfter: nextRoutes.length,
        ...(agentConfig === undefined ? {} : { agentConfigStatus: agentConfig.status }),
        commit: async () => {
          for (const capabilityId of oldCapabilityIds) {
            if (issued.some(item => item.provision.capabilityId === capabilityId)) continue
            await provisioner.revoke(capabilityId).catch(async error => {
              await this.audit.append('sandbox.model_proxy_capability_revoke_failed', {
                name: record.name,
                capabilityId,
                error: error instanceof Error ? error.message : String(error),
              }, this.now()).catch(() => undefined)
            })
          }
          await this.audit.append('sandbox.model_proxy_config_updated', {
            name: record.name,
            routeCountBefore: previousRoutes.length,
            routeCountAfter: nextRoutes.length,
            provider: nextModelProxy.provider,
            credentialId: nextModelProxy.credentialId,
            capabilityId: first.provision.capabilityId,
            ...(agentConfig === undefined ? {} : { modelProxyAgentConfigStatus: agentConfig.status }),
          }, this.now()).catch(() => undefined)
        },
        rollback: async () => {
          const warnings: string[] = []
          for (const item of issued) {
            await provisioner.revoke(item.provision.capabilityId).catch(error => {
              warnings.push(`revoke_new_capability_failed:${item.provision.capabilityId}:${error instanceof Error ? error.message : String(error)}`)
            })
          }
          await restoreTextFile(routesSnapshot).catch(error => {
            warnings.push(`restore_model_proxy_routes_failed:${error instanceof Error ? error.message : String(error)}`)
          })
          await restoreTextFile(tokenSnapshot).catch(error => {
            warnings.push(`restore_model_proxy_token_failed:${error instanceof Error ? error.message : String(error)}`)
          })
          await agentConfigSnapshot.restore().catch(error => {
            warnings.push(`restore_agent_config_failed:${error instanceof Error ? error.message : String(error)}`)
          })
          this.registry = previousRegistry
          await this.store.save(previousRegistry).catch(error => {
            warnings.push(`restore_registry_failed:${error instanceof Error ? error.message : String(error)}`)
          })
          return warnings
        },
      }
    } catch (error) {
      for (const item of issued) await provisioner.revoke(item.provision.capabilityId).catch(() => undefined)
      await restoreTextFile(routesSnapshot).catch(() => undefined)
      await restoreTextFile(tokenSnapshot).catch(() => undefined)
      await agentConfigSnapshot.restore().catch(() => undefined)
      this.registry = previousRegistry
      await this.store.save(previousRegistry).catch(() => undefined)
      throw error instanceof BrokerError
        ? error
        : new BrokerError(
            'unavailable',
            `model proxy settings could not be applied: ${error instanceof Error ? error.message : String(error)}`,
          )
    }
  }

  /**
   * Transactionally migrate a sandbox between network families
   * (`none`, `egress`, `egress-proxy`, `model-proxy`).
   *
   * Persistent home/cache/workspace/shared data is reused in place. The old
   * container/network/sidecar stay authoritative until every preflight and
   * new capability issuance has succeeded; the cutover then rebuilds the
   * target network, sidecar, capability files and managed Agent config and
   * rolls the complete old topology back on any failure.
   */
  async migrateNetworkMode(
    name: string,
    input: SandboxNetworkMigrationRequest,
  ): Promise<SandboxNetworkMigrationResult> {
    const record = this.requireRecord(name)
    if (!isPlainObject(input)) throw new BrokerError('invalid_request', 'network migration input is required')
    const allowedInput = new Set([
      'networkMode', 'modelProxy', 'image', 'expectedBinary', 'agentImage', 'sharedMounts',
      'resources', 'agentRuntime', 'startAfterMigration',
    ])
    for (const key of Object.keys(input)) {
      if (!allowedInput.has(key)) {
        throw new BrokerError('invalid_request', `network migration field ${key} is not supported`)
      }
    }
    const targetMode = input.networkMode
    if (targetMode !== 'none' && targetMode !== 'egress' && targetMode !== 'egress-proxy' && targetMode !== 'model-proxy') {
      throw new BrokerError('invalid_request', 'networkMode must be none, egress, egress-proxy or model-proxy')
    }
    if (targetMode === record.spec.networkMode) {
      throw new BrokerError(
        'invalid_request',
        `sandbox is already in networkMode=${record.spec.networkMode}; use apply-settings for same-family changes`,
      )
    }
    if (input.startAfterMigration !== undefined && typeof input.startAfterMigration !== 'boolean') {
      throw new BrokerError('invalid_request', 'startAfterMigration must be a boolean')
    }

    const image = input.image === undefined ? record.image : String(input.image).trim()
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,299}$/.test(image)) {
      throw new BrokerError('invalid_request', 'image name is invalid')
    }
    const expectedBinary = input.expectedBinary === undefined ? undefined : String(input.expectedBinary).trim()
    if (expectedBinary !== undefined && expectedBinary !== '' && !/^[A-Za-z0-9._-]{1,64}$/.test(expectedBinary)) {
      throw new BrokerError('invalid_request', 'expectedBinary must be a simple executable name')
    }
    const explicitAgentImagePin = input.agentImage === undefined ? undefined : normalizeAgentImagePin(input.agentImage)
    const agentImagePin = explicitAgentImagePin
      ?? (image === record.image ? normalizeAgentImagePin(record.spec.agentImage) : undefined)
    const sharedMounts = input.sharedMounts === undefined
      ? record.spec.sharedMounts
      : this.normalizeSharedMounts(input.sharedMounts)
    const resources = input.resources === undefined ? record.spec.resources : normalizeSandboxResources(input.resources)
    let nextAgentRuntime = record.spec.agentRuntime
    if (input.agentRuntime !== undefined) {
      const patch = normalizeAgentRuntimePolicyPatch(input.agentRuntime)
      if (nextAgentRuntime === undefined) {
        throw new BrokerError('invalid_request', 'agentRuntime.teamToolsPolicy cannot be applied to a sandbox without agentRuntime')
      }
      const { teamToolsPolicy: _previousTeamToolsPolicy, ...rest } = nextAgentRuntime
      nextAgentRuntime = patch.teamToolsPolicy === undefined
        ? rest
        : { ...rest, teamToolsPolicy: patch.teamToolsPolicy }
    }

    const requestedModelProxy = input.modelProxy === undefined
      ? undefined
      : normalizeModelProxySetting(input.modelProxy)
    if (!isCredentialProxyMode(targetMode) && requestedModelProxy !== undefined) {
      throw new BrokerError(
        'invalid_request',
        'network migration modelProxy is only valid when target networkMode is model-proxy or egress-proxy',
      )
    }
    let targetModelProxy: SandboxModelProxySpec | undefined
    if (isCredentialProxyMode(targetMode)) {
      targetModelProxy = requestedModelProxy
        ?? (isCredentialProxyMode(record.spec.networkMode) ? record.spec.modelProxy : undefined)
      if (targetModelProxy === undefined) {
        throw new BrokerError(
          'invalid_request',
          'network migration into egress-proxy/model-proxy requires modelProxy configuration',
        )
      }
      targetModelProxy = normalizeModelProxySpec(targetModelProxy)
      if (this.options.modelProxy === undefined || this.options.modelProxy.sidecarImage.trim() === '') {
        throw new BrokerError('unavailable', 'model-proxy network mode requires broker model proxy configuration')
      }
      if (this.options.modelProxyProvisioner === undefined) {
        throw new BrokerError('unavailable', 'automatic model proxy provisioning is not configured')
      }
      await assertModelProxySocket(this.options.modelProxy.socketPath)
    }

    const { modelProxy: _oldModelProxy, ...sourceBase } = specWithoutAgentImage(record.spec)
    const nextSpec: SandboxSpec = {
      ...sourceBase,
      image,
      networkMode: targetMode,
      ...(sharedMounts === undefined ? {} : { sharedMounts }),
      ...(resources === undefined ? {} : { resources }),
      ...(nextAgentRuntime === undefined ? {} : { agentRuntime: nextAgentRuntime }),
      ...(targetModelProxy === undefined ? {} : { modelProxy: targetModelProxy }),
      ...(agentImagePin === undefined ? {} : { agentImage: agentImagePin }),
    }
    if (targetMode === 'none' && nextSpec.agentRuntime !== undefined) {
      throw new BrokerError('invalid_request', 'networkMode=none is incompatible with agentRuntime; keep egress or remove agentRuntime first')
    }
    assertModelProxySpec(nextSpec)
    const command = assertCommand(nextSpec.command)
    this.assertSharedMountPolicy(nextSpec, name)
    const hostMounts = await this.resolveSandboxMounts(nextSpec, record.paths.scratch)

    const inspectedImage = await this.options.docker.inspectImage(image)
    if (agentImagePin !== undefined && inspectedImage === undefined) {
      throw new BrokerError('invalid_request', `image is not available locally for identity pinning: ${image}`)
    }
    const resolvedAgentImage = inspectedImage === undefined
      ? undefined
      : agentImageMetadataOf({
          imageId: inspectedImage.imageId,
          ...(inspectedImage.repoDigests.length === 0 ? {} : { imageDigest: inspectedImage.repoDigests[0] }),
          labels: inspectedImage.labels,
        })
    const imagePinIssues = agentImagePinIssues(agentImagePin, resolvedAgentImage)
    if (imagePinIssues.length > 0) {
      throw new BrokerError('invalid_request', `agent image identity check failed: ${imagePinIssues.join('; ')}`)
    }

    const beforeSharedMounts = (record.spec.sharedMounts ?? []).map(mount => ({ ...mount }))
    const afterSharedMounts = (nextSpec.sharedMounts ?? []).map(mount => ({ ...mount }))
    const previousRoutes = modelProxyRoutesOf(record.spec.modelProxy)
    const targetRoutes = modelProxyRoutesOf(targetModelProxy)
    const routeCountBefore = previousRoutes.length
    const routeCountAfter = targetRoutes.length
    const oldProxyJson = record.spec.modelProxy === undefined
      ? undefined
      : stableJson(normalizeModelProxySpec(record.spec.modelProxy))
    const newProxyJson = nextSpec.modelProxy === undefined
      ? undefined
      : stableJson(normalizeModelProxySpec(nextSpec.modelProxy))
    const appliedChanges: string[] = ['networkMode']
    if (image !== record.image) appliedChanges.push('image')
    if (explicitAgentImagePin !== undefined && JSON.stringify(explicitAgentImagePin) !== JSON.stringify(record.spec.agentImage)) {
      appliedChanges.push('agentImage')
    }
    if (expectedBinary !== undefined && expectedBinary !== '') appliedChanges.push('expectedBinary')
    if (resources !== undefined && stableJson(resources) !== stableJson(record.spec.resources ?? {})) {
      appliedChanges.push('resources')
    }
    if (sharedMounts !== undefined && stableJson(sharedMounts) !== stableJson(beforeSharedMounts)) {
      appliedChanges.push('sharedMounts')
    }
    if (nextAgentRuntime?.teamToolsPolicy !== record.spec.agentRuntime?.teamToolsPolicy) {
      appliedChanges.push('agentRuntime.teamToolsPolicy')
    }
    if (oldProxyJson !== newProxyJson) appliedChanges.push('modelProxy')
    if (record.pendingRecreate === true) appliedChanges.push('pendingRecreate')

    const preservedData = [
      '/home/agent',
      '/cache',
      '/inbox',
      '/outbox',
      '/workspace',
      ...new Set([
        ...beforeSharedMounts.map(mount => `/shared/${mount.resourceId}`),
        ...afterSharedMounts.map(mount => `/shared/${mount.resourceId}`),
      ]),
    ]

    const mainBefore = await this.options.docker.inspect(record.containerName)
    if (mainBefore.state === 'unknown') {
      throw new BrokerError('unavailable', `cannot inspect sandbox before network migration: ${name}`)
    }
    const oldMainExisted = mainBefore.state !== 'missing'
    const oldMainWasRunning = mainBefore.state === 'running'
    const sidecarName = modelProxyContainerName(name)
    let sidecarBefore: DockerInspectResult | undefined
    if (isCredentialProxyMode(record.spec.networkMode)) {
      sidecarBefore = await this.options.docker.inspect(sidecarName)
      if (sidecarBefore.state === 'unknown') {
        throw new BrokerError('unavailable', `cannot inspect model-proxy sidecar before migration: ${name}`)
      }
    }
    const oldSidecarExisted = sidecarBefore !== undefined && sidecarBefore.state !== 'missing'
    const oldSidecarWasRunning = sidecarBefore?.state === 'running'

    const oldCapabilityIds = [...new Set([
      ...(record.modelProxyCapabilityId === undefined ? [] : [record.modelProxyCapabilityId]),
      ...(record.modelProxyRoutes ?? []).map(route => route.capabilityId),
    ])]
    const previousRegistry = this.registry
    const descriptorSnapshot = await snapshotTextFile(record.paths.descriptor)
    const routesSnapshot = await snapshotTextFile(modelProxyRoutesPath(record.paths.root))
    const tokenSnapshot = await snapshotTextFile(modelProxyTokenPath(record.paths.root))
    const agentConfigSnapshot = await snapshotAgentModelProxyConfig(record.paths.home)
    const oldHostMounts = oldMainExisted
      ? await this.resolveSandboxMounts(record.spec, record.paths.scratch)
      : undefined
    const oldCommand = assertCommand(record.spec.command)
    const oldAgentTunnel = isCredentialProxyMode(record.spec.networkMode) && oldSidecarExisted
      ? await this.modelProxyAgentTunnelOptions(name, record.spec, record.paths)
      : undefined
    const targetAgentTunnel = isCredentialProxyMode(targetMode)
      ? await this.modelProxyAgentTunnelOptions(name, nextSpec, record.paths)
      : undefined

    if (isCredentialProxyMode(targetMode)) {
      await this.ensureModelProxySidecarImage(image)
    }

    const newProvisions: Array<{
      readonly routeId: string
      readonly provider: string
      readonly credentialId: string
      readonly provision: ModelProxyCapabilityProvision
    }> = []
    if (isCredentialProxyMode(targetMode)) {
      try {
        for (const route of targetRoutes) {
          const provision = await this.options.modelProxyProvisioner!.issue({
            sandboxName: name,
            provider: route.provider,
            credentialId: route.credentialId,
            upstreamBaseUrl: route.upstreamBaseUrl,
            ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
            ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
            ...(route.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: route.allowedPathPrefixes }),
            ...(route.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
            ...(route.upstreamHeaders === undefined ? {} : { upstreamHeaders: route.upstreamHeaders }),
            ...(route.maxRequests === undefined ? {} : { maxRequests: route.maxRequests }),
            ...(route.maxRequestBytes === undefined ? {} : { maxRequestBytes: route.maxRequestBytes }),
            ...(route.maxTotalTokens === undefined ? {} : { maxTotalTokens: route.maxTotalTokens }),
            ...(route.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: route.maxEstimatedCostUsd }),
            ttlMs: route.ttlMs ?? targetModelProxy?.ttlMs ?? DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS,
          })
          newProvisions.push({
            routeId: route.id,
            provider: route.provider,
            credentialId: route.credentialId,
            provision,
          })
        }
      } catch (error) {
        for (const item of newProvisions) {
          await this.options.modelProxyProvisioner?.revoke(item.provision.capabilityId).catch(() => undefined)
        }
        throw error instanceof BrokerError
          ? error
          : new BrokerError('unavailable', `model proxy capabilities could not be issued: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    const warnings: string[] = []
    let cutover = false
    let rollbackPerformed = false
    let sidecarRecreated = false
    let agentConfigStatus: SandboxModelProxyAgentConfigView['status'] | undefined
    let response: SandboxNetworkMigrationResult | undefined

    try {
      cutover = true
      // Tear down the old sidecar/container/network only after every
      // non-destructive preflight and capability issue has succeeded.
      await this.options.docker.removeContainer(sidecarName).catch(() => undefined)
      if (oldMainExisted) await this.options.docker.removeContainer(record.containerName)
      if (isCredentialProxyMode(record.spec.networkMode) || isCredentialProxyMode(targetMode)) {
        await this.options.docker.removeNetwork(record.networkName)
      }
      await removeModelProxyAgentSocket(record.paths.root, this.options.modelProxy?.agentSocketRoot).catch(() => undefined)

      let nextAgentConfig: SandboxModelProxyAgentConfigView | undefined
      if (isCredentialProxyMode(targetMode)) {
        await this.options.docker.createNetwork(record.networkName, { internal: targetMode === 'model-proxy' })
        await removeModelProxyToken(record.paths.root)
        const first = newProvisions[0]
        if (first === undefined) throw new BrokerError('unavailable', 'model proxy capability issuance returned no routes')
        await writeModelProxyRoutes(
          record.paths.root,
          newProvisions.map(item => ({ id: item.routeId, token: item.provision.token })),
        )
        await writeModelProxyToken(record.paths.root, first.provision.token)
        const routeBindings = targetRoutes.map((route, index) => {
          const capability = newProvisions[index]!
          return {
            id: route.id,
            provider: route.provider,
            credentialId: route.credentialId,
            endpoint: modelProxyRouteEndpoint(
              name,
              route.id,
              this.options.modelProxy?.sidecarPort,
              route.upstreamBaseUrl,
            ),
            ...(route.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
            ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
            ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
            ...(route.models === undefined ? {} : { models: route.models }),
            capabilityId: capability.provision.capabilityId,
          }
        })
        const firstBinding = routeBindings[0]!
        await writeModelProxyBinding(record.paths.home, {
          endpoint: firstBinding.endpoint,
          provider: firstBinding.provider,
          credentialId: firstBinding.credentialId,
          capabilityId: firstBinding.capabilityId,
          ...(firstBinding.allowedModels === undefined ? {} : { allowedModels: firstBinding.allowedModels }),
          routes: routeBindings,
        })
        if (targetModelProxy?.autoConfigureAgent !== false) {
          const configuredUpstream = targetModelProxy?.upstreamBaseUrl ?? targetRoutes[0]?.upstreamBaseUrl
          nextAgentConfig = await configureAgentForModelProxy({
            homeRoot: record.paths.home,
            agentKind: nextSpec.agentRuntime?.kind ?? nextSpec.agentId,
            endpoint: firstBinding.endpoint,
            ...(configuredUpstream === undefined ? {} : { upstreamBaseUrl: configuredUpstream }),
            ...(targetModelProxy?.defaultRouteId === undefined ? {} : { defaultRouteId: targetModelProxy.defaultRouteId }),
            ...(targetModelProxy?.defaultModelId === undefined ? {} : { defaultModelId: targetModelProxy.defaultModelId }),
            ...(targetModelProxy?.allowedModels === undefined ? {} : { allowedModels: targetModelProxy.allowedModels }),
            routes: routeBindings
              .filter(route => (route.allowedModels?.length ?? 0) > 0)
              .map(route => {
                const routeSpec = targetRoutes.find(candidate => candidate.id === route.id)
                return {
                  id: route.id,
                  provider: route.provider,
                  ...(routeSpec?.upstreamBaseUrl === undefined ? {} : { upstreamBaseUrl: routeSpec.upstreamBaseUrl }),
                  endpoint: route.endpoint,
                  allowedModels: route.allowedModels ?? [],
                  ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
                  ...(route.models === undefined ? {} : { models: route.models }),
                }
              }),
          })
        } else {
          nextAgentConfig = {
            status: 'preserved',
            agentKind: nextSpec.agentRuntime?.kind ?? nextSpec.agentId,
            path: join(record.paths.home, '.config', 'she', 'model-proxy.json'),
            detail: 'autoConfigureAgent=false; binding was updated but the Agent native config was preserved',
          }
        }
        await this.options.docker.createContainer(
          this.mainContainerSpec(name, nextSpec, record.paths, hostMounts, command),
        )
        const mainCreated = await this.options.docker.inspect(record.containerName)
        if (mainCreated.state !== 'running') {
          throw new BrokerError(
            'unavailable',
            `migrated sandbox container did not stay running${mainCreated.error === undefined ? '' : `: ${mainCreated.error}`}`,
          )
        }
        await this.options.docker.createProxySidecar({
          containerName: sidecarName,
          sandboxName: name,
          image: this.options.modelProxy!.sidecarImage,
          networkName: record.networkName,
          socketPath: this.options.modelProxy!.socketPath,
          capabilityRoutesFile: modelProxyRoutesPath(record.paths.root),
          ...(targetAgentTunnel ?? {}),
          ...(this.options.modelProxy!.sidecarPort === undefined ? {} : { listenPort: this.options.modelProxy!.sidecarPort }),
          labels: await this.modelProxySidecarLabels(name),
        })
        const sidecarCreated = await this.options.docker.inspect(sidecarName)
        if (sidecarCreated.state !== 'running') {
          throw new BrokerError(
            'unavailable',
            `migrated model-proxy sidecar did not stay running${sidecarCreated.error === undefined ? '' : `: ${sidecarCreated.error}`}`,
          )
        }
        sidecarRecreated = true
      } else {
        await removeModelProxyToken(record.paths.root)
        const cleanup = await cleanupAgentForModelProxy({
          homeRoot: record.paths.home,
          agentKind: nextSpec.agentRuntime?.kind ?? nextSpec.agentId,
          ...(record.spec.modelProxy === undefined ? {} : { modelProxy: record.spec.modelProxy }),
        })
        agentConfigStatus = cleanup.status
        if (cleanup.status === 'failed') {
          throw new BrokerError('unavailable', cleanup.detail ?? 'managed Agent model-proxy config cleanup failed')
        }
        await this.options.docker.createContainer(
          this.mainContainerSpec(name, nextSpec, record.paths, hostMounts, command),
        )
        const mainCreated = await this.options.docker.inspect(record.containerName)
        if (mainCreated.state !== 'running') {
          throw new BrokerError(
            'unavailable',
            `migrated sandbox container did not stay running${mainCreated.error === undefined ? '' : `: ${mainCreated.error}`}`,
          )
        }
      }
      if (nextAgentConfig !== undefined) agentConfigStatus = nextAgentConfig.status

      if (expectedBinary !== undefined && expectedBinary !== '') {
        const probe = await this.options.docker.exec(record.containerName, {
          command: ['sh', '-lc', `export HOME=/home/agent; export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/agent/.local/bin"; command -v ${expectedBinary}`],
          cwd: '/home/agent',
          timeoutMs: 30_000,
        })
        if (probe.exitCode !== 0) {
          throw new BrokerError(
            'unavailable',
            `migrated sandbox cannot find Agent binary ${expectedBinary} in the preserved home/PATH`,
          )
        }
      }

      if (input.startAfterMigration === false) {
        if (isCredentialProxyMode(targetMode)) await this.options.docker.stop(sidecarName)
        await this.options.docker.stop(record.containerName)
      }

      const {
        modelProxyCapabilityId: _oldCapabilityId,
        modelProxyCapabilityExpiresAt: _oldCapabilityExpiresAt,
        modelProxyRoutes: _oldCapabilityRoutes,
        modelProxyAgentConfig: _oldAgentConfig,
        pendingRecreate: _oldPendingRecreate,
        pendingRecreateReason: _oldPendingRecreateReason,
        ...baseRecord
      } = record
      const firstNew = newProvisions[0]
      const nextRecord: BrokerSandboxRecord = {
        ...baseRecord,
        image,
        spec: nextSpec,
        ...(resolvedAgentImage === undefined
          ? (image === record.image && record.agentImage !== undefined ? { agentImage: record.agentImage } : {})
          : { agentImage: resolvedAgentImage }),
        ...(firstNew === undefined ? {} : {
          modelProxyCapabilityId: firstNew.provision.capabilityId,
          modelProxyCapabilityExpiresAt: firstNew.provision.expiresAt,
          modelProxyRoutes: newProvisions.map(item => ({
            routeId: item.routeId,
            provider: item.provider,
            credentialId: item.credentialId,
            capabilityId: item.provision.capabilityId,
            expiresAt: item.provision.expiresAt,
          })),
        }),
        ...(nextAgentConfig === undefined ? {} : { modelProxyAgentConfig: nextAgentConfig }),
        updatedAt: this.now(),
      }
      await writeFile(
        record.paths.descriptor,
        `${JSON.stringify({ schema: 1, spec: nextSpec, paths: record.paths }, null, 2)}\n`,
        { mode: 0o600 },
      )
      this.registry = {
        ...this.registry,
        sandboxes: this.registry.sandboxes.map(item => item.name === name ? nextRecord : item),
        updatedAt: nextRecord.updatedAt,
      }
      await this.store.save(this.registry)

      // Build the response (including live container inspection) before the
      // old capabilities are revoked. Nothing after revocation is allowed to
      // throw back into the rollback branch, because rollback must only ever
      // run while the old capability set is still valid.
      const proxyResult = isCredentialProxyMode(record.spec.networkMode) || isCredentialProxyMode(targetMode)
        ? {
            modeBefore: record.spec.networkMode,
            modeAfter: targetMode,
            changed: true,
            routeCountBefore,
            routeCountAfter,
            capabilityReissued: newProvisions.length > 0,
            sidecarRecreated,
            ...(agentConfigStatus === undefined ? {} : { agentConfigStatus }),
          }
        : undefined
      const recreatedItems = ['main-container', ...(sidecarRecreated ? ['model-proxy-sidecar'] : [])]
      const sandboxView = await this.viewOf(nextRecord)
      response = {
        status: 'migrated',
        sandbox: sandboxView,
        modeBefore: record.spec.networkMode,
        modeAfter: targetMode,
        appliedChanges,
        preservedData,
        recreated: recreatedItems,
        ...(nextRecord.agentImage === undefined ? {} : { image: nextRecord.agentImage }),
        sharedMounts: { before: beforeSharedMounts, after: afterSharedMounts, refreshed: false },
        ...(proxyResult === undefined ? {} : { proxy: proxyResult }),
        sessionsInvalidated: true,
        warnings,
        rollbackPerformed: false,
      }

      for (const capabilityId of oldCapabilityIds) {
        if (newProvisions.some(item => item.provision.capabilityId === capabilityId)) continue
        await this.options.modelProxyProvisioner?.revoke(capabilityId).catch(async error => {
          await this.audit.append('sandbox.model_proxy_capability_revoke_failed', {
            name,
            capabilityId,
            error: error instanceof Error ? error.message : String(error),
          }, this.now()).catch(() => undefined)
        })
      }
      await this.audit.append('sandbox.network_migrated', {
        name,
        modeBefore: record.spec.networkMode,
        modeAfter: targetMode,
        changes: appliedChanges,
        routeCountBefore,
        routeCountAfter,
        capabilityReissued: newProvisions.length > 0,
        sidecarRecreated,
        ...(agentConfigStatus === undefined ? {} : { modelProxyAgentConfigStatus: agentConfigStatus }),
        ...(resolvedAgentImage?.imageId === undefined ? {} : { agentImageId: resolvedAgentImage.imageId }),
        ...(resolvedAgentImage?.agentVersion === undefined ? {} : { agentImageVersion: resolvedAgentImage.agentVersion }),
      }, this.now()).catch(() => undefined)
    } catch (error) {
      const rollbackWarnings: string[] = []
      for (const item of newProvisions) {
        await this.options.modelProxyProvisioner?.revoke(item.provision.capabilityId).catch(revokeError => {
          rollbackWarnings.push(`revoke_new_capability_failed:${item.provision.capabilityId}:${revokeError instanceof Error ? revokeError.message : String(revokeError)}`)
        })
      }
      if (cutover) {
        await this.options.docker.removeContainer(sidecarName).catch(removeError => {
          rollbackWarnings.push(`remove_target_sidecar_failed:${removeError instanceof Error ? removeError.message : String(removeError)}`)
        })
        await this.options.docker.removeContainer(record.containerName).catch(removeError => {
          rollbackWarnings.push(`remove_target_container_failed:${removeError instanceof Error ? removeError.message : String(removeError)}`)
        })
        if (isCredentialProxyMode(record.spec.networkMode) || isCredentialProxyMode(targetMode)) {
          await this.options.docker.removeNetwork(record.networkName).catch(removeError => {
            rollbackWarnings.push(`remove_target_network_failed:${removeError instanceof Error ? removeError.message : String(removeError)}`)
          })
        }
        await removeModelProxyToken(record.paths.root).catch(removeError => {
          rollbackWarnings.push(`remove_target_token_files_failed:${removeError instanceof Error ? removeError.message : String(removeError)}`)
        })
        await restoreTextFile(routesSnapshot).catch(restoreError => {
          rollbackWarnings.push(`restore_model_proxy_routes_failed:${restoreError instanceof Error ? restoreError.message : String(restoreError)}`)
        })
        await restoreTextFile(tokenSnapshot).catch(restoreError => {
          rollbackWarnings.push(`restore_model_proxy_token_failed:${restoreError instanceof Error ? restoreError.message : String(restoreError)}`)
        })
        await agentConfigSnapshot.restore().catch(restoreError => {
          rollbackWarnings.push(`restore_agent_config_failed:${restoreError instanceof Error ? restoreError.message : String(restoreError)}`)
        })
        await restoreTextFile(descriptorSnapshot).catch(restoreError => {
          rollbackWarnings.push(`restore_descriptor_failed:${restoreError instanceof Error ? restoreError.message : String(restoreError)}`)
        })
        await removeModelProxyAgentSocket(record.paths.root, this.options.modelProxy?.agentSocketRoot).catch(() => undefined)
        this.registry = previousRegistry
        await this.store.save(previousRegistry).catch(saveError => {
          rollbackWarnings.push(`restore_registry_failed:${saveError instanceof Error ? saveError.message : String(saveError)}`)
        })
        try {
          if (isCredentialProxyMode(record.spec.networkMode)) {
            await this.options.docker.createNetwork(record.networkName, {
              internal: record.spec.networkMode === 'model-proxy',
            })
          }
          if (oldMainExisted && oldHostMounts !== undefined) {
            await this.options.docker.createContainer(
              this.mainContainerSpec(name, record.spec, record.paths, oldHostMounts, oldCommand, record.spec.networkMode),
            )
            if (!oldMainWasRunning) await this.options.docker.stop(record.containerName)
          }
          if (isCredentialProxyMode(record.spec.networkMode) && oldSidecarExisted && this.options.modelProxy !== undefined) {
            const canUseCapabilityToken = record.spec.modelProxy !== undefined && record.modelProxyCapabilityId !== undefined
            await this.options.docker.createProxySidecar({
              containerName: sidecarName,
              sandboxName: name,
              image: this.options.modelProxy.sidecarImage,
              networkName: record.networkName,
              socketPath: this.options.modelProxy.socketPath,
              ...(record.modelProxyRoutes !== undefined && record.modelProxyRoutes.length > 0
                ? { capabilityRoutesFile: modelProxyRoutesPath(record.paths.root) }
                : canUseCapabilityToken
                  ? { capabilityTokenFile: modelProxyTokenPath(record.paths.root) }
                  : {}),
              ...(oldAgentTunnel ?? {}),
              ...(this.options.modelProxy.sidecarPort === undefined ? {} : { listenPort: this.options.modelProxy.sidecarPort }),
              labels: await this.modelProxySidecarLabels(name),
            })
            if (!oldSidecarWasRunning) await this.options.docker.stop(sidecarName)
          }
          rollbackPerformed = true
          await this.audit.append('sandbox.rollback', {
            name,
            reason: 'network_migration_failed',
            modeBefore: record.spec.networkMode,
            modeAfter: targetMode,
          }, this.now()).catch(() => undefined)
        } catch (rollbackError) {
          const detail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
          rollbackWarnings.push(`rollback_failed:${detail}`)
          await this.audit.append('sandbox.network_migration_rollback_failed', {
            name,
            modeBefore: record.spec.networkMode,
            modeAfter: targetMode,
            error: detail,
          }, this.now()).catch(() => undefined)
          await this.audit.append('sandbox.rollback_failed', {
            name,
            reason: 'network_migration_failed',
            error: detail,
          }, this.now()).catch(() => undefined)
        }
      }
      warnings.push(...rollbackWarnings.slice(0, 8))
      await this.audit.append('sandbox.network_migration_failed', {
        name,
        modeBefore: record.spec.networkMode,
        modeAfter: targetMode,
        error: error instanceof Error ? error.message : String(error),
        rollbackPerformed,
      }, this.now()).catch(() => undefined)
      throw error
    }
    if (response === undefined) {
      throw new BrokerError('unavailable', `network migration produced no result for ${name}`)
    }
    return response
  }

  /**
   * Apply container-level settings as one preflight/apply/verify/rollback unit.
   * Network-family migrations are intentionally rejected here (they require a
   * separate reversible migration path).
   */
  async applySettings(name: string, input: SandboxApplySettingsRequest): Promise<SandboxApplySettingsResult> {
    const record = this.requireRecord(name)
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new BrokerError('invalid_request', 'apply-settings input is required')
    }
    const rawSettings = (input as { readonly settings?: unknown }).settings
    if (typeof rawSettings !== 'object' || rawSettings === null || Array.isArray(rawSettings)) {
      throw new BrokerError('invalid_request', 'settings must be an object')
    }
    const settings = rawSettings as Record<string, unknown>
    const allowedSettings = new Set(['image', 'expectedBinary', 'agentImage', 'sharedMounts', 'resources', 'agentRuntime', 'modelProxy'])
    for (const key of Object.keys(settings)) {
      if (!allowedSettings.has(key)) {
        throw new BrokerError('invalid_request', `settings.${key} is not supported; network migrations require a separate apply path`)
      }
    }
    if (input.startAfterApply !== undefined && typeof input.startAfterApply !== 'boolean') {
      throw new BrokerError('invalid_request', 'startAfterApply must be a boolean')
    }
    if (input.forceRecreate !== undefined && typeof input.forceRecreate !== 'boolean') {
      throw new BrokerError('invalid_request', 'forceRecreate must be a boolean')
    }
    const forceRecreate = input.forceRecreate === true
    const image = settings.image === undefined ? undefined : String(settings.image).trim()
    if (image !== undefined && image === '') throw new BrokerError('invalid_request', 'settings.image must not be empty')
    const expectedBinary = settings.expectedBinary === undefined ? undefined : String(settings.expectedBinary).trim()
    if (expectedBinary !== undefined && expectedBinary !== '' && !/^[A-Za-z0-9._-]{1,64}$/.test(expectedBinary)) {
      throw new BrokerError('invalid_request', 'settings.expectedBinary must be a simple executable name')
    }
    const agentImage = settings.agentImage === undefined ? undefined : normalizeAgentImagePin(settings.agentImage)
    const requestedSharedMounts = settings.sharedMounts === undefined
      ? undefined
      : this.normalizeSharedMounts(settings.sharedMounts as readonly SandboxSharedMount[])
    const resources = settings.resources === undefined ? undefined : normalizeSandboxResources(settings.resources)
    const runtimePatch = settings.agentRuntime === undefined
      ? undefined
      : normalizeAgentRuntimePolicyPatch(settings.agentRuntime)
    if (runtimePatch !== undefined && record.spec.agentRuntime === undefined) {
      throw new BrokerError('invalid_request', 'agentRuntime.teamToolsPolicy cannot be applied to a sandbox without agentRuntime')
    }
    const modelProxy = settings.modelProxy === undefined
      ? undefined
      : normalizeModelProxySetting(settings.modelProxy)
    if (modelProxy !== undefined) {
      if (!isCredentialProxyMode(record.spec.networkMode)) {
        throw new BrokerError(
          'invalid_request',
          'settings.modelProxy is only valid for model-proxy or egress-proxy sandboxes; network-mode changes require the migration path',
        )
      }
      assertModelProxySpec({ ...record.spec, modelProxy })
    }
    const modelProxyChanged = modelProxy !== undefined
      && stableJson(normalizeModelProxySpec(modelProxy)) !== stableJson(record.spec.modelProxy)
    const expectedSidecarImage = this.options.modelProxy?.sidecarImage.trim()
    const sidecarName = modelProxyContainerName(name)
    let sidecarBeforeState: DockerInspectResult['state'] = 'missing'
    let sidecarBeforeImage: string | undefined
    if (isCredentialProxyMode(record.spec.networkMode)) {
      const sidecarBefore = await this.options.docker.inspect(sidecarName)
      sidecarBeforeState = sidecarBefore.state
      sidecarBeforeImage = sidecarBefore.image
    }
    const sidecarImageDrift = isCredentialProxyMode(record.spec.networkMode)
      && sidecarBeforeState !== 'missing'
      && sidecarBeforeImage !== undefined
      && expectedSidecarImage !== undefined
      && expectedSidecarImage !== ''
      && sidecarBeforeImage !== expectedSidecarImage

    const beforeSharedMounts = (record.spec.sharedMounts ?? []).map(mount => ({ ...mount }))
    const appliedChanges: string[] = []
    if (image !== undefined && image !== record.image) appliedChanges.push('image')
    if (agentImage !== undefined && JSON.stringify(agentImage) !== JSON.stringify(record.spec.agentImage)) {
      appliedChanges.push('agentImage')
    }
    if (expectedBinary !== undefined && expectedBinary !== '') appliedChanges.push('expectedBinary')
    if (resources !== undefined && JSON.stringify(resources) !== JSON.stringify(record.spec.resources ?? {})) {
      appliedChanges.push('resources')
    }
    if (requestedSharedMounts !== undefined
      && JSON.stringify(requestedSharedMounts) !== JSON.stringify(beforeSharedMounts)) {
      appliedChanges.push('sharedMounts')
    }
    if (runtimePatch?.teamToolsPolicy !== undefined
      && runtimePatch.teamToolsPolicy !== record.spec.agentRuntime?.teamToolsPolicy) {
      appliedChanges.push('agentRuntime.teamToolsPolicy')
    }
    if (modelProxyChanged) appliedChanges.push('modelProxy')
    if (sidecarImageDrift) appliedChanges.push('modelProxySidecarImage')
    if (record.pendingRecreate === true) appliedChanges.push('pendingRecreate')

    // Persisted dsh sessions record the concrete provider key and model. When
    // the managed route set changes (for example one route -> two routes flips
    // `she-proxy` to `she-proxy-<routeId>`), resuming an old session fails with
    // "no adapter registered for provider". Treat provider/model-set changes
    // like other session-invalidating container settings. Quota-only changes
    // produce the same signature and keep existing sessions alive.
    const sessionRoutesBefore = modelProxyAgentConfigInput(name, record.spec.modelProxy, this.options.modelProxy?.sidecarPort)
    const sessionRoutesAfter = modelProxyAgentConfigInput(name, modelProxy ?? record.spec.modelProxy, this.options.modelProxy?.sidecarPort)
    const modelProxySessionChanged = modelProxyChanged
      && sessionRoutesBefore !== undefined
      && sessionRoutesAfter !== undefined
      && agentModelProxySessionSignature(sessionRoutesBefore) !== agentModelProxySessionSignature(sessionRoutesAfter)

    // Inspect before deciding whether this is a no-op. An explicitly missing
    // container (or an explicit forceRecreate request from the rebuild wizard)
    // must still be recreated even when no spec field changed; otherwise the
    // UI's “应用设置并重建” action silently does nothing.
    const state = await this.options.docker.inspect(record.containerName)
    if (state.state === 'unknown') {
      throw new BrokerError('unavailable', `cannot inspect sandbox before apply-settings: ${name}`)
    }
    if (forceRecreate) appliedChanges.push('forceRecreate')
    else if (state.state === 'missing' && appliedChanges.length === 0) appliedChanges.push('missingContainer')

    const preservedData = [
      '/home/agent',
      '/cache',
      '/inbox',
      '/outbox',
      '/workspace',
      ...new Set([
        ...beforeSharedMounts.map(mount => `/shared/${mount.resourceId}`),
        ...(requestedSharedMounts ?? []).map(mount => `/shared/${mount.resourceId}`),
      ]),
    ]
    const routeCountBefore = record.spec.modelProxy === undefined
      ? 0
      : modelProxyRoutesOf(record.spec.modelProxy).length
    if (appliedChanges.length === 0) {
      const unchangedProxy = isCredentialProxyMode(record.spec.networkMode)
        ? {
            modeBefore: record.spec.networkMode,
            modeAfter: record.spec.networkMode,
            changed: false,
            routeCountBefore,
            routeCountAfter: routeCountBefore,
            capabilityReissued: false,
            sidecarRecreated: false,
            ...(record.modelProxyAgentConfig?.status === undefined
              ? {}
              : { agentConfigStatus: record.modelProxyAgentConfig.status }),
          }
        : undefined
      return {
        status: 'applied',
        sandbox: await this.viewOf(record),
        appliedChanges: [],
        preservedData,
        recreated: [],
        ...(record.agentImage === undefined ? {} : { image: record.agentImage }),
        sharedMounts: { before: beforeSharedMounts, after: beforeSharedMounts, refreshed: false },
        ...(unchangedProxy === undefined ? {} : { proxy: unchangedProxy }),
        sessionsInvalidated: false,
        warnings: [],
        rollbackPerformed: false,
      }
    }

    const wasRunning = state.state === 'running'
    const invalidatesSessions = modelProxySessionChanged || appliedChanges.some(change =>
      change === 'image' || change === 'agentImage' || change === 'expectedBinary' || change === 'agentRuntime.teamToolsPolicy')
    let recreated = false
    let sidecarRecreated = false
    let proxyUpdate: PreparedModelProxySettingsUpdate | undefined
    let rollbackPerformed = false
    const warnings: string[] = []
    if (wasRunning) await this.stop(name)
    try {
      if (modelProxyChanged && modelProxy !== undefined) {
        proxyUpdate = await this.prepareModelProxySettingsUpdate(
          record,
          { ...record.spec, modelProxy },
          modelProxy,
        )
      }
      await this.recreate(name, {
        ...(image === undefined ? {} : { image }),
        ...(expectedBinary === undefined || expectedBinary === '' ? {} : { expectedBinary }),
        ...(agentImage === undefined ? {} : { agentImage }),
        ...(requestedSharedMounts === undefined ? {} : { sharedMounts: requestedSharedMounts }),
        ...(resources === undefined ? {} : { resources }),
        ...(runtimePatch === undefined ? {} : { agentRuntime: runtimePatch }),
      })
      recreated = true
      if (input.startAfterApply !== false) {
        await this.start(name)
      } else if (isCredentialProxyMode(record.spec.networkMode) && (modelProxyChanged || sidecarImageDrift)) {
        const afterRecreate = this.requireRecord(name)
        await this.ensureModelProxyTokenFile(afterRecreate)
        await this.reconcileModelProxySidecar(afterRecreate, 'apply-settings')
      }
      const after = this.requireRecord(name)
      const sandbox = await this.viewOf(after)
      if (isCredentialProxyMode(record.spec.networkMode)) {
        const afterSidecar = await this.options.docker.inspect(sidecarName)
        sidecarRecreated = sidecarBeforeState === 'missing'
          ? afterSidecar.state !== 'missing'
          : sidecarImageDrift && afterSidecar.image === expectedSidecarImage
      }
      if (proxyUpdate !== undefined) await proxyUpdate.commit()
      const recreatedItems = ['main-container', ...(sidecarRecreated ? ['model-proxy-sidecar'] : [])]
      const routeCountAfter = after.spec.modelProxy === undefined
        ? 0
        : modelProxyRoutesOf(after.spec.modelProxy).length
      const proxyResult = isCredentialProxyMode(record.spec.networkMode)
        ? {
            modeBefore: record.spec.networkMode,
            modeAfter: after.spec.networkMode,
            changed: modelProxyChanged,
            routeCountBefore,
            routeCountAfter,
            capabilityReissued: proxyUpdate !== undefined,
            sidecarRecreated,
            ...(proxyUpdate?.agentConfigStatus === undefined
              ? (after.modelProxyAgentConfig?.status === undefined
                  ? {}
                  : { agentConfigStatus: after.modelProxyAgentConfig.status })
              : { agentConfigStatus: proxyUpdate.agentConfigStatus }),
          }
        : undefined
      if (proxyResult?.agentConfigStatus === 'failed') {
        warnings.push('model_proxy_agent_config_failed: binding and capabilities updated, but the Agent native config writer failed')
      }
      const afterSharedMounts = (after.spec.sharedMounts ?? []).map(mount => ({ ...mount }))
      await this.audit.append('sandbox.settings_applied', {
        name,
        changes: appliedChanges,
        recreated: recreatedItems,
        sharedMountCountBefore: beforeSharedMounts.length,
        sharedMountCountAfter: afterSharedMounts.length,
        ...(proxyResult === undefined ? {} : {
          proxyChanged: proxyResult.changed,
          proxyCapabilityReissued: proxyResult.capabilityReissued,
          proxySidecarRecreated: proxyResult.sidecarRecreated,
        }),
        ...(after.agentImage?.imageId === undefined ? {} : { agentImageId: after.agentImage.imageId }),
        ...(after.agentImage?.agentVersion === undefined ? {} : { agentImageVersion: after.agentImage.agentVersion }),
      }, this.now()).catch(() => undefined)
      return {
        status: 'applied',
        sandbox,
        appliedChanges,
        preservedData,
        recreated: recreatedItems,
        ...(after.agentImage === undefined ? {} : { image: after.agentImage }),
        sharedMounts: { before: beforeSharedMounts, after: afterSharedMounts, refreshed: false },
        ...(proxyResult === undefined ? {} : { proxy: proxyResult }),
        sessionsInvalidated: invalidatesSessions,
        warnings,
        rollbackPerformed: false,
      }
    } catch (error) {
      if (recreated) {
        await this.stop(name).catch(() => undefined)
      }
      if (proxyUpdate !== undefined) {
        warnings.push(...await proxyUpdate.rollback())
      }
      if (recreated) {
        try {
          await this.recreate(name, {
            image: record.image,
            ...(record.spec.agentImage === undefined ? { agentImage: null } : { agentImage: record.spec.agentImage }),
            sharedMounts: record.spec.sharedMounts ?? [],
            resources: record.spec.resources ?? {},
            ...(record.spec.agentRuntime === undefined
              ? {}
              : {
                  agentRuntime: record.spec.agentRuntime.teamToolsPolicy === undefined
                    ? {}
                    : { teamToolsPolicy: record.spec.agentRuntime.teamToolsPolicy },
                }),
          })
          if (wasRunning) await this.start(name)
          rollbackPerformed = true
          await this.audit.append('sandbox.rollback', {
            name,
            reason: 'settings_apply_failed',
            image: record.image,
          }, this.now()).catch(() => undefined)
        } catch (rollbackError) {
          const detail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
          warnings.push(`rollback_failed: ${detail}`)
          await this.audit.append('sandbox.rollback_failed', {
            name,
            reason: 'settings_apply_failed',
            error: detail,
          }, this.now()).catch(() => undefined)
        }
      } else if (wasRunning) {
        await this.start(name).catch(() => undefined)
      }
      await this.audit.append('sandbox.settings_apply_failed', {
        name,
        changes: appliedChanges,
        error: error instanceof Error ? error.message : String(error),
        rollbackPerformed,
      }, this.now()).catch(() => undefined)
      throw error
    }
  }

  /**
   * Keep a long-running model-proxy sandbox usable across capability expiry.
   *
   * The sidecar token is an opaque, revocable capability. Before a sandbox is
   * started or health-checked, inspect its expiry. A missing/expired/near-expiry
   * capability is replaced in place: issue a new one, atomically replace the
   * sidecar-only token file, revoke the old grant, then persist the new id and
   * expiry. The sidecar re-reads the token per request, so no restart is needed.
   */
  private async ensureModelProxyCapability(record: BrokerSandboxRecord, reason: string): Promise<BrokerSandboxRecord> {
    const spec = record.spec.modelProxy
    if (spec === undefined) return record
    const provisioner = this.options.modelProxyProvisioner
    if (provisioner === undefined) return record
    const routes = modelProxyRoutesOf(spec)
    if (record.modelProxyRoutes !== undefined && record.modelProxyRoutes.length > 0 && routes.length > 0) {
      const now = this.now()
      const refreshWindowMsFor = (ttlMs: number): number => Math.min(
        MODEL_PROXY_CAPABILITY_REFRESH_MAX_MS,
        Math.max(MODEL_PROXY_CAPABILITY_REFRESH_MIN_MS, Math.floor(ttlMs / 10)),
      )
      let needsRenewal = !(await pathExists(modelProxyRoutesPath(record.paths.root)))
      for (const existing of record.modelProxyRoutes) {
        const route = routes.find(item => item.id === existing.routeId)
        if (route === undefined) continue
        let inspection: Awaited<ReturnType<ModelProxyProvisioner['inspect']>>
        try {
          inspection = await provisioner.inspect(existing.capabilityId)
        } catch (error) {
          await this.audit.append('sandbox.model_proxy_capability_inspect_failed', {
            name: record.name,
            capabilityId: existing.capabilityId,
            error: error instanceof Error ? error.message : String(error),
          }, now).catch(() => undefined)
          return record
        }
        const ttlMs = route.ttlMs ?? spec.ttlMs ?? DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS
        if (inspection === undefined || inspection.expiresAt <= now + refreshWindowMsFor(ttlMs)) needsRenewal = true
      }
      if (!needsRenewal) return record
      const issuedRoutes: Array<{ routeId: string; provider: string; credentialId: string; capabilityId: string; expiresAt: number; token: string }> = []
      try {
        for (const route of routes) {
          const issued = await provisioner.issue({
            sandboxName: record.name,
            provider: route.provider,
            credentialId: route.credentialId,
            upstreamBaseUrl: route.upstreamBaseUrl,
            ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
            ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
            ...(route.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: route.allowedPathPrefixes }),
            ...(route.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
            ...(route.upstreamHeaders === undefined ? {} : { upstreamHeaders: route.upstreamHeaders }),
            ...(route.maxRequests === undefined ? {} : { maxRequests: route.maxRequests }),
            ...(route.maxRequestBytes === undefined ? {} : { maxRequestBytes: route.maxRequestBytes }),
            ...(route.maxTotalTokens === undefined ? {} : { maxTotalTokens: route.maxTotalTokens }),
            ...(route.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: route.maxEstimatedCostUsd }),
            ttlMs: route.ttlMs ?? spec.ttlMs ?? DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS,
          })
          issuedRoutes.push({
            routeId: route.id,
            provider: route.provider,
            credentialId: route.credentialId,
            capabilityId: issued.capabilityId,
            expiresAt: issued.expiresAt,
            token: issued.token,
          })
        }
        await writeModelProxyRoutes(record.paths.root, issuedRoutes.map(item => ({ id: item.routeId, token: item.token })))
        const first = issuedRoutes[0]
        if (first !== undefined) await writeModelProxyToken(record.paths.root, first.token)
      } catch (error) {
        for (const item of issuedRoutes) await provisioner.revoke(item.capabilityId).catch(() => undefined)
        throw new BrokerError(
          'unavailable',
          `model proxy route capabilities could not be renewed: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      for (const existing of record.modelProxyRoutes) {
        await provisioner.revoke(existing.capabilityId).catch(async error => {
          await this.audit.append('sandbox.model_proxy_capability_revoke_failed', {
            name: record.name,
            capabilityId: existing.capabilityId,
            error: error instanceof Error ? error.message : String(error),
          }, this.now()).catch(() => undefined)
        })
      }
      const first = issuedRoutes[0]
      const updated: BrokerSandboxRecord = {
        ...record,
        ...(first === undefined ? {} : { modelProxyCapabilityId: first.capabilityId, modelProxyCapabilityExpiresAt: first.expiresAt }),
        modelProxyRoutes: issuedRoutes.map(item => ({
          routeId: item.routeId,
          provider: item.provider,
          credentialId: item.credentialId,
          capabilityId: item.capabilityId,
          expiresAt: item.expiresAt,
        })),
        updatedAt: now,
      }
      this.registry = {
        ...this.registry,
        sandboxes: this.registry.sandboxes.map(item => item.name === record.name ? updated : item),
        updatedAt: now,
      }
      await this.store.save(this.registry)
      await this.audit.append('sandbox.model_proxy_capability_reissued', {
        name: record.name,
        reason,
        routeCount: issuedRoutes.length,
        ...(first === undefined ? {} : { capabilityId: first.capabilityId, expiresAt: first.expiresAt }),
      }, now)
      return updated
    }
    if (record.modelProxyCapabilityId === undefined) return record

    let inspection: Awaited<ReturnType<ModelProxyProvisioner['inspect']>>
    try {
      inspection = await provisioner.inspect(record.modelProxyCapabilityId)
    } catch (error) {
      await this.audit.append('sandbox.model_proxy_capability_inspect_failed', {
        name: record.name,
        capabilityId: record.modelProxyCapabilityId,
        error: error instanceof Error ? error.message : String(error),
      }, this.now()).catch(() => undefined)
      return record
    }

    const now = this.now()
    const ttlMs = spec.ttlMs ?? DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS
    const refreshWindowMs = Math.min(
      MODEL_PROXY_CAPABILITY_REFRESH_MAX_MS,
      Math.max(MODEL_PROXY_CAPABILITY_REFRESH_MIN_MS, Math.floor(ttlMs / 10)),
    )
    if (inspection !== undefined && inspection.expiresAt > now + refreshWindowMs) {
      if (record.modelProxyCapabilityExpiresAt === inspection.expiresAt) return record
      const updated: BrokerSandboxRecord = {
        ...record,
        modelProxyCapabilityExpiresAt: inspection.expiresAt,
        updatedAt: now,
      }
      this.registry = {
        ...this.registry,
        sandboxes: this.registry.sandboxes.map(item => item.name === record.name ? updated : item),
        updatedAt: now,
      }
      await this.store.save(this.registry)
      return updated
    }

    const oldCapabilityId = record.modelProxyCapabilityId
    const issued = await provisioner.issue({
      sandboxName: record.name,
      ...spec,
      ttlMs,
    })
    try {
      await writeModelProxyToken(record.paths.root, issued.token)
    } catch (error) {
      await provisioner.revoke(issued.capabilityId).catch(() => undefined)
      throw new BrokerError(
        'unavailable',
        `model proxy capability was reissued but the sidecar token file could not be written: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    await provisioner.revoke(oldCapabilityId).catch(async error => {
      await this.audit.append('sandbox.model_proxy_capability_revoke_failed', {
        name: record.name,
        capabilityId: oldCapabilityId,
        error: error instanceof Error ? error.message : String(error),
      }, this.now()).catch(() => undefined)
    })
    const updated: BrokerSandboxRecord = {
      ...record,
      modelProxyCapabilityId: issued.capabilityId,
      modelProxyCapabilityExpiresAt: issued.expiresAt,
      updatedAt: now,
    }
    this.registry = {
      ...this.registry,
      sandboxes: this.registry.sandboxes.map(item => item.name === record.name ? updated : item),
      updatedAt: now,
    }
    await this.store.save(this.registry)
    await this.audit.append('sandbox.model_proxy_capability_reissued', {
      name: record.name,
      reason,
      oldCapabilityId,
      capabilityId: issued.capabilityId,
      expiresAt: issued.expiresAt,
    }, now)
    return updated
  }

  /** Recreate a missing sidecar token/routes file by rotating existing capabilities. */
  private async ensureModelProxyTokenFile(record: BrokerSandboxRecord): Promise<void> {
    if (record.spec.modelProxy === undefined) return
    if (this.options.modelProxyProvisioner === undefined) {
      throw new BrokerError('unavailable', `model proxy capability is missing for sandbox: ${record.name}`)
    }
    if (record.modelProxyRoutes !== undefined && record.modelProxyRoutes.length > 0) {
      const routesPath = modelProxyRoutesPath(record.paths.root)
      const tokenPath = modelProxyTokenPath(record.paths.root)
      const routesExist = await pathExists(routesPath)
      const tokenExists = await pathExists(tokenPath)
      if (routesExist && tokenExists) return
      let tokens: Array<{ id: string; token: string }>
      if (routesExist) {
        const current = JSON.parse(await readFile(routesPath, 'utf8')) as { readonly schema?: unknown; readonly routes?: Record<string, unknown> }
        if (current.schema !== 1 || typeof current.routes !== 'object' || current.routes === null) {
          throw new BrokerError('unavailable', 'model proxy routes file is invalid')
        }
        tokens = Object.entries(current.routes).flatMap(([id, token]) => typeof token === 'string' ? [{ id, token }] : [])
        const first = record.modelProxyRoutes[0]
        if (first !== undefined) {
          const rotated = await this.options.modelProxyProvisioner.rotate(first.capabilityId)
          const index = tokens.findIndex(item => item.id === first.routeId)
          if (index >= 0) tokens[index] = { id: first.routeId, token: rotated.token }
          else tokens.unshift({ id: first.routeId, token: rotated.token })
        }
      } else {
        tokens = []
        for (const route of record.modelProxyRoutes) {
          const rotated = await this.options.modelProxyProvisioner.rotate(route.capabilityId)
          if (rotated.capabilityId !== route.capabilityId) {
            throw new BrokerError('unavailable', 'control-plane returned a different capability id while repairing sidecar routes')
          }
          tokens.push({ id: route.routeId, token: rotated.token })
        }
      }
      await writeModelProxyRoutes(record.paths.root, tokens)
      if (tokens[0] !== undefined) await writeModelProxyToken(record.paths.root, tokens[0].token)
      await this.audit.append('sandbox.model_proxy_token_repaired', {
        name: record.name,
        routeCount: tokens.length,
      }, this.now()).catch(() => undefined)
      return
    }
    const tokenPath = modelProxyTokenPath(record.paths.root)
    if (await pathExists(tokenPath)) return
    if (record.modelProxyCapabilityId === undefined) return
    const rotated = await this.options.modelProxyProvisioner.rotate(record.modelProxyCapabilityId)
    if (rotated.capabilityId !== record.modelProxyCapabilityId) {
      throw new BrokerError('unavailable', 'control-plane returned a different capability id while repairing sidecar token')
    }
    await writeModelProxyToken(record.paths.root, rotated.token)
    await this.audit.append('sandbox.model_proxy_token_repaired', {
      name: record.name,
      capabilityId: record.modelProxyCapabilityId,
    }, this.now()).catch(() => undefined)
  }

  async start(name: string): Promise<SandboxView> {
    let record = this.requireRecord(name)
    if (record.pendingRecreate === true) {
      throw new BrokerError(
        'conflict',
        `sandbox ${name} is pending recreate after a policy-only shared-mount detach; recreate/apply settings before starting`,
        {
          sandboxName: name,
          pendingRecreate: true,
          code: 'pending_recreate',
          ...(record.pendingRecreateReason === undefined ? {} : { reason: record.pendingRecreateReason }),
        },
      )
    }
    if (isCredentialProxyMode(record.spec.networkMode)) {
      record = await this.ensureModelProxyCapability(record, 'sandbox-start')
      await this.ensureModelProxyTokenFile(record)
      try {
        await this.reconcileModelProxySidecar(record, 'sandbox-start')
        await this.options.docker.start(record.containerName)
      } catch (error) {
        await this.options.docker.stop(modelProxyContainerName(record.name)).catch(() => undefined)
        throw error
      }
    } else {
      await this.options.docker.start(record.containerName)
    }
    return this.touch(record, 'sandbox.started')
  }

  async stop(name: string): Promise<SandboxView> {
    const record = this.requireRecord(name)
    try {
      await this.options.docker.stop(record.containerName)
    } finally {
      if (isCredentialProxyMode(record.spec.networkMode)) {
        await this.options.docker.stop(modelProxyContainerName(record.name)).catch(() => undefined)
      }
    }
    return this.touch(record, 'sandbox.stopped')
  }

  async restart(name: string): Promise<SandboxView> {
    let record = this.requireRecord(name)
    if (record.pendingRecreate === true) {
      throw new BrokerError(
        'conflict',
        `sandbox ${name} is pending recreate after a policy-only shared-mount detach; recreate/apply settings before restarting`,
        {
          sandboxName: name,
          pendingRecreate: true,
          code: 'pending_recreate',
          ...(record.pendingRecreateReason === undefined ? {} : { reason: record.pendingRecreateReason }),
        },
      )
    }
    if (isCredentialProxyMode(record.spec.networkMode)) {
      record = await this.ensureModelProxyCapability(record, 'sandbox-restart')
      await this.ensureModelProxyTokenFile(record)
      await this.reconcileModelProxySidecar(record, 'sandbox-restart')
      await this.options.docker.restart(modelProxyContainerName(record.name))
    }
    await this.options.docker.restart(record.containerName)
    return this.touch(record, 'sandbox.restarted')
  }

  /** Probes the sidecar health endpoint from inside the sidecar container. */
  async modelProxyHealth(name: string): Promise<SandboxModelProxyHealthView> {
    let record = this.requireRecord(name)
    const sidecarName = modelProxyContainerName(record.name)
    if (!isCredentialProxyMode(record.spec.networkMode)) {
      throw new BrokerError('invalid_request', `sandbox has no model proxy sidecar: ${name}`)
    }
    record = await this.ensureModelProxyCapability(record, 'model-proxy-health')
    await this.reconcileModelProxySidecar(record, 'model-proxy-health')
    const inspect = await this.options.docker.inspect(sidecarName)
    if (inspect.state !== 'running') {
      return {
        ok: false,
        sidecarName,
        checkedAt: this.now(),
        detail: `sidecar state is ${inspect.state}`,
      }
    }
    const port = this.options.modelProxy?.sidecarPort ?? 8080
    const code = [
      `fetch('http://127.0.0.1:${String(port)}/__she/health')`,
      `.then(async response => { process.stdout.write(await response.text()); process.exit(response.ok ? 0 : 1) })`,
      `.catch(error => { process.stderr.write(String(error)); process.exit(1) })`,
    ].join('')
    let result: SandboxExecResult
    try {
      result = await this.options.docker.exec(sidecarName, {
        command: ['node', '-e', code],
        cwd: '/tmp',
        timeoutMs: 8_000,
      })
    } catch (error) {
      return {
        ok: false,
        sidecarName,
        checkedAt: this.now(),
        detail: `health probe could not run: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
    let parsed: { readonly ok?: unknown; readonly capability?: unknown; readonly hostProxy?: unknown } | undefined
    try {
      parsed = JSON.parse(result.stdout.trim()) as typeof parsed
    } catch {
      parsed = undefined
    }
    const ok = result.exitCode === 0 && parsed?.ok === true
    return {
      ok,
      sidecarName,
      checkedAt: this.now(),
      ...(ok
        ? {}
        : {
            detail: [
              result.exitCode === 0 ? '' : `probe exit ${String(result.exitCode)}`,
              parsed?.capability === false ? 'capability file unavailable' : '',
              parsed?.hostProxy === false ? 'host model proxy unavailable' : '',
              result.stderr.trim(),
              result.stdout.trim(),
            ].filter(Boolean).join('; ') || 'model proxy health probe failed',
          }),
    }
  }

  /** Returns bounded, metadata-only model-proxy lifecycle events for one sandbox. */
  async modelProxyAudit(name: string, limit = 50): Promise<readonly SandboxModelProxyAuditEventView[]> {
    const record = this.requireRecord(name)
    if (!isCredentialProxyMode(record.spec.networkMode)) {
      throw new BrokerError('invalid_request', `sandbox has no model proxy sidecar: ${name}`)
    }
    const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50
    const records = await this.audit.tail(Math.max(safeLimit * 10, 200))
    return records
      .map(modelProxyAuditViewOf)
      .filter((event): event is SandboxModelProxyAuditEventView => event !== undefined && event.sandboxName === name)
      .slice(-safeLimit)
  }

  /** Returns a centralized, bounded model-proxy lifecycle feed across current sandboxes. */
  async modelProxyAuditAll(limit = 100): Promise<readonly SandboxModelProxyAuditEventView[]> {
    const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 100
    const sandboxNames = new Set(
      this.registry.sandboxes
        .filter(record => isCredentialProxyMode(record.spec.networkMode))
        .map(record => record.name),
    )
    if (sandboxNames.size === 0) return []
    const records = await this.audit.tail(Math.max(safeLimit * 10, 500))
    return records
      .map(modelProxyAuditViewOf)
      .filter((event): event is SandboxModelProxyAuditEventView => event !== undefined && sandboxNames.has(event.sandboxName))
      .slice(-safeLimit)
  }

  /**
   * Rebinds or re-attaches an existing sandbox capability to another host credential.
   *
   * An existing capability keeps its id/token; a detached sandbox gets a new
   * capability and token. The running agent never receives the provider secret.
   */
  async assignModelProxyCredential(name: string, input: SandboxModelProxyAssignmentRequest): Promise<SandboxView> {
    let record = this.requireRecord(name)
    if (!isCredentialProxyMode(record.spec.networkMode) || record.spec.modelProxy === undefined) {
      throw new BrokerError('invalid_request', `sandbox has no automatic model proxy capability: ${name}`)
    }
    if (this.options.modelProxyProvisioner === undefined) {
      throw new BrokerError('unavailable', `model proxy capability assignment is not configured for sandbox: ${name}`)
    }
    record = await this.ensureModelProxyCapability(record, 'credential-assignment')
    const previous = record.spec.modelProxy
    if (previous === undefined) throw new BrokerError('invalid_request', `sandbox has no automatic model proxy capability: ${name}`)
    const previousCapabilityId = record.modelProxyCapabilityId
    const previousRoutes = modelProxyRoutesOf(previous)
    const firstPreviousRoute = previousRoutes[0]
    const nextProvider = String(input.provider ?? '').trim()
    const nextCredentialId = String(input.credentialId ?? '').trim()
    const nextUpstreamBaseUrl = input.upstreamBaseUrl === undefined ? (firstPreviousRoute?.upstreamBaseUrl ?? previous.upstreamBaseUrl) : String(input.upstreamBaseUrl).trim()
    const assignedAllowedModels = input.allowedModels === undefined
      ? undefined
      : input.allowedModels === null || input.allowedModels.length === 0
        ? null
        : input.allowedModels
    const assignedModels = normalizeModelProxyRouteModels(input.models, 'models')
    const assignedUpstreamHeaders = input.upstreamHeaders === undefined
      ? undefined
      : input.upstreamHeaders === null || Object.keys(input.upstreamHeaders).length === 0
        ? null
        : input.upstreamHeaders
    const assignedApiProtocols = input.apiProtocols === undefined
      ? undefined
      : input.apiProtocols === null || input.apiProtocols.length === 0
        ? null
        : input.apiProtocols
    const assignedAuthMode = input.authMode === undefined ? undefined : input.authMode
    const mergeFirstRouteAssignment = (route: (typeof previousRoutes)[number]) => {
      const {
        allowedModels: previousAllowedModels,
        models: previousModels,
        upstreamHeaders: previousUpstreamHeaders,
        apiProtocols: previousApiProtocols,
        authMode: previousAuthMode,
        ...rest
      } = route
      return {
        ...rest,
        provider: nextProvider,
        credentialId: nextCredentialId,
        upstreamBaseUrl: nextUpstreamBaseUrl,
        ...(assignedAllowedModels === undefined
          ? previousAllowedModels === undefined ? {} : { allowedModels: previousAllowedModels }
          : assignedAllowedModels === null ? {} : { allowedModels: assignedAllowedModels }),
        ...(assignedModels === undefined
          ? previousModels === undefined ? {} : { models: previousModels }
          : assignedModels === null ? {} : { models: assignedModels }),
        ...(assignedApiProtocols === undefined
          ? previousApiProtocols === undefined ? {} : { apiProtocols: previousApiProtocols }
          : assignedApiProtocols === null ? {} : { apiProtocols: assignedApiProtocols }),
        ...(assignedAuthMode === undefined
          ? previousAuthMode === undefined ? {} : { authMode: previousAuthMode }
          : assignedAuthMode === null ? {} : { authMode: assignedAuthMode }),
        ...(assignedUpstreamHeaders === undefined
          ? previousUpstreamHeaders === undefined ? {} : { upstreamHeaders: previousUpstreamHeaders }
          : assignedUpstreamHeaders === null ? {} : { upstreamHeaders: assignedUpstreamHeaders }),
        ...(input.maxRequests === undefined ? {} : { maxRequests: input.maxRequests }),
        ...(input.maxRequestBytes === undefined ? {} : { maxRequestBytes: input.maxRequestBytes }),
        ...(input.maxTotalTokens === undefined ? {} : { maxTotalTokens: input.maxTotalTokens }),
        ...(input.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: input.maxEstimatedCostUsd }),
      }
    }
    const mergedRoutes = previousRoutes.map((route, index) => index === 0 ? mergeFirstRouteAssignment(route) : route)
    const {
      allowedModels: previousAllowedModels,
      upstreamHeaders: previousUpstreamHeaders,
      apiProtocols: previousApiProtocols,
      authMode: previousAuthMode,
      routes: previousRouteList,
      ...previousModelProxyBase
    } = previous
    const nextModelProxy = {
      ...previousModelProxyBase,
      provider: nextProvider,
      credentialId: nextCredentialId,
      upstreamBaseUrl: nextUpstreamBaseUrl,
      ...(assignedAllowedModels === undefined
        ? previousAllowedModels === undefined ? {} : { allowedModels: previousAllowedModels }
        : assignedAllowedModels === null ? {} : { allowedModels: assignedAllowedModels }),
      ...(assignedApiProtocols === undefined
        ? previousApiProtocols === undefined ? {} : { apiProtocols: previousApiProtocols }
        : assignedApiProtocols === null ? {} : { apiProtocols: assignedApiProtocols }),
      ...(assignedAuthMode === undefined
        ? previousAuthMode === undefined ? {} : { authMode: previousAuthMode }
        : assignedAuthMode === null ? {} : { authMode: assignedAuthMode }),
      ...(assignedUpstreamHeaders === undefined
        ? previousUpstreamHeaders === undefined ? {} : { upstreamHeaders: previousUpstreamHeaders }
        : assignedUpstreamHeaders === null ? {} : { upstreamHeaders: assignedUpstreamHeaders }),
      ...(input.maxRequests === undefined ? {} : { maxRequests: input.maxRequests }),
      ...(input.maxRequestBytes === undefined ? {} : { maxRequestBytes: input.maxRequestBytes }),
      ...(input.maxTotalTokens === undefined ? {} : { maxTotalTokens: input.maxTotalTokens }),
      ...(input.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: input.maxEstimatedCostUsd }),
      ...(previousRouteList === undefined ? {} : { routes: mergedRoutes }),
    }
    let normalizedModelProxy = normalizeModelProxySpec(nextModelProxy)
    // Model Access assignments can change the first route's allowedModels
    // without carrying default* fields. Drop a now-stale defaultModelId so
    // the writer safely falls back to the selected route's first model instead
    // of rejecting an otherwise valid credential reassignment.
    if (normalizedModelProxy.defaultModelId !== undefined) {
      const selectedRoute = normalizedModelProxy.routes?.find(route => (
        route.id === (normalizedModelProxy.defaultRouteId ?? normalizedModelProxy.routes?.[0]?.id)
      ))
      const selectedModels = selectedRoute?.allowedModels
        ?? (normalizedModelProxy.routes === undefined ? normalizedModelProxy.allowedModels : undefined)
      if (selectedModels !== undefined && !selectedModels.includes(normalizedModelProxy.defaultModelId)) {
        const { defaultModelId: _staleDefaultModelId, ...withoutStaleDefaultModel } = normalizedModelProxy
        normalizedModelProxy = withoutStaleDefaultModel
      }
    }
    const nextRoutes = modelProxyRoutesOf(normalizedModelProxy)
    const nextSpec: SandboxSpec = { ...record.spec, modelProxy: normalizedModelProxy }
    assertModelProxySpec(nextSpec)
    const previousRegistry = this.registry
    let activeCapabilityId = previousCapabilityId
    let issuedCapability: ModelProxyCapabilityProvision | undefined
    const issuedRouteCapabilities: Array<{
      routeId: string
      provider: string
      credentialId: string
      issued: ModelProxyCapabilityProvision
    }> = []
    let startedSidecar = false
    const agentKind = (record.spec.agentRuntime?.kind ?? record.spec.agentId).trim().toLowerCase()
    const dshConfigBefore = agentKind === 'dsh'
      ? modelProxyAgentConfigInput(name, previous, this.options.modelProxy?.sidecarPort)
      : undefined
    const dshConfigAfter = agentKind === 'dsh'
      ? modelProxyAgentConfigInput(name, normalizedModelProxy, this.options.modelProxy?.sidecarPort)
      : undefined
    // dsh long-lived ACP processes load cordis.patch.yml only at startup. A
    // Model Access assignment rewrites that file, so restart the main container
    // when the managed DSH provider/model config actually changed.
    const dshAgentConfigChanged = dshConfigBefore !== undefined
      && dshConfigAfter !== undefined
      && agentModelProxyConfigSignature(dshConfigBefore) !== agentModelProxyConfigSignature(dshConfigAfter)
    let agentConfigSnapshot: Awaited<ReturnType<typeof snapshotAgentModelProxyConfig>> | undefined
    try {
      if (previousCapabilityId === undefined) {
        for (const route of nextRoutes) {
          const issued = await this.options.modelProxyProvisioner.issue({
            sandboxName: name,
            provider: route.provider,
            credentialId: route.credentialId,
            upstreamBaseUrl: route.upstreamBaseUrl,
            ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
            ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
            ...(route.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: route.allowedPathPrefixes }),
            ...(route.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
            ...(route.upstreamHeaders === undefined ? {} : { upstreamHeaders: route.upstreamHeaders }),
            ...(route.maxRequests === undefined ? {} : { maxRequests: route.maxRequests }),
            ...(route.maxRequestBytes === undefined ? {} : { maxRequestBytes: route.maxRequestBytes }),
            ...(route.maxTotalTokens === undefined ? {} : { maxTotalTokens: route.maxTotalTokens }),
            ...(route.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: route.maxEstimatedCostUsd }),
            ttlMs: route.ttlMs ?? normalizedModelProxy.ttlMs ?? DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS,
          })
          issuedRouteCapabilities.push({ routeId: route.id, provider: route.provider, credentialId: route.credentialId, issued })
        }
        issuedCapability = issuedRouteCapabilities[0]?.issued
        activeCapabilityId = issuedCapability?.capabilityId
        if (issuedRouteCapabilities.length > 0) {
          await writeModelProxyRoutes(record.paths.root, issuedRouteCapabilities.map(item => ({ id: item.routeId, token: item.issued.token })))
          await writeModelProxyToken(record.paths.root, issuedCapability!.token)
        }
        const sandboxInspect = await this.options.docker.inspect(record.containerName)
        if (sandboxInspect.state === 'running') {
          const sidecarInspect = await this.options.docker.inspect(modelProxyContainerName(name))
          if (sidecarInspect.state !== 'running') {
            await this.options.docker.start(modelProxyContainerName(name))
            startedSidecar = true
          }
        }
      } else {
        await this.options.modelProxyProvisioner.rebind(previousCapabilityId, {
          provider: normalizedModelProxy.provider,
          credentialId: normalizedModelProxy.credentialId,
          upstreamBaseUrl: normalizedModelProxy.upstreamBaseUrl,
          ...(nextRoutes[0]?.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: nextRoutes[0].allowedPathPrefixes }),
          ...(normalizedModelProxy.allowedModels === undefined ? {} : { allowedModels: normalizedModelProxy.allowedModels }),
          ...(normalizedModelProxy.apiProtocols === undefined ? {} : { apiProtocols: normalizedModelProxy.apiProtocols }),
          ...(normalizedModelProxy.authMode === undefined ? {} : { authMode: normalizedModelProxy.authMode }),
          ...(normalizedModelProxy.upstreamHeaders === undefined ? {} : { upstreamHeaders: normalizedModelProxy.upstreamHeaders }),
          ...(normalizedModelProxy.maxRequests === undefined ? {} : { maxRequests: normalizedModelProxy.maxRequests }),
          ...(normalizedModelProxy.maxRequestBytes === undefined ? {} : { maxRequestBytes: normalizedModelProxy.maxRequestBytes }),
          ...(normalizedModelProxy.maxTotalTokens === undefined ? {} : { maxTotalTokens: normalizedModelProxy.maxTotalTokens }),
          ...(normalizedModelProxy.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: normalizedModelProxy.maxEstimatedCostUsd }),
        })
      }
      if (activeCapabilityId === undefined) throw new BrokerError('unavailable', 'model proxy capability id is unavailable')
      const now = this.now()
      const updatedRecord: BrokerSandboxRecord = {
        ...record,
        spec: nextSpec,
        modelProxyCapabilityId: activeCapabilityId,
        ...(issuedCapability === undefined
          ? (record.modelProxyCapabilityExpiresAt === undefined ? {} : { modelProxyCapabilityExpiresAt: record.modelProxyCapabilityExpiresAt })
          : { modelProxyCapabilityExpiresAt: issuedCapability.expiresAt }),
        ...(issuedRouteCapabilities.length > 0
          ? {
              modelProxyRoutes: issuedRouteCapabilities.map(item => ({
                routeId: item.routeId,
                provider: item.provider,
                credentialId: item.credentialId,
                capabilityId: item.issued.capabilityId,
                expiresAt: item.issued.expiresAt,
              })),
            }
          : record.modelProxyRoutes === undefined
            ? {}
            : {
                modelProxyRoutes: record.modelProxyRoutes.map((route, index) => index === 0
                  ? { ...route, provider: nextProvider, credentialId: nextCredentialId }
                  : route),
              }),
        updatedAt: now,
      }
      this.registry = {
        ...this.registry,
        sandboxes: this.registry.sandboxes.map(item => item.name === name ? updatedRecord : item),
        updatedAt: now,
      }
      await this.store.save(this.registry)
      const routeBindings = nextRoutes.map((route, index) => ({
        id: route.id,
        provider: index === 0 ? nextProvider : route.provider,
        credentialId: index === 0 ? nextCredentialId : route.credentialId,
        endpoint: modelProxyRouteEndpoint(name, route.id, this.options.modelProxy?.sidecarPort, index === 0 ? nextUpstreamBaseUrl : route.upstreamBaseUrl),
        ...(route.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
        ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
        ...(route.authMode === undefined ? {} : { authMode: route.authMode }),
        ...(route.models === undefined ? {} : { models: route.models }),
        ...(index === 0 && activeCapabilityId !== undefined ? { capabilityId: activeCapabilityId } : {}),
      }))
      const firstBinding = routeBindings[0]
      const binding = {
        endpoint: firstBinding?.endpoint ?? modelProxyEndpoint(name, this.options.modelProxy?.sidecarPort, normalizedModelProxy.upstreamBaseUrl),
        provider: firstBinding?.provider ?? normalizedModelProxy.provider,
        credentialId: firstBinding?.credentialId ?? normalizedModelProxy.credentialId,
        capabilityId: activeCapabilityId,
        ...(firstBinding?.allowedModels === undefined ? {} : { allowedModels: firstBinding.allowedModels }),
        ...(routeBindings.length === 0 ? {} : { routes: routeBindings }),
      }
      await writeModelProxyBinding(record.paths.home, binding)
      let agentConfig = record.modelProxyAgentConfig
      if (normalizedModelProxy.autoConfigureAgent !== false) {
        agentConfigSnapshot = await snapshotAgentModelProxyConfig(record.paths.home)
        agentConfig = await configureAgentForModelProxy({
          homeRoot: record.paths.home,
          agentKind: record.spec.agentRuntime?.kind ?? record.spec.agentId,
          endpoint: binding.endpoint,
          ...(normalizedModelProxy.upstreamBaseUrl === undefined ? {} : { upstreamBaseUrl: normalizedModelProxy.upstreamBaseUrl }),
          ...(normalizedModelProxy.allowedModels === undefined ? {} : { allowedModels: normalizedModelProxy.allowedModels }),
          ...(normalizedModelProxy.defaultRouteId === undefined ? {} : { defaultRouteId: normalizedModelProxy.defaultRouteId }),
          ...(normalizedModelProxy.defaultModelId === undefined ? {} : { defaultModelId: normalizedModelProxy.defaultModelId }),
          ...(routeBindings.length === 0 ? {} : {
            routes: routeBindings
              .filter(route => (route.allowedModels?.length ?? 0) > 0)
              .map(route => {
                const upstreamBaseUrl = nextRoutes.find(candidate => candidate.id === route.id)?.upstreamBaseUrl
                return {
                  id: route.id,
                  provider: route.provider,
                  ...(upstreamBaseUrl === undefined ? {} : { upstreamBaseUrl }),
                  endpoint: route.endpoint,
                  allowedModels: route.allowedModels ?? [],
                  ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
                  ...(route.models === undefined ? {} : { models: route.models }),
                }
              }),
          }),
        })
      }
      const finalRecord: BrokerSandboxRecord = {
        ...updatedRecord,
        ...(agentConfig === undefined ? {} : { modelProxyAgentConfig: agentConfig }),
      }
      this.registry = {
        ...this.registry,
        sandboxes: this.registry.sandboxes.map(item => item.name === name ? finalRecord : item),
        updatedAt: now,
      }
      await this.store.save(this.registry)
      let agentProcessRestarted = false
      const dshConfigWritten = agentConfig?.status === 'configured' || agentConfig?.status === 'merged'
      if (dshAgentConfigChanged && dshConfigWritten) {
        const sandboxState = await this.options.docker.inspect(record.containerName)
        if (sandboxState.state === 'running') {
          await this.options.docker.restart(record.containerName)
          agentProcessRestarted = true
        }
      }
      await this.audit.append('sandbox.model_proxy_credential_assigned', {
        name,
        capabilityId: activeCapabilityId,
        provider: normalizedModelProxy.provider,
        credentialId: normalizedModelProxy.credentialId,
        ...(agentConfig === undefined ? {} : { modelProxyAgentConfigStatus: agentConfig.status }),
        ...(agentProcessRestarted ? { agentProcessRestarted: true } : {}),
      }, now).catch(() => undefined)
      return await this.viewOf(finalRecord)
    } catch (error) {
      this.registry = previousRegistry
      await this.store.save(previousRegistry).catch(() => undefined)
      await agentConfigSnapshot?.restore().catch(() => undefined)
      if (issuedCapability !== undefined) {
        await this.options.modelProxyProvisioner.revoke(issuedCapability.capabilityId).catch(() => undefined)
        for (const item of issuedRouteCapabilities) {
          await this.options.modelProxyProvisioner.revoke(item.issued.capabilityId).catch(() => undefined)
        }
        await removeModelProxyToken(record.paths.root).catch(() => undefined)
        if (startedSidecar) await this.options.docker.stop(modelProxyContainerName(name)).catch(() => undefined)
      } else if (previousCapabilityId !== undefined) {
        await this.options.modelProxyProvisioner.rebind(previousCapabilityId, {
          provider: previous.provider,
          credentialId: previous.credentialId,
          upstreamBaseUrl: previous.upstreamBaseUrl,
          ...(previousRoutes[0]?.allowedPathPrefixes === undefined ? {} : { allowedPathPrefixes: previousRoutes[0].allowedPathPrefixes }),
          ...(previous.allowedModels === undefined ? {} : { allowedModels: previous.allowedModels }),
          ...(previous.apiProtocols === undefined ? {} : { apiProtocols: previous.apiProtocols }),
          ...(previous.authMode === undefined ? {} : { authMode: previous.authMode }),
          ...(previous.upstreamHeaders === undefined ? {} : { upstreamHeaders: previous.upstreamHeaders }),
          ...(previous.maxRequests === undefined ? {} : { maxRequests: previous.maxRequests }),
          ...(previous.maxRequestBytes === undefined ? {} : { maxRequestBytes: previous.maxRequestBytes }),
          ...(previous.maxTotalTokens === undefined ? {} : { maxTotalTokens: previous.maxTotalTokens }),
          ...(previous.maxEstimatedCostUsd === undefined ? {} : { maxEstimatedCostUsd: previous.maxEstimatedCostUsd }),
        }).catch(() => undefined)
        await writeModelProxyBinding(record.paths.home, {
          endpoint: modelProxyEndpoint(name, this.options.modelProxy?.sidecarPort, previous.upstreamBaseUrl),
          provider: previous.provider,
          credentialId: previous.credentialId,
          capabilityId: previousCapabilityId,
          ...(previous.allowedModels === undefined ? {} : { allowedModels: previous.allowedModels }),
        }).catch(() => undefined)
      }
      throw error instanceof BrokerError
        ? error
        : new BrokerError('unavailable', `model proxy credential assignment failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Detach a sandbox from its host credential and revoke the opaque capability. */
  async detachModelProxyCredential(name: string): Promise<SandboxView> {
    const record = this.requireRecord(name)
    if (!isCredentialProxyMode(record.spec.networkMode) || record.spec.modelProxy === undefined) {
      throw new BrokerError('invalid_request', `sandbox has no automatic model proxy capability: ${name}`)
    }
    if (record.modelProxyCapabilityId === undefined) return await this.viewOf(record)
    if (this.options.modelProxyProvisioner === undefined) {
      throw new BrokerError('unavailable', `model proxy capability revocation is not configured for sandbox: ${name}`)
    }
    const capabilityIds = record.modelProxyRoutes?.map(route => route.capabilityId) ?? [record.modelProxyCapabilityId]
    for (const capabilityId of [...new Set(capabilityIds)]) {
      await this.options.modelProxyProvisioner.revoke(capabilityId)
    }
    await removeModelProxyToken(record.paths.root)
    await this.options.docker.stop(modelProxyContainerName(name)).catch(() => undefined)
    const now = this.now()
    const { modelProxyCapabilityId: _removedCapabilityId, modelProxyCapabilityExpiresAt: _removedExpiry, modelProxyRoutes: _removedRoutes, ...rest } = record
    const updatedRecord: BrokerSandboxRecord = { ...rest, updatedAt: now }
    this.registry = {
      ...this.registry,
      sandboxes: this.registry.sandboxes.map(item => item.name === name ? updatedRecord : item),
      updatedAt: now,
    }
    await this.store.save(this.registry)
    await this.audit.append('sandbox.model_proxy_detached', {
      name,
      capabilityId: record.modelProxyCapabilityId,
    }, now).catch(() => undefined)
    return await this.viewOf(updatedRecord)
  }

  /** Rotates and renews the opaque model proxy capability without changing sandbox identity. */
  async rotateModelProxy(name: string): Promise<SandboxView> {
    let record = this.requireRecord(name)
    if (!isCredentialProxyMode(record.spec.networkMode) || record.spec.modelProxy === undefined) {
      throw new BrokerError('invalid_request', `sandbox has no automatic model proxy capability: ${name}`)
    }
    if (record.modelProxyCapabilityId === undefined || this.options.modelProxyProvisioner === undefined) {
      throw new BrokerError('unavailable', `model proxy capability rotation is not configured for sandbox: ${name}`)
    }
    const previousCapabilityId = record.modelProxyCapabilityId
    record = await this.ensureModelProxyCapability(record, 'manual-rotate')
    if (record.modelProxyCapabilityId !== previousCapabilityId) return await this.viewOf(record)
    let rotatedFirst: ModelProxyCapabilityProvision | undefined
    try {
      if (record.modelProxyRoutes !== undefined && record.modelProxyRoutes.length > 0) {
        const tokens: Array<{ id: string; token: string }> = []
        const nextRoutes: BrokerModelProxyRouteRecord[] = []
        for (const route of record.modelProxyRoutes) {
          const rotated = await this.options.modelProxyProvisioner.rotate(route.capabilityId)
          if (rotated.capabilityId !== route.capabilityId) {
            throw new BrokerError('invalid_request', 'control-plane returned a different capability id during rotation')
          }
          rotatedFirst = rotatedFirst ?? rotated
          tokens.push({ id: route.routeId, token: rotated.token })
          nextRoutes.push({ ...route, expiresAt: rotated.expiresAt })
        }
        await writeModelProxyRoutes(record.paths.root, tokens)
        await writeModelProxyToken(record.paths.root, tokens[0]!.token)
        record = { ...record, modelProxyRoutes: nextRoutes }
      } else {
        const rotated = await this.options.modelProxyProvisioner.rotate(record.modelProxyCapabilityId)
        if (rotated.capabilityId !== record.modelProxyCapabilityId) {
          throw new BrokerError('invalid_request', 'control-plane returned a different capability id during rotation')
        }
        rotatedFirst = rotated
        await writeModelProxyToken(record.paths.root, rotated.token)
      }
    } catch (error) {
      await this.audit.append('sandbox.model_proxy_rotate_failed', {
        name,
        capabilityId: record.modelProxyCapabilityId,
        error: error instanceof Error ? error.message : String(error),
      }, this.now()).catch(() => undefined)
      throw new BrokerError('unavailable', 'model proxy capability was rotated but the sidecar token file could not be updated')
    }
    if (rotatedFirst === undefined) throw new BrokerError('unavailable', 'model proxy capability rotation did not return a capability')
    const now = this.now()
    const updatedRecord: BrokerSandboxRecord = {
      ...record,
      modelProxyCapabilityExpiresAt: rotatedFirst.expiresAt,
      updatedAt: now,
    }
    this.registry = {
      ...this.registry,
      sandboxes: this.registry.sandboxes.map(item => item.name === name ? updatedRecord : item),
      updatedAt: now,
    }
    await this.store.save(this.registry)
    await this.audit.append('sandbox.model_proxy_rotated', {
      name,
      capabilityId: record.modelProxyCapabilityId,
      expiresAt: rotatedFirst.expiresAt,
    }, now).catch(() => undefined)
    return this.viewOf(updatedRecord)
  }

  async destroy(name: string, options: { readonly preserveData: boolean }): Promise<void> {
    const record = this.requireRecord(name)
    await this.options.docker.removeContainer(record.containerName)
    if (isCredentialProxyMode(record.spec.networkMode)) {
      await this.options.docker.removeContainer(modelProxyContainerName(record.name)).catch(() => undefined)
    }
    await this.options.docker.removeNetwork(record.networkName)
    const capabilityIds = record.modelProxyRoutes?.map(route => route.capabilityId)
      ?? (record.modelProxyCapabilityId === undefined ? [] : [record.modelProxyCapabilityId])
    for (const capabilityId of [...new Set(capabilityIds)]) {
      try {
        if (this.options.modelProxyProvisioner === undefined) {
          throw new BrokerError('unavailable', 'model proxy provisioner is not configured')
        }
        await this.options.modelProxyProvisioner.revoke(capabilityId)
      } catch (error) {
        await this.audit.append('sandbox.model_proxy_revoke_failed', {
          name,
          capabilityId,
          error: error instanceof Error ? error.message : String(error),
        }, this.now())
      }
    }
    await removeModelProxyToken(record.paths.root).catch(() => undefined)
    await removeModelProxyAgentSocket(record.paths.root, this.options.modelProxy?.agentSocketRoot).catch(() => undefined)
    if (!options.preserveData) await rm(record.paths.root, { recursive: true, force: true })
    const now = this.now()
    this.registry = {
      ...this.registry,
      sandboxes: this.registry.sandboxes.filter(item => item.name !== name),
      updatedAt: now,
    }
    await this.store.save(this.registry)
    await this.audit.append('sandbox.destroyed', { name, preserveData: options.preserveData }, now)
  }

  /**
   * Scrub fixed, sandbox-owned data directories for a completed task.
   *
   * This is deliberately not a generic path-delete API. Only the broker's
   * fixed scratch/cache/inbox/outbox/home directories can be cleared. A
   * running sandbox is stopped first and optionally restarted to clear tmpfs
   * and process memory.
   */
  async scrubData(name: string, input: SandboxDataScrubRequest): Promise<SandboxDataScrubResult> {
    const record = this.requireRecord(name)
    const allowedScopes = new Set(['scratch', 'cache', 'outbox', 'inbox', 'home'])
    if (!Array.isArray(input.scopes) || input.scopes.length === 0) {
      throw new BrokerError('invalid_request', 'scopes must contain at least one worker data scope')
    }
    const scopes = [...new Set(input.scopes)]
    if (scopes.some(scope => !allowedScopes.has(scope))) {
      throw new BrokerError('invalid_request', 'invalid worker data scope')
    }
    if (scopes.includes('home') && input.confirmHomeClear !== true) {
      throw new BrokerError('invalid_request', 'clearing worker home requires confirmHomeClear=true')
    }
    const restart = input.restart !== false
    const inspect = await this.options.docker.inspect(record.containerName)
    const wasRunning = inspect.state === 'running'
    if (wasRunning) await this.stop(name)
    try {
      for (const scope of scopes) {
        const path = scope === 'scratch'
          ? record.paths.scratch
          : scope === 'cache'
            ? record.paths.cache
            : scope === 'outbox'
              ? record.paths.outbox
              : scope === 'inbox'
                ? record.paths.inbox
                : record.paths.home
        await resetSandboxDirectory(path)
      }
    } finally {
      if (wasRunning && restart) await this.start(name)
    }
    const cleanedAt = this.now()
    await this.audit.append('sandbox.data_scrubbed', {
      name,
      scopes,
      restarted: wasRunning && restart,
    }, cleanedAt)
    return {
      sandboxName: name,
      scopes,
      restarted: wasRunning && restart,
      cleanedAt,
    }
  }

  async exec(name: string, request: SandboxExecRequest): Promise<SandboxExecResult> {
    const record = this.requireRecord(name)
    const requestValue = assertExecRequest(request)
    const state = await this.options.docker.inspect(record.containerName)
    if (state.state !== 'running') {
      throw new BrokerError('unavailable', `sandbox is not running: ${name}`)
    }
    const result = await this.options.docker.exec(record.containerName, {
      command: requestValue.command,
      cwd: requestValue.cwd,
      timeoutMs: requestValue.timeoutMs,
      ...(requestValue.stdin === undefined ? {} : { stdin: requestValue.stdin }),
    })
    await this.audit.append('sandbox.exec', {
      name,
      argv0: requestValue.command[0] ?? '',
      argvCount: requestValue.command.length,
      cwd: requestValue.cwd,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      truncated: result.truncated,
    }, this.now())
    return result
  }

  async stats(name: string): Promise<SandboxStats | undefined> {
    const record = this.requireRecord(name)
    return this.options.docker.stats(record.containerName)
  }

  /**
   * Stage one control-plane-owned inbound attachment into a sandbox's
   * read-only `/inbox/attachments/<taskId>/` tree. The caller is the trusted
   * control plane; no arbitrary host path is accepted.
   */
  async stageInboxFile(name: string, request: SandboxInboxFileRequest): Promise<SandboxInboxFileReceipt> {
    const target = this.requireRecord(name)
    const taskId = assertSafeRelative(String(request.taskId ?? '').trim(), 'taskId')
    const attachmentId = String(request.attachmentId ?? '').trim()
    if (!/^att-[A-Za-z0-9._-]{1,80}$/.test(attachmentId)) {
      throw new BrokerError('invalid_request', 'attachmentId is invalid')
    }
    const encoded = String(request.bytesBase64 ?? '').replace(/\s+/g, '')
    if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
      throw new BrokerError('invalid_request', 'bytesBase64 is invalid')
    }
    const bytes = Buffer.from(encoded, 'base64')
    if (bytes.byteLength > this.maxInboxFileBytes) {
      throw new BrokerError('too_large', `inbox file exceeds maximum size ${String(this.maxInboxFileBytes)} bytes`)
    }
    const digest = sha256(bytes)
    const expected = typeof request.sha256 === 'string' ? request.sha256.trim().toLowerCase() : ''
    if (expected !== '' && expected !== digest) {
      throw new BrokerError('invalid_request', 'inbox file sha256 does not match bytes')
    }
    const safeName = safeInboxFileName(String(request.fileName ?? ''), 'attachment.bin')
    const storedName = `${shortHash(attachmentId)}-${safeName}`
    const targetDir = safeJoin(target.paths.inbox, `attachments/${taskId}`, 'inbox attachment directory')
    const destination = safeJoin(targetDir, storedName, 'inbox attachment file')
    await mkdir(targetDir, { recursive: true, mode: 0o700 })
    await writeFile(destination, bytes, { mode: 0o600 })
    const hostRelativePath = relativeTo(target.paths.inbox, destination)
    await this.audit.append('sandbox.inbox_file_staged', {
      name: target.name,
      taskId,
      attachmentId,
      bytes: bytes.byteLength,
      sha256: digest,
      path: hostRelativePath,
    }, this.now())
    return {
      attachmentId,
      containerPath: `/inbox/${hostRelativePath}`,
      hostRelativePath,
      bytes: bytes.byteLength,
      sha256: digest,
    }
  }

  /**
   * Read and validate one regular file from a sandbox `/outbox`. Shared by
   * sandbox-to-sandbox handoff and host artifact export so both paths enforce
   * identical containment, regular-file, size and SHA-256 rules.
   */
  private async readOutboxRegularFile(
    sandboxName: string,
    request: { readonly fromOutbox: string; readonly expectedSha256?: string },
  ): Promise<{
    readonly source: BrokerSandboxRecord
    readonly fromOutbox: string
    readonly bytes: Buffer
    readonly sha256: string
  }> {
    const normalizedSource = assertSandboxName(sandboxName)
    const source = this.requireRecord(normalizedSource)
    const sourceRelative = assertSafeRelative(String(request.fromOutbox ?? ''), 'fromOutbox')
    const sourceCandidate = safeJoin(source.paths.outbox, sourceRelative, 'fromOutbox')
    const sourceReal = await realpath(sourceCandidate).catch(() => {
      throw new BrokerError('not_found', `outbox file not found: ${sourceRelative}`)
    })
    relativeTo(source.paths.outbox, sourceReal)
    const sourceInfo = await stat(sourceReal)
    if (!sourceInfo.isFile()) throw new BrokerError('invalid_request', 'outbox source must be a regular file')
    if (sourceInfo.size > this.maxInboxFileBytes) {
      throw new BrokerError('too_large', `outbox file exceeds maximum size ${String(this.maxInboxFileBytes)} bytes`)
    }
    const bytes = await readFile(sourceReal)
    if (bytes.byteLength > this.maxInboxFileBytes) {
      throw new BrokerError('too_large', `outbox file exceeds maximum size ${String(this.maxInboxFileBytes)} bytes`)
    }
    const digest = sha256(bytes)
    const expected = typeof request.expectedSha256 === 'string' ? request.expectedSha256.trim().toLowerCase() : ''
    if (expected !== '' && expected !== digest) {
      throw new BrokerError('invalid_request', 'outbox file sha256 does not match bytes')
    }
    return { source, fromOutbox: sourceRelative, bytes, sha256: digest }
  }

  /**
   * Copy one regular file from one sandbox's `/outbox` into another sandbox's
   * read-only `/inbox`. The broker is the only component allowed to touch
   * sandbox host paths, so Team file transfer goes through this trusted
   * control-plane call instead of requiring cross-sandbox host mounts.
   */
  async transferOutboxFile(
    targetName: string,
    request: SandboxOutboxFileTransferRequest,
  ): Promise<SandboxOutboxFileTransferReceipt> {
    const normalizedTarget = assertSandboxName(targetName)
    const normalizedSource = assertSandboxName(String(request.fromSandbox ?? ''))
    if (normalizedSource === normalizedTarget) {
      throw new BrokerError('invalid_request', 'source and target sandbox must differ')
    }
    const target = this.requireRecord(normalizedTarget)
    const { source, fromOutbox, bytes, sha256: digest } = await this.readOutboxRegularFile(normalizedSource, request)
    const targetRelative = assertSafeRelative(String(request.toInbox ?? ''), 'toInbox')
    const destination = safeJoin(target.paths.inbox, targetRelative, 'toInbox')
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
    await writeFile(destination, bytes, { mode: 0o600 })
    const hostRelativePath = relativeTo(target.paths.inbox, destination)
    await this.audit.append('sandbox.outbox_file_transferred', {
      fromSandbox: source.name,
      toSandbox: target.name,
      fromOutbox,
      toInbox: targetRelative,
      bytes: bytes.byteLength,
      sha256: digest,
    }, this.now())
    return {
      fromSandbox: source.name,
      fromOutbox,
      toInbox: targetRelative,
      containerPath: `/inbox/${hostRelativePath}`,
      hostRelativePath,
      fileName: basename(destination),
      bytes: bytes.byteLength,
      sha256: digest,
    }
  }

  /**
   * Export one validated regular file from a sandbox `/outbox` to the trusted
   * control plane for durable artifact registration and user delivery. The
   * broker remains the only host path authority; the caller never supplies a
   * host destination path.
   */
  async exportOutboxFile(
    sandboxName: string,
    request: SandboxOutboxFileExportRequest,
  ): Promise<SandboxOutboxFileExportReceipt> {
    const { source, fromOutbox, bytes, sha256: digest } = await this.readOutboxRegularFile(sandboxName, request)
    const fileName = basename(fromOutbox)
    await this.audit.append('sandbox.outbox_file_exported', {
      fromSandbox: source.name,
      fromOutbox,
      bytes: bytes.byteLength,
      sha256: digest,
    }, this.now())
    return {
      fromSandbox: source.name,
      fromOutbox,
      fileName,
      bytes: bytes.byteLength,
      sha256: digest,
      dataBase64: bytes.toString('base64'),
    }
  }

  async sendMessage(message: SandboxMessageRequest): Promise<SandboxMessageReceipt> {
    if (message.from.trim() === '') throw new BrokerError('invalid_request', 'from is required')
    if (message.rootTaskId.trim() === '') throw new BrokerError('invalid_request', 'rootTaskId is required')
    const target = this.requireRecord(message.to)
    if (!(await this.senderAllowed(message.from, target))) {
      throw new BrokerError('forbidden', `sender ${message.from} may not write to ${target.name}`)
    }
    const messageId = assertMessageId(message.messageId || `msg-${randomUUID()}`)
    const messageDir = safeJoin(target.paths.inbox, messageId, 'message id')
    if (await pathExists(messageDir)) throw new BrokerError('message_exists', `message already exists: ${messageId}`)
    const inputDir = safeJoin(messageDir, 'input', 'message input directory')
    await mkdir(inputDir, { recursive: true, mode: 0o700 })

    const sender = message.from === this.registry.mainActorId
      ? undefined
      : this.requireRecord(message.from)
    const artifacts: ArtifactRef[] = []
    const manifestArtifacts: Array<Readonly<Record<string, unknown>>> = []

    for (const [index, artifact] of (message.artifacts ?? []).entries()) {
      if (artifact.fromSandbox !== message.from) {
        throw new BrokerError('forbidden', 'artifact source sandbox must match message sender')
      }
      if (sender === undefined) throw new BrokerError('forbidden', 'main actor has no outbox artifacts')
      const sourceRelative = assertSafeRelative(artifact.fromOutbox, 'fromOutbox')
      const sourceCandidate = safeJoin(sender.paths.outbox, sourceRelative, 'fromOutbox')
      const source = await realpath(sourceCandidate).catch(() => {
        throw new BrokerError('not_found', `artifact source not found: ${sourceRelative}`)
      })
      relativeTo(sender.paths.outbox, source)
      const sourceInfo = await stat(source)
      if (!sourceInfo.isFile()) throw new BrokerError('invalid_request', 'artifact source must be a regular file')
      const targetRelative = assertSafeRelative(artifact.as, 'artifact target')
      const destination = safeJoin(inputDir, targetRelative, 'artifact target')
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
      const bytes = await readFile(source)
      await writeFile(destination, bytes, { mode: 0o600 })
      const digest = sha256(bytes)
      artifacts.push({
        id: `${messageId}:${String(index)}`,
        fileName: targetRelative,
        bytes: bytes.byteLength,
        sha256: digest,
      })
      manifestArtifacts.push({
        as: targetRelative,
        fromOutbox: sourceRelative,
        bytes: bytes.byteLength,
        sha256: digest,
      })
    }

    if (message.text !== undefined && message.text !== '') {
      const bytes = Buffer.from(message.text, 'utf8')
      await writeFile(safeJoin(inputDir, 'message.txt', 'message text'), bytes, { mode: 0o600 })
      artifacts.push({
        id: `${messageId}:text`,
        fileName: 'message.txt',
        mediaType: 'text/plain; charset=utf-8',
        bytes: bytes.byteLength,
        sha256: sha256(bytes),
      })
    }

    const now = this.now()
    const manifest = {
      schema: 1,
      messageId,
      from: message.from,
      to: target.name,
      rootTaskId: message.rootTaskId,
      ...(message.parentTaskId === undefined ? {} : { parentTaskId: message.parentTaskId }),
      ...(message.handoffDepth === undefined ? {} : { handoffDepth: message.handoffDepth }),
      createdAt: now,
      ...(message.expiresAt === undefined ? {} : { expiresAt: message.expiresAt }),
      artifacts: manifestArtifacts,
    }
    await writeFile(safeJoin(messageDir, 'manifest.json', 'manifest'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
    await this.audit.append('message.delivered', {
      messageId,
      from: message.from,
      to: target.name,
      rootTaskId: message.rootTaskId,
      artifacts: artifacts.length,
    }, now)
    return {
      messageId,
      accepted: true,
      manifestPath: `${messageId}/manifest.json`,
      artifacts,
    }
  }

  async *subscribe(_input: { readonly cursor?: string; readonly signal?: AbortSignal }): AsyncIterable<SandboxEvent> {
    return
  }

  private async senderAllowed(from: string, target: BrokerSandboxRecord): Promise<boolean> {
    if (from === this.registry.mainActorId) {
      return target.allowedCallers.includes('main') || target.allowedCallers.includes(this.registry.mainActorId)
    }
    const sender = this.registry.sandboxes.find(record => record.name === from)
    if (sender === undefined) return false
    return target.allowedCallers.includes(from) && sender.allowedTargets.includes(target.name)
  }

  private requireRecord(name: string): BrokerSandboxRecord {
    const record = this.recordOrUndefined(name)
    if (record === undefined) throw new BrokerError('not_found', `sandbox not found: ${name}`)
    return record
  }

  private recordOrUndefined(name: string): BrokerSandboxRecord | undefined {
    return this.registry.sandboxes.find(record => record.name === name)
  }

  private async touch(record: BrokerSandboxRecord, action: string): Promise<SandboxView> {
    const now = this.now()
    const updated = { ...record, updatedAt: now }
    this.registry = {
      ...this.registry,
      sandboxes: this.registry.sandboxes.map(item => item.name === record.name ? updated : item),
      updatedAt: now,
    }
    await this.store.save(this.registry)
    await this.audit.append(action, { name: record.name }, now)
    return this.viewOf(updated)
  }

  private async viewOf(record: BrokerSandboxRecord): Promise<SandboxView> {
    const inspect = await this.options.docker.inspect(record.containerName)
    const proxyInspect = isCredentialProxyMode(record.spec.networkMode)
      ? await this.options.docker.inspect(modelProxyContainerName(record.name))
      : undefined
    const proxyRunning = proxyInspect?.state === 'running'
    const agentSocketPath = record.spec.agentRuntime !== undefined
      && (record.spec.agentRuntime.mode ?? 'http') === 'http'
      && record.spec.networkMode === 'model-proxy'
      ? modelProxyAgentSocketPath(record.paths.root, this.options.modelProxy?.agentSocketRoot)
      : undefined
    const agentSocketReady = agentSocketPath === undefined ? false : await pathIsSocket(agentSocketPath)
    return {
      name: record.name,
      role: record.role,
      ...(record.spec.agentRole === undefined ? {} : { agentRole: record.spec.agentRole }),
      agentId: record.agentId,
      status: record.pendingRecreate === true ? 'pending' : mapStatus(inspect),
      ...(record.pendingRecreate === true
        ? {
            pendingRecreate: true,
            ...(record.pendingRecreateReason === undefined ? {} : { pendingRecreateReason: record.pendingRecreateReason }),
          }
        : {}),
      networkMode: record.spec.networkMode,
      image: record.image,
      ...(record.agentImage?.imageDigest === undefined && record.agentImage?.imageId === undefined
        ? {}
        : { imageDigest: record.agentImage.imageDigest ?? record.agentImage.imageId }),
      ...(record.agentImage === undefined
        ? {}
        : {
            agentImage: {
              ...record.agentImage,
              ...(record.spec.agentImage === undefined ? {} : { pinned: true }),
            },
          }),
      createdAt: record.createdAt,
      ...(inspect.startedAt === undefined ? {} : { startedAt: inspect.startedAt }),
      ...(inspect.error !== undefined
        ? { lastError: inspect.error }
        : inspect.exitCode !== undefined && inspect.exitCode !== 0
          ? { lastError: `container exited with code ${String(inspect.exitCode)}${inspect.oomKilled ? ' (OOM killed)' : ''}` }
          // `stopped` carries the benign Docker status ("exited"/"created") in
          // detail; only an unknown/failed inspection is a container error.
          : inspect.state === 'unknown' && inspect.detail !== undefined
            ? { lastError: inspect.detail }
            : {}),
      health: inspect.state === 'running'
        ? (proxyInspect !== undefined && !proxyRunning ? 'degraded' : 'ok')
        : inspect.state === 'unknown' ? 'unknown' : 'degraded',
      ...(record.spec.labels === undefined ? {} : { labels: record.spec.labels }),
      ...(() => {
        const mount = record.spec.hostMounts?.find(item => item.target.kind === 'workspace')
        if (mount === undefined) return {}
        const authorizationId = record.spec.workspaceGrant?.id ?? record.spec.labels?.['she.workspace.authorization']
        const label = record.spec.workspaceGrant?.label ?? record.spec.labels?.['she.workspace.label']
        return {
          workspaceMount: {
            source: mount.source,
            readOnly: mount.readOnly !== false,
            ...(authorizationId === undefined ? {} : { authorizationId }),
            ...(label === undefined ? {} : { label }),
          },
        }
      })(),
      ...(record.spec.sharedMounts === undefined || record.spec.sharedMounts.length === 0
        ? {}
        : {
            sharedMounts: record.spec.sharedMounts.map((mount): SandboxSharedMountView => ({
              resourceId: mount.resourceId,
              mountPath: sharedResourceMountPath(mount.resourceId),
              readOnly: mount.readOnly !== false,
            })),
          }),
      ...(!isCredentialProxyMode(record.spec.networkMode) ? {} : (() => {
        const routes = modelProxyRoutesOf(record.spec.modelProxy)
        const routeViews = record.modelProxyRoutes?.map(item => {
          const route = routes.find(candidate => candidate.id === item.routeId)
          return {
            id: item.routeId,
            provider: item.provider,
            credentialId: item.credentialId,
            endpoint: modelProxyRouteEndpoint(record.name, item.routeId, this.options.modelProxy?.sidecarPort, route?.upstreamBaseUrl),
            ...(item.capabilityId === undefined ? {} : { capabilityId: item.capabilityId }),
            ...(item.expiresAt === undefined ? {} : { expiresAt: item.expiresAt }),
            ...(route?.allowedModels === undefined ? {} : { allowedModels: route.allowedModels }),
            ...(route?.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
            ...(route?.authMode === undefined ? {} : { authMode: route.authMode }),
            ...(route?.models === undefined ? {} : { models: route.models }),
          }
        })
        const firstRoute = routeViews?.[0]
        return {
          modelProxy: {
            endpoint: firstRoute?.endpoint ?? modelProxyEndpoint(record.name, this.options.modelProxy?.sidecarPort, record.spec.modelProxy?.upstreamBaseUrl),
            sidecarName: modelProxyContainerName(record.name),
            state: proxyRunning ? 'running' as const : proxyInspect?.state === 'stopped' ? 'stopped' as const : 'unreachable' as const,
            ...(record.modelProxyCapabilityId === undefined ? { detached: true } : { capabilityId: record.modelProxyCapabilityId }),
            ...(record.modelProxyCapabilityExpiresAt === undefined ? {} : { expiresAt: record.modelProxyCapabilityExpiresAt }),
            ...(firstRoute === undefined
              ? record.modelProxyCapabilityId === undefined || record.spec.modelProxy === undefined
                ? {}
                : { provider: record.spec.modelProxy.provider, credentialId: record.spec.modelProxy.credentialId }
              : { provider: firstRoute.provider, credentialId: firstRoute.credentialId }),
            ...(routeViews === undefined || routeViews.length === 0 ? {} : { routes: routeViews }),
            ...(record.modelProxyAgentConfig === undefined ? {} : { agentConfig: record.modelProxyAgentConfig }),
          },
        }
      })()),
      ...(record.spec.agentRuntime === undefined ? {} : {
        agentRuntime: (() => {
          const mode = record.spec.agentRuntime.mode ?? 'http'
          const hostPort = record.spec.agentRuntime.containerPort === undefined
            ? undefined
            : inspect.publishedPorts?.[`${String(record.spec.agentRuntime.containerPort)}/tcp`]
          const usesUnixTunnel = agentSocketPath !== undefined
          const endpoint = usesUnixTunnel
            ? `unix://${agentSocketPath}`
            : hostPort === undefined
              ? undefined
              : `http://127.0.0.1:${String(hostPort)}`
          return {
            kind: record.spec.agentRuntime.kind,
            mode,
            ...(usesUnixTunnel ? { transport: 'unix' as const } : hostPort === undefined ? {} : { transport: 'tcp' as const }),
            ...(record.spec.agentRuntime.containerPort === undefined ? {} : { containerPort: record.spec.agentRuntime.containerPort }),
            ...(record.spec.agentRuntime.healthPath === undefined ? {} : { healthPath: record.spec.agentRuntime.healthPath }),
            ...(record.spec.agentRuntime.teamToolsPolicy === undefined ? {} : { teamToolsPolicy: record.spec.agentRuntime.teamToolsPolicy }),
            ...(endpoint === undefined ? {} : { endpoint }),
            ...(agentSocketPath === undefined ? {} : { socketPath: agentSocketPath }),
            state: inspect.state === 'running'
              ? (mode === 'command' || (usesUnixTunnel ? proxyRunning && agentSocketReady : hostPort !== undefined) ? 'running' : 'starting')
              : (inspect.state === 'unknown' ? 'unreachable' : 'stopped'),
          }
        })(),
      }),
    }
  }
}

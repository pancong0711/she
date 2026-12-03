/** Local companion API domain: host health, preferences and platform state. */

import { apiBase, getJson, localActionHeaders } from './http.js'
import { startJob, type JobSummary } from './jobs.js'

export interface CompanionHealth {
  readonly status: 'ok'
  readonly pid: number
  readonly repoRoot: string
  readonly distDir: string
  readonly controlSocketPath: string
  readonly brokerSocketPath: string
  readonly activeJobId: string | null
  readonly version: string
  readonly supervised?: boolean
  readonly sourceCheckout?: boolean
  readonly installRoot?: string
  readonly launcherVersion?: string
  readonly launcherInstalled?: boolean
}

export async function loadCompanionHealth(signal?: AbortSignal): Promise<CompanionHealth> {
  const payload = await getJson<{ ok: boolean; value?: CompanionHealth; error?: { message?: string } }>('/api/health', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'companion unavailable')
  return payload.value
}

export interface SandboxImagePreset {
  readonly id: string
  readonly label: string
  readonly image: string
  readonly description: string
  /** Image is expected to already exist in the local Docker daemon. */
  readonly localOnly?: boolean
}

export interface SandboxImageSource {
  readonly id: string
  readonly label: string
  readonly registryPrefix: string | null
  readonly description: string
}

export interface SandboxPreferences {
  readonly schema: 1
  readonly defaultImage: string
  readonly imageSource: string
  readonly networkMode: 'none' | 'egress' | 'model-proxy'
  readonly resources: { readonly cpus: number; readonly memoryMb: number; readonly pids: number }
}

export interface SandboxPreferencesResponse {
  readonly path: string
  readonly config: SandboxPreferences
  readonly catalog: readonly SandboxImagePreset[]
  readonly imageSources: readonly SandboxImageSource[]
  readonly localImages: readonly string[]
}

/**
 * Resolve a Docker Hub image through a selected mirror source. Full references
 * to another registry are kept as-is because Docker Hub mirrors cannot serve
 * arbitrary registries.
 */
export function resolveSandboxImage(image: string, source: SandboxImageSource | undefined, localOnly = false): string {
  const text = image.trim()
  if (text === '' || localOnly) return text
  const prefix = source?.registryPrefix?.trim().replace(/\/+$/, '') ?? ''
  if (prefix === '') return text
  const dockerHubReference = text.replace(/^(?:docker\.io|index\.docker\.io)\//, '')
  const stripped = dockerHubReference !== text
  const [first = '', ...rest] = dockerHubReference.split('/')
  const firstLooksLikeRegistry = rest.length > 0 && (first.includes('.') || first.includes(':') || first === 'localhost')
  if (!stripped && firstLooksLikeRegistry) return text
  const repository = rest.length === 0 ? `library/${first}` : [first, ...rest].join('/')
  return `${prefix}/${repository}`
}

export async function loadSandboxPreferences(signal?: AbortSignal): Promise<SandboxPreferencesResponse> {
  const payload = await getJson<{ ok: boolean; value?: SandboxPreferencesResponse; error?: { message?: string } }>('/api/sandbox/preferences', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'sandbox preferences unavailable')
  return payload.value
}

export async function saveSandboxPreferences(input: SandboxPreferences): Promise<SandboxPreferencesResponse> {
  const response = await fetch(`${apiBase()}/api/sandbox/preferences`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify(input),
  })
  const payload = await response.json() as { ok: boolean; value?: SandboxPreferencesResponse; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `sandbox preferences save failed: HTTP ${response.status}`)
  }
  return payload.value
}

export interface FeishuGatewayStatus {
  readonly schema: 1
  readonly checkedAt: number
  readonly envFile: {
    readonly path: string
    readonly exists: boolean
    readonly mode?: number
    readonly permissionsOk?: boolean
    readonly appId: string
    readonly appIdConfigured: boolean
    readonly appSecretConfigured: boolean
    readonly domain: 'feishu' | 'lark'
    readonly requireMention: boolean
    readonly allowedOpenIds: string
    readonly allowedChatIds: string
  }
  readonly runtime: {
    readonly entry: string
    readonly entryExists: boolean
    readonly running: boolean
    readonly pid: number | null
    readonly startedAt: number | null
    readonly lastError: string | null
    readonly logs: readonly { readonly at: number; readonly stream: string; readonly text: string }[]
  }
  readonly legacy?: boolean
  readonly preferred?: string
  readonly note: string
}

export async function loadFeishuGatewayStatus(signal?: AbortSignal): Promise<FeishuGatewayStatus> {
  const payload = await getJson<{ ok: boolean; value?: FeishuGatewayStatus; error?: { message?: string } }>('/api/feishu/gateway/status', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'Feishu gateway status unavailable')
  return payload.value
}

export interface FeishuGatewayConfigInput {
  readonly appId: string
  readonly appSecret: string
  readonly domain: 'feishu' | 'lark'
  readonly requireMention: boolean
  readonly allowedOpenIds: string
  readonly allowedChatIds: string
}

export async function saveFeishuGatewayConfig(input: FeishuGatewayConfigInput): Promise<FeishuGatewayStatus> {
  const response = await fetch(`${apiBase()}/api/feishu/gateway/config`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify(input),
  })
  const payload = await response.json() as { ok: boolean; value?: FeishuGatewayStatus; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `Feishu gateway config failed: HTTP ${response.status}`)
  }
  return payload.value
}

export async function controlFeishuGateway(action: 'start' | 'stop'): Promise<FeishuGatewayStatus> {
  const response = await fetch(`${apiBase()}/api/feishu/gateway/${action}`, {
    method: 'POST',
    headers: localActionHeaders(),
  })
  const payload = await response.json() as { ok: boolean; value?: FeishuGatewayStatus; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `Feishu gateway ${action} failed: HTTP ${response.status}`)
  }
  return payload.value
}

export const FEISHU4DSH_SOURCE_URL = 'git+https://github.com/pancong0711/feishu4dsh.git'

export interface Feishu4dshConnectorStatus {
  readonly schema: 1
  readonly installed: boolean
  readonly binary: 'feishu4dsh-gateway'
  readonly version: string | null
  readonly detail?: string
  readonly installRoot: string
  readonly packageName: 'feishu4dsh'
}

export async function loadFeishu4dshConnectorStatus(signal?: AbortSignal): Promise<Feishu4dshConnectorStatus> {
  const payload = await getJson<{ ok: boolean; value?: Feishu4dshConnectorStatus; error?: { message?: string } }>('/api/feishu4dsh/connector', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'feishu4dsh connector status unavailable')
  return payload.value
}

export async function installFeishu4dshConnector(version?: string): Promise<JobSummary> {
  return await startJob('feishu4dsh-connector-install', version === undefined || version.trim() === '' ? {} : { version: version.trim() })
}

export interface Feishu4dshStatus {
  readonly schema: 1
  readonly checkedAt: number
  readonly dsh: {
    readonly command: string
    readonly available: boolean
    readonly version: string | null
    readonly detail?: string
  }
  readonly profile: {
    readonly name: string
    readonly directory: string
    readonly packageFile: string
    readonly initialized: boolean
    readonly pluginInstalled: boolean
    readonly dependencySpec: string | null
  }
  readonly envFile: {
    readonly path: string
    readonly exists: boolean
    readonly mode?: number
    readonly appIdConfigured: boolean
    readonly appSecretConfigured: boolean
    readonly permissionsOk?: boolean
    readonly note: string
  }
  readonly service: {
    readonly unitExists: boolean
    readonly enabled: boolean
    readonly active: boolean
    readonly systemdAvailable: boolean
    readonly detail?: string
  }
  readonly prerequisitesReady: boolean
  readonly commands: {
    readonly installPlugin: string
    readonly installService: string
    readonly enableService: string
    readonly logs: string
  }
  readonly notes: readonly string[]
}

export async function loadFeishu4dshStatus(signal?: AbortSignal): Promise<Feishu4dshStatus> {
  const payload = await getJson<{ ok: boolean; value?: Feishu4dshStatus; error?: { message?: string } }>('/api/feishu4dsh', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'feishu4dsh status unavailable')
  return payload.value
}

export interface GatewayConfig {
  readonly schema: 1
  readonly channel: 'feishu4dsh'
  readonly enabled: boolean
  readonly adapterHealthUrl: string
  readonly secretBoundary: 'external-only'
}

export interface GatewayStatus {
  readonly schema: 1
  readonly checkedAt: number
  readonly config: GatewayConfig
  readonly controlPlane: {
    readonly reachable: boolean
    readonly httpStatus?: number
    readonly response?: unknown
    readonly error?: string
  }
  readonly adapter: {
    readonly configured: boolean
    readonly reachable: boolean
    /** Structured connector readiness; /status HTTP 200 alone is not enough. */
    readonly ready?: boolean
    readonly httpStatus?: number
    readonly detail?: string
    readonly response?: unknown
  }
  readonly secretBoundary: {
    readonly owner: string
    readonly sheReadsSecrets: boolean
    readonly note: string
  }
}

export async function loadGatewayStatus(signal?: AbortSignal): Promise<GatewayStatus> {
  const payload = await getJson<{ ok: boolean; value?: GatewayStatus; error?: { message?: string } }>('/api/gateway', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'gateway status unavailable')
  return payload.value
}

export async function saveGatewayConfig(input: { enabled: boolean; adapterHealthUrl: string }): Promise<GatewayStatus> {
  const response = await fetch(`${apiBase()}/api/gateway`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify(input),
  })
  const payload = await response.json() as { ok: boolean; value?: GatewayStatus; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `gateway config save failed: HTTP ${response.status}`)
  }
  return payload.value
}

export interface AutostartStatus {
  readonly enabled: boolean
  readonly mode: 'systemd-user' | 'xdg-autostart' | 'launch-agent' | 'windows-startup' | 'disabled' | 'unsupported' | string
  readonly path: string | null
  readonly note: string
}

export async function loadAutostart(signal?: AbortSignal): Promise<AutostartStatus> {
  const payload = await getJson<{ ok: boolean; value?: AutostartStatus; error?: { message?: string } }>('/api/autostart', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'autostart status unavailable')
  return payload.value
}

export async function setAutostart(enabled: boolean): Promise<AutostartStatus> {
  const response = await fetch(`${apiBase()}/api/autostart`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify({ enabled }),
  })
  const payload = await response.json() as { ok: boolean; value?: AutostartStatus; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `autostart update failed: HTTP ${response.status}`)
  }
  return payload.value
}

export interface PreflightCheck {
  readonly type: 'check'
  readonly status: 'ok' | 'warn' | 'fail'
  readonly label: string
  readonly detail: string
  readonly requirement: 'required' | 'recommended' | 'sandbox' | 'runtime' | 'development' | string
  readonly feature?: string
  readonly remediation?: string
}

export interface PreflightResult {
  readonly at: number | null
  readonly ok: boolean | null
  readonly sandboxReady?: boolean
  readonly persistenceReady?: boolean
  readonly checks: readonly PreflightCheck[]
  readonly warnings?: readonly PreflightCheck[]
  readonly summary?: {
    readonly requiredReady: boolean
    readonly sandboxReady: boolean
    readonly persistenceReady?: boolean
    readonly warnings: number
    readonly failures: number
  }
}

export async function loadPreflight(signal?: AbortSignal): Promise<PreflightResult> {
  const payload = await getJson<{ ok: boolean; value?: PreflightResult; error?: { message?: string } }>('/api/preflight', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'preflight unavailable')
  return payload.value
}

export interface WorkspaceAuthorization {
  readonly id: string
  readonly label: string
  readonly path: string
  readonly realPath: string
  readonly mode: 'read-only' | 'read-write'
  readonly authorizedAt: number
  readonly exists: boolean
  readonly isDirectory: boolean
  readonly readable: boolean
  readonly writable: boolean
  readonly leafAuthorized: boolean
  readonly warnings: readonly string[]
}

export interface WorkspaceListResponse {
  readonly path: string
  readonly workspaces: readonly WorkspaceAuthorization[]
}

export async function loadWorkspaces(signal?: AbortSignal): Promise<WorkspaceListResponse> {
  const payload = await getJson<{ ok: boolean; value?: WorkspaceListResponse; error?: { message?: string } }>('/api/workspaces', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'workspace list unavailable')
  return payload.value
}

export async function authorizeWorkspace(input: {
  readonly label: string
  readonly path: string
  readonly mode: 'read-only' | 'read-write'
}): Promise<WorkspaceListResponse> {
  const response = await fetch(`${apiBase()}/api/workspaces`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify(input),
  })
  const payload = await response.json() as { ok: boolean; value?: WorkspaceListResponse; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `workspace authorization failed: HTTP ${response.status}`)
  }
  return payload.value
}

export async function removeWorkspace(id: string): Promise<WorkspaceListResponse> {
  const response = await fetch(`${apiBase()}/api/workspaces/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: localActionHeaders(),
  })
  const payload = await response.json() as { ok: boolean; value?: WorkspaceListResponse; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `workspace removal failed: HTTP ${response.status}`)
  }
  return payload.value
}

export interface PlatformSupportRow {
  readonly feature: string
  readonly linux: string
  readonly macos: string
  readonly windows: string
}

export interface PlatformStatus {
  readonly schema: 1
  readonly checkedAt: number
  readonly runtime: {
    readonly platform: string
    readonly arch: string
    readonly release: string
    readonly node: string
    readonly uid: number | null
    readonly home: string
    readonly shell: string
    readonly wsl: boolean
    readonly distro?: string | null
    readonly pathSeparator: string
  }
  readonly docker: {
    readonly available: boolean
    readonly mode: string
    readonly version?: string
    readonly install?: PackageInstallInfo
  }
  readonly capabilities: Readonly<Record<string, boolean>>
  readonly supportMatrix: readonly PlatformSupportRow[]
  readonly notes: readonly string[]
}

export async function loadPlatformStatus(signal?: AbortSignal): Promise<PlatformStatus> {
  const payload = await getJson<{ ok: boolean; value?: PlatformStatus; error?: { message?: string } }>('/api/platform', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'platform status unavailable')
  return payload.value
}

export interface PackageInstallStep {
  readonly command: string
  readonly explanation: string
  readonly requiresRoot?: boolean
  readonly optional?: boolean
  readonly note?: string
}

export interface PackageInstallAlternative {
  readonly label: string
  readonly steps: readonly PackageInstallStep[]
}

export interface PackageInstallInfo {
  readonly mode: 'managed' | 'user-local' | 'instructions-only' | 'external' | string
  readonly title: string
  readonly commands: readonly string[]
  readonly steps?: readonly PackageInstallStep[]
  readonly alternatives?: readonly PackageInstallAlternative[]
  readonly url?: string
  readonly note: string
}

export interface HostCredentialMetadata {
  readonly id: string
  readonly provider: string
  readonly label?: string
  readonly backend: 'file'
  readonly createdAt: number
  readonly updatedAt: number
}

export interface HostCredentialStoreResponse {
  readonly path: string
  readonly credentials: readonly HostCredentialMetadata[]
  readonly credential?: HostCredentialMetadata
  readonly id?: string
  readonly removed?: boolean
}

export async function loadHostCredentials(signal?: AbortSignal): Promise<HostCredentialStoreResponse> {
  const payload = await getJson<{ ok: boolean; value?: HostCredentialStoreResponse; error?: { message?: string } }>('/api/credentials', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'host credentials unavailable')
  return payload.value
}

export async function saveHostCredential(input: {
  readonly id: string
  readonly provider: string
  readonly label?: string
  readonly secret: string
}): Promise<HostCredentialStoreResponse> {
  const response = await fetch(`${apiBase()}/api/credentials`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify(input),
    cache: 'no-store',
  })
  const payload = await response.json() as { ok: boolean; value?: HostCredentialStoreResponse; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `host credential save failed: HTTP ${response.status}`)
  }
  return payload.value
}

export async function deleteHostCredential(id: string): Promise<HostCredentialStoreResponse> {
  const response = await fetch(`${apiBase()}/api/credentials/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: localActionHeaders(),
    cache: 'no-store',
  })
  const payload = await response.json() as { ok: boolean; value?: HostCredentialStoreResponse; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `host credential removal failed: HTTP ${response.status}`)
  }
  return payload.value
}

export type OperationalHealthStatus = 'ok' | 'warn' | 'fail'

export interface OperationalHealthCheck {
  readonly id: string
  readonly label: string
  readonly status: OperationalHealthStatus
  readonly detail: string
  readonly remediation: string
  readonly target?: 'setup' | 'model-access' | 'sandboxes' | 'agents' | 'tasks'
  readonly route?: string
}

export interface OperationalHealthReport {
  readonly schema: 1
  readonly generatedAt: number
  readonly status: OperationalHealthStatus
  readonly ok: number
  readonly warn: number
  readonly fail: number
  readonly checks: readonly OperationalHealthCheck[]
  readonly components: {
    readonly companion: { readonly version: string | null; readonly supervised: boolean }
    readonly control: { readonly reachable: boolean; readonly worker: string | null; readonly schedulerLeader: boolean }
    readonly broker: { readonly reachable: boolean }
    readonly modelProxy: { readonly state: string | null; readonly activeCapabilities: number | null }
    readonly credentials: { readonly count: number | null }
    readonly capabilities: { readonly count: number | null }
    readonly sandboxes: { readonly total: number; readonly running: number; readonly failed: number; readonly proxyDegraded: number }
    readonly agents: { readonly enabled: number; readonly unhealthy: number }
    readonly tasks: { readonly total: number; readonly running: number; readonly attention: number }
  }
  readonly errors?: readonly string[]
}

export async function loadOperationalHealth(signal?: AbortSignal): Promise<OperationalHealthReport> {
  const payload = await getJson<{ ok: boolean; value?: OperationalHealthReport; error?: { message?: string } }>('/api/operational-health', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'operational health unavailable')
  return payload.value
}

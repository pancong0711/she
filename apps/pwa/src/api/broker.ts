/** Broker/sandbox API domain and sandbox agent recipe contracts. */

import type {
  SandboxAgentImageCheckRequest,
  SandboxAgentImageCheckResult,
  SandboxApplySettingsRequest,
  SandboxApplySettingsResult,
  SandboxAgentImagePin,
  SandboxBatchLifecycleRequest,
  SandboxBatchLifecycleResult,
  SandboxBrokerHealth,
  SandboxDiagnosticsView,
  SandboxExecRequest,
  SandboxExecResult,
  SandboxRepairResultView,
  SandboxRecreateRequest,
  SandboxImageInspectRequest,
  SandboxImageInspectResult,
  SandboxImagePullEvent,
  SandboxLogView,
  SandboxModelProxyAssignmentRequest,
  SandboxModelProxyAuditEventView,
  SandboxModelProxyConversionRequest,
  SandboxModelProxyHealthView,
  SandboxNetworkMigrationRequest,
  SandboxNetworkMigrationResult,
  SandboxNetworkMode,
  SandboxSpec,
  SandboxStats,
  SandboxView,
} from '@she/protocol'
import { apiBase, brokerBase, getJson, getResult, localActionHeaders, mutateResult } from './http.js'

export type {
  SandboxAgentImageCheckRequest,
  SandboxAgentImagePin,
  SandboxBatchLifecycleRequest,
  SandboxBatchLifecycleResult,
  SandboxLogView,
  SandboxAgentImageCheckResult,
  SandboxImageInspectRequest,
  SandboxImageInspectResult,
  SandboxDiagnosticsView,
  SandboxModelProxyAssignmentRequest,
  SandboxRepairResultView,
  SandboxRecreateRequest,
  SandboxModelProxyAuditEventView,
  SandboxModelProxyConversionRequest,
  SandboxModelProxyHealthView,
  SandboxNetworkMigrationRequest,
  SandboxNetworkMigrationResult,
  SandboxNetworkMode,
  SandboxSpec,
} from '@she/protocol'

export interface SandboxResult {
  readonly health: SandboxBrokerHealth
  readonly sandboxes: readonly SandboxView[]
}

export async function loadSandboxes(signal?: AbortSignal): Promise<SandboxResult> {
  const [health, sandboxes] = await Promise.all([
    getJson<SandboxBrokerHealth>(`${brokerBase()}/v1/health`, signal),
    getResult<readonly SandboxView[]>(`${brokerBase()}/v1/sandboxes`, signal),
  ])
  return { health, sandboxes }
}

export async function createSandbox(spec: SandboxSpec): Promise<SandboxView> {
  const response = await fetch(`${apiBase()}${brokerBase()}/v1/sandboxes`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify(spec),
  })
  const payload = await response.json() as { ok: boolean; value?: SandboxView; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `sandbox create failed: HTTP ${response.status}`)
  }
  return payload.value
}

export async function startSandbox(name: string): Promise<SandboxView> {
  return await mutateResult<SandboxView>('POST', `${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/start`, {})
}

export async function stopSandbox(name: string): Promise<SandboxView> {
  return await mutateResult<SandboxView>('POST', `${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/stop`, {})
}

export async function restartSandbox(name: string): Promise<SandboxView> {
  return await mutateResult<SandboxView>('POST', `${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/restart`, {})
}

/** Control-plane batch restart/recreate across all, Team or explicit Agents. */
export async function batchLifecycleSandboxes(
  input: SandboxBatchLifecycleRequest,
): Promise<SandboxBatchLifecycleResult> {
  return await mutateResult<SandboxBatchLifecycleResult>(
    'POST',
    '/v1/sandboxes/batch-lifecycle',
    input,
  )
}

export async function rotateSandboxModelProxy(name: string): Promise<SandboxView> {
  return await mutateResult<SandboxView>('POST', `${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/model-proxy/rotate`, {})
}

export async function convertSandboxToModelProxy(
  name: string,
  input: SandboxModelProxyConversionRequest,
): Promise<SandboxView> {
  return await mutateResult<SandboxView>(
    'POST',
    `${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/model-proxy/convert`,
    input,
  )
}

export async function assignSandboxModelProxyCredential(
  name: string,
  input: SandboxModelProxyAssignmentRequest,
): Promise<SandboxView> {
  return await mutateResult<SandboxView>(
    'POST',
    `${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/model-proxy/assign`,
    input,
  )
}

export async function detachSandboxModelProxyCredential(name: string): Promise<SandboxView> {
  return await mutateResult<SandboxView>(
    'POST',
    `${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/model-proxy/detach`,
    {},
  )
}

export async function checkSandboxModelProxyHealth(name: string): Promise<SandboxModelProxyHealthView> {
  return await getResult<SandboxModelProxyHealthView>(`${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/model-proxy/health`)
}

export async function loadModelProxyAudit(
  limit = 100,
  signal?: AbortSignal,
): Promise<readonly SandboxModelProxyAuditEventView[]> {
  const safeLimit = Math.max(1, Math.min(500, Math.trunc(limit)))
  return await getResult<readonly SandboxModelProxyAuditEventView[]>(
    `${brokerBase()}/v1/model-proxy/audit?limit=${String(safeLimit)}`,
    signal,
  )
}

export async function loadSandboxModelProxyAudit(
  name: string,
  limit = 50,
  signal?: AbortSignal,
): Promise<readonly SandboxModelProxyAuditEventView[]> {
  const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)))
  return await getResult<readonly SandboxModelProxyAuditEventView[]>(
    `${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/model-proxy/audit?limit=${String(safeLimit)}`,
    signal,
  )
}

export async function destroySandbox(name: string, preserveData: boolean): Promise<void> {
  await mutateResult<null>('DELETE', `${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}?preserveData=${String(preserveData)}`)
}

export async function checkSandboxAgentImage(input: SandboxAgentImageCheckRequest): Promise<SandboxAgentImageCheckResult> {
  return await mutateResult<SandboxAgentImageCheckResult>('POST', `${brokerBase()}/v1/images/agent-check`, input)
}

/** Read-only local image identity/label inspection; used by the recreate wizard to discover a rebuilt image ID. */
export async function inspectSandboxImage(
  input: SandboxImageInspectRequest,
): Promise<SandboxImageInspectResult> {
  return await mutateResult<SandboxImageInspectResult>('POST', `${brokerBase()}/v1/images/inspect`, input)
}

export async function pullSandboxImage(
  image: string,
  onEvent?: (event: SandboxImagePullEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`${apiBase()}${brokerBase()}/v1/images/pull`, {
    method: 'POST',
    headers: { ...localActionHeaders(), accept: 'application/x-ndjson' },
    body: JSON.stringify({ image }),
    cache: 'no-store',
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok || response.body === null) {
    throw new Error(`sandbox image pull failed: HTTP ${response.status}`)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line !== '') {
          let event: SandboxImagePullEvent
          try { event = JSON.parse(line) as SandboxImagePullEvent } catch {
            throw new Error('invalid sandbox image pull progress event')
          }
          onEvent?.(event)
          if (event.type === 'error') throw new Error(event.error.message)
        }
        newline = buffer.indexOf('\n')
      }
    }
  } finally {
    reader.releaseLock()
  }
}

export async function execSandbox(name: string, request: SandboxExecRequest): Promise<SandboxExecResult> {
  const response = await fetch(`${apiBase()}${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/exec`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify(request),
  })
  const payload = await response.json() as { ok: boolean; value?: SandboxExecResult; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `sandbox exec failed: HTTP ${response.status}`)
  }
  return payload.value
}

export interface SandboxAgentRecipeCommand {
  readonly command: readonly string[]
  readonly cwd: string
  readonly timeoutMs: number
}

export interface SandboxAgentRecipe {
  readonly schema: 1
  readonly id: string
  readonly label: string
  readonly description: string
  readonly packageName: string
  readonly version: string
  readonly binary: string
  readonly image: string
  readonly networkMode: 'none' | 'egress' | 'model-proxy'
  readonly recommendedResources?: { readonly cpus: number; readonly memoryMb: number; readonly pids: number }
  readonly requirements: readonly string[]
  readonly notes: readonly string[]
  readonly runtimeStatus: 'chat-routable' | 'install-only' | 'bridge-only'
  readonly capabilities: {
    readonly chatRoutable: boolean
    readonly modelDiscovery: boolean
    readonly sessionResume: boolean
  }
  readonly knownVersions: readonly string[]
  readonly install: SandboxAgentRecipeCommand
  readonly verify: SandboxAgentRecipeCommand
  readonly bootstrap: SandboxAgentRecipeCommand
  readonly smoke: SandboxAgentRecipeCommand
  readonly modelProxySupport: {
    readonly mode: 'managed-config' | 'environment' | 'unsupported'
    readonly detail: string
    /** Upstream protocols required by this harness; omitted for legacy/unsupported recipes. */
    readonly protocols?: readonly ('openai-chat' | 'openai-responses' | 'anthropic-messages')[]
    /** Maximum Provider Route count accepted by the managed config writer. */
    readonly maxRoutes?: number
  }
  readonly imageBuildNetwork: readonly string[]
  readonly imageBuildWarning?: string
  readonly imageBuildMode: 'package' | 'runtime-worker'
  readonly imageBuildBaseImage?: string
  /** Expected content revision of the current Companion runtime assets. */
  readonly expectedAssetRevision?: string
  readonly runtime?: {
    readonly kind: string
    readonly mode?: 'http' | 'command'
    readonly containerPort?: number
    readonly healthPath?: string
    readonly command: readonly string[]
  }
  readonly exampleCommand?: string
  readonly installedVersions?: readonly { readonly version: string; readonly installedAt: number; readonly sandboxName?: string }[]
}

export interface SandboxAgentVersionResolution {
  readonly schema: 1
  readonly agentId: string
  readonly packageName: string
  readonly requested: string
  readonly resolved: string
  readonly exact: boolean
  readonly fallback: boolean
  readonly verified: boolean
  readonly registry: string | null
  readonly latest: string
  readonly availableVersions: readonly string[]
  readonly warning?: string
  readonly recipe: SandboxAgentRecipe
}

export async function resolveSandboxAgentVersion(agentId: string, version: string, signal?: AbortSignal): Promise<SandboxAgentVersionResolution> {
  const params = new URLSearchParams({ agentId, version })
  const payload = await getJson<{ ok: boolean; value?: SandboxAgentVersionResolution; error?: { message?: string } }>(`/api/sandbox/agent-recipes/resolve?${params.toString()}`, signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'agent version resolution failed')
  return payload.value
}

export async function recordSandboxAgentInstall(input: { agentId: string; version: string; success: boolean; sandboxName?: string }): Promise<void> {
  const response = await fetch(`${apiBase()}/api/sandbox/agent-recipes/record-install`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify(input),
  })
  const payload = await response.json() as { ok: boolean; error?: { message?: string } }
  if (!response.ok || !payload.ok) throw new Error(payload.error?.message ?? `agent install record failed: HTTP ${response.status}`)
}

export async function loadSandboxAgentRecipes(signal?: AbortSignal): Promise<readonly SandboxAgentRecipe[]> {
  const payload = await getJson<{ ok: boolean; value?: readonly SandboxAgentRecipe[]; error?: { message?: string } }>('/api/sandbox/agent-recipes', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'sandbox agent recipes unavailable')
  return payload.value
}

export async function loadSandboxDiagnostics(name: string, signal?: AbortSignal): Promise<SandboxDiagnosticsView> {
  return await getResult<SandboxDiagnosticsView>(`${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/diagnostics`, signal)
}

export async function recreateSandbox(name: string, input: SandboxRecreateRequest = {}): Promise<SandboxView> {
  return await mutateResult<SandboxView>(
    'POST',
    `${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/recreate`,
    input,
  )
}

/** Control-plane apply-settings route: one transactional container-level change. */
export async function applySandboxSettings(
  name: string,
  input: SandboxApplySettingsRequest,
): Promise<SandboxApplySettingsResult> {
  return await mutateResult<SandboxApplySettingsResult>(
    'POST',
    `/v1/sandboxes/${encodeURIComponent(name)}/apply-settings`,
    input,
  )
}

/** Control-plane network-family migration route (transactional sidecar/network/capability cutover). */
export async function migrateSandboxNetwork(
  name: string,
  input: SandboxNetworkMigrationRequest,
): Promise<SandboxNetworkMigrationResult> {
  return await mutateResult<SandboxNetworkMigrationResult>(
    'POST',
    `/v1/sandboxes/${encodeURIComponent(name)}/network-migrate`,
    input,
  )
}

export async function repairSandbox(name: string): Promise<SandboxRepairResultView> {
  return await mutateResult<SandboxRepairResultView>('POST', `${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/repair`, {})
}

export async function loadSandboxLogs(name: string, tail = 200, signal?: AbortSignal): Promise<SandboxLogView> {
  const safeTail = Math.max(1, Math.min(1_000, Math.trunc(tail)))
  return await getResult<SandboxLogView>(`${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/logs?tail=${String(safeTail)}`, signal)
}

export async function loadSandboxStats(name: string, signal?: AbortSignal): Promise<SandboxStats | undefined> {
  const value = await getResult<SandboxStats | null>(
    `${brokerBase()}/v1/sandboxes/${encodeURIComponent(name)}/stats`,
    signal,
  )
  return value ?? undefined
}

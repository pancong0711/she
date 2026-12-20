/** Companion/core update, home migration and release-channel API. */

import { apiBase, getJson, localActionHeaders, mutateResult } from './http.js'

export interface CompanionUpdateCheck {
  readonly current: string
  readonly available: string
  readonly needsUpdate: boolean
  readonly manifest: unknown
  readonly channel?: string
  readonly buildId?: number
  readonly commit?: string
}

export async function restartCompanion(): Promise<void> {
  await companionAction('restart')
}

export async function shutdownCompanion(): Promise<void> {
  await companionAction('shutdown')
}

export async function checkCompanionUpdate(manifestUrl: string): Promise<CompanionUpdateCheck> {
  const response = await fetch(`${apiBase()}/api/companion/update/check`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify({ manifestUrl }),
  })
  const payload = await response.json() as { ok: boolean; value?: CompanionUpdateCheck; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `companion update check failed: HTTP ${response.status}`)
  }
  return payload.value
}

export async function applyCompanionUpdate(manifestUrl: string): Promise<{ from: string; to: string; restarting: boolean }> {
  const response = await fetch(`${apiBase()}/api/companion/update/apply`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify({ manifestUrl }),
  })
  const payload = await response.json() as { ok: boolean; value?: { from: string; to: string; restarting: boolean }; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `companion update failed: HTTP ${response.status}`)
  }
  return payload.value
}

export interface CoreStatus {
  readonly companion: string
  readonly supervisor: {
    readonly state: 'running' | 'stopped'
    readonly external?: boolean
    readonly pid: number | null
    readonly startedAt: number | null
    readonly lastError: string | null
    readonly logs: readonly { readonly at: number; readonly stream: string; readonly text: string }[]
  }
  readonly installed: {
    readonly root: string
    readonly current: string | null
    readonly currentTarget: string | null
    readonly previous: string | null
    readonly previousTarget: string | null
  }
  readonly controlPlane: { readonly reachable: boolean; readonly httpStatus?: number; readonly response?: unknown; readonly error?: string }
  readonly broker: { readonly reachable: boolean; readonly httpStatus?: number; readonly response?: unknown; readonly error?: string }
  readonly lastUpdate: {
    readonly at: number
    readonly manifestUrl: string
    readonly from: string | null
    readonly to: string
    readonly status: string
  } | null
}

export interface CoreUpdateCheck {
  readonly current: string | null
  readonly available: string | null
  readonly needsUpdate: boolean
  readonly manifest: unknown
  readonly channel?: string
  readonly buildId?: number
  readonly commit?: string
}

export interface UpdateStatusItem {
  readonly manifestUrl: string
  readonly current: string | null
  readonly available: string | null
  readonly needsUpdate: boolean
  readonly channel?: string
  readonly buildId?: number
  readonly commit?: string
  readonly error?: string
}

export interface HomeMigrationItem {
  readonly name: 'app' | 'config' | 'state' | string
  readonly from: string
  readonly to: string
  readonly sourceExists: boolean
  readonly targetExists: boolean
  readonly needed: boolean
  readonly reason?: string
}

export interface HomeStatus {
  readonly schema: 1
  readonly sheHome: string
  readonly paths: Readonly<Record<string, unknown>>
  readonly migration: readonly HomeMigrationItem[]
}

export interface HomeRelocationReport {
  readonly schema: 1
  readonly from: string
  readonly to: string
  readonly pointerPath: string
  readonly migratedAt: string
  readonly restarting: boolean
  readonly note: string
}

export async function relocateHome(targetHome: string): Promise<HomeRelocationReport> {
  const response = await fetch(`${apiBase()}/api/home/relocate`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify({ targetHome }),
  })
  const payload = await response.json() as { ok: boolean; value?: HomeRelocationReport; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `SHE_HOME relocation failed: HTTP ${response.status}`)
  }
  return payload.value
}

export interface HomeMigrationReport {
  readonly schema: 1
  readonly migratedAt: string
  readonly sheHome: string
  readonly copied: readonly HomeMigrationItem[]
  readonly skipped: readonly HomeMigrationItem[]
  readonly note: string
}

export async function loadHomeStatus(signal?: AbortSignal): Promise<HomeStatus> {
  const payload = await getJson<{ ok: boolean; value?: HomeStatus; error?: { message?: string } }>('/api/home/status', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'SHE_HOME status unavailable')
  return payload.value
}

export async function migrateHome(): Promise<HomeMigrationReport> {
  const response = await fetch(`${apiBase()}/api/home/migrate`, { method: 'POST', headers: localActionHeaders() })
  const payload = await response.json() as { ok: boolean; value?: HomeMigrationReport; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `SHE_HOME migration failed: HTTP ${response.status}`)
  }
  return payload.value
}

export interface UpdatesStatus {
  readonly schema: 1
  readonly checkedAt: number
  readonly sheHome: string
  readonly channel?: 'stable' | 'dev'
  readonly app: UpdateStatusItem
  readonly core: UpdateStatusItem
}

export async function loadUpdatesStatus(channel: 'stable' | 'dev' = 'stable', signal?: AbortSignal): Promise<UpdatesStatus> {
  const query = `?channel=${channel === 'dev' ? 'dev' : 'stable'}`
  const payload = await getJson<{ ok: boolean; value?: UpdatesStatus; error?: { message?: string } }>(`/api/updates/status${query}`, signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'update status unavailable')
  return payload.value
}

export async function loadCoreStatus(signal?: AbortSignal): Promise<CoreStatus> {
  const payload = await getJson<{ ok: boolean; value?: CoreStatus; error?: { message?: string } }>('/api/core/status', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'core status unavailable')
  return payload.value
}

export interface CoreActionResult {
  readonly action: 'start' | 'stop' | 'restart'
  readonly health: {
    readonly ok?: boolean
    readonly external?: boolean
    readonly control?: unknown
    readonly broker?: unknown
    readonly error?: string
  }
  readonly status: CoreStatus
}

export async function coreAction(action: 'start' | 'stop' | 'restart'): Promise<CoreActionResult> {
  const response = await fetch(`${apiBase()}/api/core/${action}`, {
    method: 'POST',
    headers: localActionHeaders(),
    signal: AbortSignal.timeout(30_000),
  })
  const payload = await response.json() as { ok: boolean; value?: CoreActionResult; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value?.status === undefined) {
    throw new Error(payload.error?.message ?? `core action failed: HTTP ${response.status}`)
  }
  return payload.value
}

export async function checkCoreUpdate(manifestUrl: string): Promise<CoreUpdateCheck> {
  const response = await fetch(`${apiBase()}/api/core/update/check`, {
    method: 'POST',
    headers: localActionHeaders(),
    body: JSON.stringify({ manifestUrl }),
  })
  const payload = await response.json() as { ok: boolean; value?: CoreUpdateCheck; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `update check failed: HTTP ${response.status}`)
  }
  return payload.value
}

export function isVersionOlder(current: string | undefined, minimum: string): boolean {
  if (current === undefined) return true
  const parse = (value: string): number[] => value.replace(/^v/, '').split('.').map(part => Number.parseInt(part, 10) || 0)
  const left = parse(current)
  const right = parse(minimum)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    if (a !== b) return a < b
  }
  return false
}


async function companionAction(action: 'restart' | 'shutdown'): Promise<void> {
  const response = await fetch(`${apiBase()}/api/companion/${action}`, {
    method: 'POST',
    headers: localActionHeaders(),
  })
  const payload = await response.json() as { ok: boolean; error?: { message?: string } }
  if (!response.ok || !payload.ok) throw new Error(payload.error?.message ?? `companion ${action} failed: HTTP ${response.status}`)
}

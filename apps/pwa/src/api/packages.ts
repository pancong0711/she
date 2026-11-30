/** Companion package catalog API domain. */

import { getJson } from './http.js'
import type { PackageInstallInfo } from './companion.js'

export interface PackageInfo {
  readonly id: string
  readonly name: string
  readonly kind: 'component' | 'core' | 'runtime' | 'tool' | 'agent' | string
  readonly installedVersion: string | null
  readonly previousVersion?: string | null
  readonly state: string
  readonly requirement?: 'required' | 'recommended' | 'sandbox' | 'optional' | string
  readonly requiredFor?: readonly string[]
  readonly management: 'launcher' | 'core-update' | 'bootstrap' | 'instructions-only' | 'external' | string
  readonly manifestUrl?: string
  readonly note: string
  readonly install?: PackageInstallInfo
}

export async function loadPackages(signal?: AbortSignal): Promise<readonly PackageInfo[]> {
  const payload = await getJson<{ ok: boolean; value?: readonly PackageInfo[]; error?: { message?: string } }>('/api/packages', signal)
  if (!payload.ok || payload.value === undefined) throw new Error(payload.error?.message ?? 'package catalog unavailable')
  return payload.value
}

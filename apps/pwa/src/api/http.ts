/** Shared browser HTTP transport for PWA API domains. */

import { COMPANION_MIN_VERSION } from './constants.js'
import { QueryCoordinator } from './query-coordinator.js'
import { RequestDeduper } from './request-deduper.js'

const COMPANION_KEY = 'she.companionUrl'
const getRequestDeduper = new RequestDeduper()
const queryCoordinator = new QueryCoordinator()

export const DEFAULT_COMPANION_URL = 'http://127.0.0.1:8787'

export function isLocalOrigin(): boolean {
  return ['127.0.0.1', 'localhost', '::1'].includes(window.location.hostname)
}

export function getCompanionUrl(): string {
  return localStorage.getItem(COMPANION_KEY)?.trim() || DEFAULT_COMPANION_URL
}

export function setCompanionUrl(value: string): void {
  const normalized = value.trim().replace(/\/+$/, '')
  if (normalized === '') localStorage.removeItem(COMPANION_KEY)
  else localStorage.setItem(COMPANION_KEY, normalized)
}

export function apiBase(): string {
  return isLocalOrigin() ? '' : getCompanionUrl().replace(/\/+$/, '')
}

export function brokerBase(): string {
  return '/broker'
}

function companionTargetLabel(): string {
  return isLocalOrigin() ? window.location.origin : (apiBase() || DEFAULT_COMPANION_URL)
}

function companionNetworkError(error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error)
  return new Error(
    `无法连接本地 companion（${companionTargetLabel()}）：${detail}。`
    + `请确认 companion v${COMPANION_MIN_VERSION}+ 正在运行；从 GitHub Pages 首次访问时，请在浏览器提示中允许“本地网络访问”，并确认没有拦截 http://127.0.0.1 的 HTTPS→HTTP 请求。`,
  )
}

interface FetchJsonResult<T> {
  readonly notModified: boolean
  readonly value?: T
  readonly etag?: string
}

async function fetchJson<T>(path: string, signal?: AbortSignal, etag?: string): Promise<FetchJsonResult<T>> {
  let response: Response
  try {
    response = await fetch(`${apiBase()}${path}`, {
      // Only the validator is conditionally attached. `cache: no-store` keeps
      // the browser out of the way so this module owns TTL and revalidation;
      // companion CORS explicitly allows `if-none-match` and exposes `etag`.
      headers: {
        accept: 'application/json',
        ...(etag === undefined || etag === '' ? {} : { 'if-none-match': etag }),
      },
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (cause) {
    throw companionNetworkError(cause)
  }
  if (response.status === 304) {
    const responseEtag = response.headers.get('etag')?.trim()
    return {
      notModified: true,
      ...(responseEtag !== undefined && responseEtag !== '' ? { etag: responseEtag } : etag === undefined ? {} : { etag }),
    }
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`)
  const value = await response.json() as T
  const responseEtag = response.headers.get('etag')?.trim()
  return {
    notModified: false,
    value,
    ...(responseEtag === undefined || responseEtag === '' ? {} : { etag: responseEtag }),
  }
}

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  // Signals are caller-specific, so they bypass shared in-flight requests.
  if (signal !== undefined) {
    const fetched = await fetchJson<T>(path, signal)
    if (fetched.notModified || fetched.value === undefined) {
      throw new Error('HTTP 304 returned for an unconditional SHE read')
    }
    return fetched.value
  }
  const base = apiBase()
  const key = `${base}${path}`
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await queryCoordinator.waitForMutations()
    const fresh = queryCoordinator.getEntry<T>(key)
    if (fresh !== undefined) return fresh.value
    const generation = queryCoordinator.version
    const revalidate = queryCoordinator.getStaleEntry<T>(key)
    try {
      const fetched = await getRequestDeduper.runAbortable(
        key,
        async requestSignal => await fetchJson<T>(path, requestSignal, revalidate?.etag),
      )
      if (fetched.notModified) {
        if (revalidate === undefined) throw new Error('HTTP 304 returned without a cached SHE response')
        if (queryCoordinator.version !== generation) {
          if (attempt === 0) continue
          return revalidate.value
        }
        queryCoordinator.set(key, revalidate.value, fetched.etag ?? revalidate.etag)
        return revalidate.value
      }
      if (fetched.value === undefined) throw new Error('SHE read returned an empty JSON response')
      if (queryCoordinator.version !== generation) {
        if (attempt === 0) continue
        return fetched.value
      }
      queryCoordinator.set(key, fetched.value, fetched.etag)
      return fetched.value
    } catch (error) {
      // A mutation invalidated/aborted this read. Wait for the mutation
      // barrier and retry once so callers receive post-mutation state.
      if (attempt === 0 && queryCoordinator.version !== generation) continue
      // Keep the page usable during transient control-plane/companion blips:
      // fall back to the last same-generation read instead of blanking the UI.
      const stale = queryCoordinator.getStale<T>(key)
      if (stale !== undefined) return stale
      throw error
    }
  }
  throw new Error('SHE request was invalidated repeatedly by concurrent mutations')
}

export async function getResult<T>(path: string, signal?: AbortSignal): Promise<T> {
  const payload = await getJson<{ ok: boolean; value?: T; error?: { message?: string } }>(path, signal)
  if (!payload.ok) throw new Error(payload.error?.message ?? 'SHE request failed')
  return payload.value as T
}

export async function mutateResult<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  getRequestDeduper.clear()
  const endMutation = queryCoordinator.beginMutation()
  try {
    let response: Response
    try {
      response = await fetch(`${apiBase()}${path}`, {
        method,
        headers: {
          ...localActionHeaders(),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        cache: 'no-store',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch (cause) {
      throw companionNetworkError(cause)
    }
    let payload: { ok?: boolean; value?: T; error?: { message?: string } }
    try {
      payload = await response.json() as typeof payload
    } catch {
      throw new Error(`HTTP ${response.status}: invalid JSON response`)
    }
    if (!response.ok || !payload.ok) throw new Error(payload.error?.message ?? `HTTP ${response.status}: request failed`)
    // Only successful mutations invalidate the cache; the barrier still keeps
    // concurrent readers from observing intermediate pre/post state.
    queryCoordinator.invalidateAll()
    return payload.value as T
  } finally {
    endMutation()
  }
}

const PAIRING_TOKEN_KEY = 'she.pairingToken'

export function getPairingToken(): string | undefined {
  try {
    const value = localStorage.getItem(PAIRING_TOKEN_KEY)?.trim()
    return value === undefined || value === '' ? undefined : value
  } catch {
    return undefined
  }
}

export function setPairingToken(value: string | null | undefined): void {
  try {
    const normalized = value?.trim() ?? ''
    if (normalized === '') localStorage.removeItem(PAIRING_TOKEN_KEY)
    else localStorage.setItem(PAIRING_TOKEN_KEY, normalized)
  } catch {
    // localStorage can be unavailable in hardened browser contexts.
  }
}

/** Headers required by companion local-action endpoints. */
/** Invalidate all cached reads after a mutation performed outside mutateResult. */
export function invalidateQueries(): void {
  getRequestDeduper.clear()
  queryCoordinator.invalidateAll()
}

export function localActionHeaders(): Record<string, string> {
  const pairingToken = getPairingToken()
  return {
    accept: 'application/json',
    'content-type': 'application/json',
    'x-she-local-action': '1',
    ...(pairingToken === undefined ? {} : { 'x-she-pairing-token': pairingToken }),
  }
}

/** Shared browser HTTP transport for PWA API domains. */

import { RequestDeduper } from './request-deduper.js'

const COMPANION_KEY = 'she.companionUrl'
const getRequestDeduper = new RequestDeduper()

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
    + '请确认 companion v0.7.31+ 正在运行；从 GitHub Pages 首次访问时，请在浏览器提示中允许“本地网络访问”，并确认没有拦截 http://127.0.0.1 的 HTTPS→HTTP 请求。',
  )
}

async function fetchJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${apiBase()}${path}`, {
      // `cache-control` is not a CORS-safelisted request header. Omitting it
      // prevents an unnecessary cross-origin preflight on every read.
      headers: { accept: 'application/json' },
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (cause) {
    throw companionNetworkError(cause)
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`)
  return await response.json() as T
}

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  // Signals are caller-specific, so they bypass shared in-flight requests.
  if (signal !== undefined) return await fetchJson<T>(path, signal)
  const base = apiBase()
  return await getRequestDeduper.run(`${base}${path}`, async () => await fetchJson<T>(path))
}

export async function getResult<T>(path: string, signal?: AbortSignal): Promise<T> {
  const payload = await getJson<{ ok: boolean; value?: T; error?: { message?: string } }>(path, signal)
  if (!payload.ok) throw new Error(payload.error?.message ?? 'SHE request failed')
  return payload.value as T
}

export async function mutateResult<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  getRequestDeduper.clear()
  let response: Response
  try {
    response = await fetch(`${apiBase()}${path}`, {
      method,
      headers: {
        accept: 'application/json',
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
  return payload.value as T
}

/** Headers required by companion local-action endpoints. */
export function localActionHeaders(): Record<string, string> {
  return { accept: 'application/json', 'content-type': 'application/json', 'x-she-local-action': '1' }
}

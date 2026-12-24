/** Minimal JSON response helpers for the Unix-socket HTTP gateway. */

import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SheError } from '@she/protocol'

/**
 * Read endpoints that are safe to revalidate with a browser-private ETag.
 * Mutations, admin/secret inspection and streaming state stay `no-store`.
 */
const CACHEABLE_GET_PREFIXES = [
  '/v1/agent-groups',
  '/v1/agent-registry',
  '/v1/agents',
  '/v1/approval-grants',
  '/v1/approvals',
  '/v1/artifacts',
  '/v1/conversation-routes',
  '/v1/group-backup-connections',
  '/v1/proposals',
  '/v1/runtime/activity',
  '/v1/schedules',
  '/v1/shared-topology',
  '/v1/shared-workspaces',
  '/v1/task-execution-grants',
  '/v1/tasks',
  '/v1/team-federation-links',
  '/v1/team-lead-grants',
  '/v1/topics',
  '/v1/user-agent-grants',
  '/v1/worker-data-leases',
  '/v1/worker-grants',
  '/v1/workspaces',
] as const

function requestedPath(request: IncomingMessage): string {
  try {
    return new URL(request.url ?? '/', 'http://localhost').pathname
  } catch {
    return ''
  }
}

function cacheableGet(request: IncomingMessage | undefined, status: number): boolean {
  if (request === undefined || request.method !== 'GET' || status !== 200) return false
  const pathname = requestedPath(request)
  return CACHEABLE_GET_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

function etagFor(body: string): string {
  return `"${createHash('sha256').update(body).digest('base64url').slice(0, 32)}"`
}

function normalizeEtagToken(value: string): string {
  return value.trim().replace(/^W\//, '')
}

function ifNoneMatchMatches(header: string | string[] | undefined, etag: string): boolean {
  if (header === undefined) return false
  const target = normalizeEtagToken(etag)
  const values = (Array.isArray(header) ? header : [header])
    .flatMap(value => value.split(','))
  return values.some(value => {
    const token = value.trim()
    return token === '*' || normalizeEtagToken(token) === target
  })
}

export function jsonWrite(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  const request = (response as ServerResponse & { readonly req?: IncomingMessage }).req
  if (cacheableGet(request, status)) {
    const etag = etagFor(body)
    if (ifNoneMatchMatches(request?.headers['if-none-match'], etag)) {
      response.writeHead(304, {
        etag,
        'cache-control': 'private, no-cache',
      })
      response.end()
      return
    }
    response.writeHead(status, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'private, no-cache',
      etag,
    })
    response.end(body)
    return
  }
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  response.end(body)
}

export function resultOk<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

export function resultErr(error: SheError): { ok: false; error: SheError } {
  return { ok: false, error }
}

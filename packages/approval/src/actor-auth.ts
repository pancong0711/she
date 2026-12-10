/** HMAC-authenticated actor assertions for trusted connector approval actions. */

import { createHmac, timingSafeEqual } from 'node:crypto'
import type { ApprovalPrincipal } from './types.js'

export const APPROVAL_ACTOR_HEADERS = {
  kind: 'x-she-approval-actor-kind',
  id: 'x-she-approval-actor-id',
  grantId: 'x-she-approval-actor-grant-id',
  timestamp: 'x-she-approval-actor-timestamp',
  signature: 'x-she-approval-actor-signature',
} as const

export interface ApprovalActorAssertionInput {
  readonly secret: string
  readonly actor: ApprovalPrincipal
  readonly method: string
  readonly pathname: string
  /** Unix epoch milliseconds; defaults to Date.now(). */
  readonly timestamp?: number
}

export interface ApprovalActorAssertion {
  readonly timestamp: string
  readonly signature: string
}

export interface VerifyApprovalActorAssertionInput {
  readonly secret: string
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>
  readonly method: string
  readonly pathname: string
  readonly now?: number
  readonly maxSkewMs?: number
}

function headerValue(headers: VerifyApprovalActorAssertionInput['headers'], name: string): string | undefined {
  const value = headers[name]
  if (typeof value === 'string') return value.trim() === '' ? undefined : value.trim()
  if (Array.isArray(value) && value.length === 1) {
    const first = value[0]?.trim()
    return first === undefined || first === '' ? undefined : first
  }
  return undefined
}

function canonicalActorPayload(input: {
  readonly timestamp: string
  readonly method: string
  readonly pathname: string
  readonly kind: string
  readonly id: string
  readonly grantId: string
}): string {
  return [
    input.timestamp,
    input.method.toUpperCase(),
    input.pathname,
    input.kind,
    input.id,
    input.grantId,
  ].join('\n')
}

function actorFields(actor: ApprovalPrincipal): { kind: string; id: string; grantId: string } | undefined {
  if (actor.kind === 'user') {
    return { kind: actor.kind, id: actor.id.trim(), grantId: '' }
  }
  if (actor.kind === 'leader') {
    return { kind: actor.kind, id: actor.id.trim(), grantId: actor.grantId.trim() }
  }
  return undefined
}

/** Whether a request attempts to carry a signed actor assertion, even if malformed. */
export function hasApprovalActorAssertion(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
): boolean {
  return Object.values(APPROVAL_ACTOR_HEADERS).some(name => headers[name] !== undefined)
}

/**
 * Creates the timestamp and signature headers for one approval action request.
 * The canonical payload intentionally binds method and pathname so a signature
 * cannot be replayed against a different approval entry point.
 */
export function createApprovalActorAssertion(input: ApprovalActorAssertionInput): ApprovalActorAssertion {
  const secret = input.secret.trim()
  if (secret === '') throw new Error('approval actor secret must not be empty')
  const fields = actorFields(input.actor)
  if (fields === undefined || fields.id === '') throw new Error('approval actor id must not be empty')
  if (fields.kind === 'leader' && fields.grantId === '') throw new Error('leader approval actor requires a grant id')
  const timestamp = String(input.timestamp ?? Date.now())
  const signature = createHmac('sha256', secret)
    .update(canonicalActorPayload({
      timestamp,
      method: input.method,
      pathname: input.pathname,
      kind: fields.kind,
      id: fields.id,
      grantId: fields.grantId,
    }))
    .digest('base64url')
  return { timestamp, signature }
}

/**
 * Verifies a signed actor assertion and returns the principal it represents.
 * Missing or invalid assertions return undefined; callers must distinguish
 * "header absent" with hasApprovalActorAssertion() and fail closed when needed.
 */
export function verifyApprovalActorAssertion(input: VerifyApprovalActorAssertionInput): ApprovalPrincipal | undefined {
  const secret = input.secret.trim()
  if (secret === '') return undefined
  const kind = headerValue(input.headers, APPROVAL_ACTOR_HEADERS.kind)
  const id = headerValue(input.headers, APPROVAL_ACTOR_HEADERS.id)
  const grantId = headerValue(input.headers, APPROVAL_ACTOR_HEADERS.grantId)
  const rawTimestamp = headerValue(input.headers, APPROVAL_ACTOR_HEADERS.timestamp)
  const signature = headerValue(input.headers, APPROVAL_ACTOR_HEADERS.signature)
  if (kind === undefined || id === undefined || rawTimestamp === undefined || signature === undefined) return undefined
  if (kind !== 'user' && kind !== 'leader') return undefined
  if (kind === 'leader' && grantId === undefined) return undefined
  if (kind === 'user' && grantId !== undefined) return undefined

  const timestamp = Number(rawTimestamp)
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return undefined
  const now = input.now ?? Date.now()
  const maxSkewMs = input.maxSkewMs ?? 5 * 60_000
  if (!Number.isSafeInteger(maxSkewMs) || maxSkewMs < 0 || Math.abs(now - timestamp) > maxSkewMs) return undefined

  const expected = createHmac('sha256', secret)
    .update(canonicalActorPayload({
      timestamp: rawTimestamp,
      method: input.method,
      pathname: input.pathname,
      kind,
      id,
      grantId: grantId ?? '',
    }))
    .digest()
  let actual: Buffer
  try {
    actual = Buffer.from(signature, 'base64url')
  } catch {
    return undefined
  }
  if (actual.byteLength !== expected.byteLength || !timingSafeEqual(actual, expected)) return undefined
  if (kind === 'leader') return { kind, id, grantId: grantId ?? '' }
  return { kind, id }
}

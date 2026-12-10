/** Resolve the explicit local or signed connector approval principal; never default to an admin user. */

import {
  hasApprovalActorAssertion,
  resolveApprovalPrincipal as resolveBase,
  verifyApprovalActorAssertion,
  type ApprovalPrincipal,
} from '@she/approval'

export interface ApprovalPrincipalConfig {
  /** Explicit principal id from trusted control-plane configuration. */
  readonly approvalPrincipalId?: string
  /** Shared HMAC secret for trusted connector actor assertions. */
  readonly actorSecret?: string
  /** Maximum accepted clock skew for signed actor assertions. */
  readonly actorMaxSkewMs?: number
  readonly now?: number
}

export interface ApprovalPrincipalRequest {
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>
  readonly method: string
  readonly pathname: string
}

export class ApprovalPrincipalUnavailableError extends Error {
  readonly code = 'forbidden'

  constructor(message = 'approval actions require an explicit authenticated principal') {
    super(message)
    this.name = 'ApprovalPrincipalUnavailableError'
  }
}

export function resolveApprovalPrincipal(config: ApprovalPrincipalConfig): ApprovalPrincipal {
  const id = config.approvalPrincipalId?.trim()
  if (id === undefined || id === '') throw new ApprovalPrincipalUnavailableError()
  return resolveBase({ authenticatedUser: { id } })
}

/**
 * Signed connector assertions take precedence and fail closed when malformed.
 * Only when no actor assertion headers are present does the explicit local
 * principal fallback apply.
 */
export function resolveRequestApprovalPrincipal(
  request: ApprovalPrincipalRequest,
  config: ApprovalPrincipalConfig,
): ApprovalPrincipal {
  if (!hasApprovalActorAssertion(request.headers)) return resolveApprovalPrincipal(config)
  const secret = config.actorSecret?.trim() ?? ''
  if (secret === '') {
    throw new ApprovalPrincipalUnavailableError('signed approval actor support is not configured')
  }
  const actor = verifyApprovalActorAssertion({
    secret,
    headers: request.headers,
    method: request.method,
    pathname: request.pathname,
    now: config.now ?? Date.now(),
    maxSkewMs: config.actorMaxSkewMs ?? 5 * 60_000,
  })
  if (actor === undefined) {
    throw new ApprovalPrincipalUnavailableError('invalid or expired signed approval actor assertion')
  }
  return actor
}

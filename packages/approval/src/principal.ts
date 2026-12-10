/** Fail-closed resolution of an authenticated approval principal. */

import { ApprovalError } from './errors.js'
import type { ApprovalPrincipal } from './types.js'

export interface ApprovalPrincipalResolutionInput {
  /** Principal derived from authenticated user/connector identity. */
  readonly authenticatedUser?: { readonly id: string }
  /** Team actor identity when approval is delegated to a leader/secretary. */
  readonly leader?: { readonly id: string; readonly grantId: string }
  /** Trusted internal actor for cancel/expire operations, not user approval. */
  readonly system?: { readonly id: string }
  /** Explicit local-only mode. Must never be inferred from missing auth. */
  readonly localTrusted?: boolean
  readonly localPrincipalId?: string
}

function requiredId(value: string | undefined, field: string): string {
  const id = value?.trim() ?? ''
  if (id === '') throw new ApprovalError('forbidden', `${field} is required to resolve an approval principal`)
  return id
}

/**
 * Resolves the principal recorded in approval audit. Missing identity fails
 * closed; there is no implicit/default user.
 */
export function resolveApprovalPrincipal(input: ApprovalPrincipalResolutionInput): ApprovalPrincipal {
  if (input.authenticatedUser !== undefined) {
    return { kind: 'user', id: requiredId(input.authenticatedUser.id, 'authenticatedUser.id') }
  }
  if (input.leader !== undefined) {
    return {
      kind: 'leader',
      id: requiredId(input.leader.id, 'leader.id'),
      grantId: requiredId(input.leader.grantId, 'leader.grantId'),
    }
  }
  if (input.system !== undefined) {
    return { kind: 'system', id: requiredId(input.system.id, 'system.id') }
  }
  if (input.localTrusted === true) {
    return { kind: 'user', id: requiredId(input.localPrincipalId ?? 'pwa:local-user', 'localPrincipalId') }
  }
  throw new ApprovalError('forbidden', 'no authenticated approval principal; localTrusted must be explicit')
}

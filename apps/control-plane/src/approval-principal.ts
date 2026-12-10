/** Resolve the explicit local approval principal; never default to an admin user. */

import { resolveApprovalPrincipal as resolveBase, type ApprovalPrincipal } from '@she/approval'

export interface ApprovalPrincipalConfig {
  /** Explicit principal id from trusted control-plane configuration. */
  readonly approvalPrincipalId?: string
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

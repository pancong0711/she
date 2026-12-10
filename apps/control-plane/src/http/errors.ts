/** Shared HTTP error mapping for control-plane route handlers. */

import type { SheError } from '@she/protocol'
import { sheError } from '@she/protocol'

export class ControlPlaneHttpError extends Error {
  readonly status: number
  readonly error: SheError

  constructor(status: number, error: SheError) {
    super(error.message)
    this.name = 'ControlPlaneHttpError'
    this.status = status
    this.error = error
  }
}

export function asSheError(error: unknown): SheError {
  if (error instanceof ControlPlaneHttpError) return error.error
  return sheError('internal', error instanceof Error ? error.message : String(error), { retryable: false })
}

/** Map domain service errors with a `code` property to HTTP status + gateway error. */
export function domainErrorToHttp(error: unknown): { status: number; error: SheError } {
  const code = (error as { readonly code?: unknown } | null)?.code
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'invalid_request') return { status: 400, error: sheError('invalid_request', message) }
  if (code === 'not_found') return { status: 404, error: sheError('not_found', message) }
  if (code === 'conflict') return { status: 409, error: sheError('conflict', message) }
  if (code === 'forbidden') return { status: 403, error: sheError('forbidden', message) }
  if (code === 'invalid_transition') return { status: 409, error: sheError('conflict', message) }
  return { status: 500, error: asSheError(error) }
}

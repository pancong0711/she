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

function domainErrorCode(error: unknown): string | undefined {
  return typeof (error as { readonly code?: unknown } | null)?.code === 'string'
    ? (error as { readonly code: string }).code
    : undefined
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorDetails(error: unknown): Readonly<Record<string, unknown>> | undefined {
  const details = (error as { readonly details?: unknown } | null | undefined)?.details
  return typeof details === 'object' && details !== null && !Array.isArray(details)
    ? details as Readonly<Record<string, unknown>>
    : undefined
}

const CODE_STATUS: Readonly<Record<string, { readonly status: number; readonly sheCode: SheError['code']; readonly retryable?: boolean }>> = {
  invalid_request: { status: 400, sheCode: 'invalid_request' },
  not_found: { status: 404, sheCode: 'not_found' },
  conflict: { status: 409, sheCode: 'conflict' },
  forbidden: { status: 403, sheCode: 'forbidden' },
  unauthorized: { status: 401, sheCode: 'unauthorized' },
  invalid_transition: { status: 409, sheCode: 'conflict' },
  expired: { status: 409, sheCode: 'conflict' },
  invalid_decision: { status: 400, sheCode: 'invalid_request' },
  policy_unenforceable: { status: 409, sheCode: 'conflict' },
  lease_expired: { status: 409, sheCode: 'conflict' },
  materialization_failed: { status: 409, sheCode: 'conflict' },
  unavailable: { status: 503, sheCode: 'unavailable', retryable: true },
  timeout: { status: 504, sheCode: 'timeout', retryable: true },
  cancelled: { status: 409, sheCode: 'cancelled' },
  cursor_expired: { status: 409, sheCode: 'cursor_expired' },
  runtime_restarted: { status: 409, sheCode: 'runtime_restarted', retryable: true },
}

export function asSheError(error: unknown): SheError {
  if (error instanceof ControlPlaneHttpError) return error.error
  const mapped = domainErrorCode(error) === undefined ? undefined : CODE_STATUS[domainErrorCode(error)!]
  const details = errorDetails(error)
  if (mapped !== undefined) {
    return sheError(mapped.sheCode, errorMessage(error), {
      retryable: mapped.retryable ?? false,
      ...(details === undefined ? {} : { details }),
    })
  }
  return sheError('internal', errorMessage(error), {
    retryable: false,
    ...(details === undefined ? {} : { details }),
  })
}

/** Map domain service errors with a `code` property to HTTP status + gateway error. */
export function domainErrorToHttp(error: unknown): { status: number; error: SheError } {
  if (error instanceof ControlPlaneHttpError) {
    return { status: error.status, error: error.error }
  }
  const code = domainErrorCode(error)
  const mapped = code === undefined ? undefined : CODE_STATUS[code]
  if (mapped !== undefined) {
    const details = errorDetails(error)
    return {
      status: mapped.status,
      error: sheError(mapped.sheCode, errorMessage(error), {
        retryable: mapped.retryable ?? false,
        ...(details === undefined && (code === undefined || code === mapped.sheCode)
          ? {}
          : {
              details: {
                ...(code === undefined || code === mapped.sheCode ? {} : { domainCode: code }),
                ...(details ?? {}),
              },
            }),
      }),
    }
  }
  return { status: 500, error: asSheError(error) }
}

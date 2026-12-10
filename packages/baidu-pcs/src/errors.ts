/** Structured errors for Baidu PCS and OAuth operations. */

export interface BaiduPcsErrorOptions {
  readonly code: string
  readonly errno?: number
  readonly requestId?: string
  readonly httpStatus?: number
  readonly retryable?: boolean
  readonly cause?: unknown
}

export class BaiduPcsError extends Error {
  readonly code: string
  readonly errno: number | undefined
  readonly requestId: string | undefined
  readonly httpStatus: number | undefined
  readonly retryable: boolean
  override readonly cause: unknown

  constructor(message: string, options: BaiduPcsErrorOptions) {
    super(message)
    this.name = 'BaiduPcsError'
    this.code = options.code
    this.errno = options.errno
    this.requestId = options.requestId
    this.httpStatus = options.httpStatus
    this.retryable = options.retryable ?? false
    this.cause = options.cause
  }
}

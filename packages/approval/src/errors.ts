export type ApprovalErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'conflict'
  | 'expired'
  | 'invalid_decision'
  | 'policy_unenforceable'
  | 'forbidden'

export class ApprovalError extends Error {
  readonly code: ApprovalErrorCode

  constructor(code: ApprovalErrorCode, message: string) {
    super(message)
    this.name = 'ApprovalError'
    this.code = code
  }
}

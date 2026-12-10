/** Qwen Code 0 HTTP transport for replying to permission requests. */

import { ApprovalError } from './errors.js'
import type { PermissionApprovalRuntime } from './coordinator.js'

export interface QwenPermissionRuntimeOptions {
  /** Qwen daemon base URL, e.g. http://127.0.0.1:4170. */
  readonly baseUrl: string
  /** External Qwen daemon session id (not the SHE agent-session id). */
  readonly sessionId: string
  readonly bearerToken?: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export class QwenPermissionRuntime implements PermissionApprovalRuntime {
  private readonly baseUrl: string
  private readonly sessionId: string
  private readonly bearerToken: string | undefined
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(options: QwenPermissionRuntimeOptions) {
    const baseUrl = options.baseUrl.trim().replace(/\/+$/, '')
    if (baseUrl === '') throw new ApprovalError('invalid_request', 'Qwen baseUrl must not be empty')
    if (options.sessionId.trim() === '') throw new ApprovalError('invalid_request', 'Qwen sessionId must not be empty')
    this.baseUrl = baseUrl
    this.sessionId = options.sessionId
    this.bearerToken = options.bearerToken
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? 10_000
  }

  async replyPermission(input: {
    readonly approvalId: string
    readonly permissionId: string
    readonly optionId: string
  }): Promise<void> {
    if (input.permissionId.trim() === '') throw new ApprovalError('invalid_request', 'permissionId must not be empty')
    if (input.optionId.trim() === '') throw new ApprovalError('invalid_request', 'optionId must not be empty')
    const url = `${this.baseUrl}/session/${encodeURIComponent(this.sessionId)}/permission/${encodeURIComponent(input.permissionId)}`
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          ...(this.bearerToken === undefined || this.bearerToken === ''
            ? {}
            : { authorization: `Bearer ${this.bearerToken}` }),
        },
        body: JSON.stringify({ outcome: { outcome: 'selected', optionId: input.optionId } }),
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      throw new ApprovalError('conflict', `Qwen permission reply transport failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (!response.ok) {
      throw new ApprovalError('conflict', `Qwen permission reply failed: HTTP ${String(response.status)}`)
    }
  }
}

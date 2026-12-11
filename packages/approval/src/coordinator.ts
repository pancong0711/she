/** Permission approval coordinator: policy -> kernel -> runtime reply. */

import { ApprovalError } from './errors.js'
import type { ApprovalKernel } from './kernel.js'
import { PermissionPolicy } from './policy.js'
import {
  normalizeQwenPermissionRequest,
  type PermissionApprovalPayload,
  type QwenPermissionNormalization,
  type QwenPermissionNormalizeOptions,
  type QwenPermissionRequestInput,
} from './qwen.js'
import type { ApprovalDecision, ApprovalPrincipal, ApprovalRecord } from './types.js'
import { assertApprovalRequestWireCompatible } from './wire.js'

export interface PermissionApprovalRuntime {
  /** Send the selected upstream option back to the agent runtime. */
  replyPermission(input: {
    readonly approvalId: string
    readonly permissionId: string
    readonly optionId: string
  }): Promise<void>
}

export interface PermissionApprovalCoordinatorOptions {
  readonly kernel: ApprovalKernel
  readonly runtime: PermissionApprovalRuntime
  readonly policy?: PermissionPolicy
  readonly now?: () => number
  readonly defaultExpiresInMs?: number
  readonly approvalIdPrefix?: string
}

export type PermissionApprovalOutcome =
  | 'auto_approved'
  | 'auto_denied'
  | 'pending'
  | 'policy_unenforceable'
  | 'reply_failed'

export type PermissionApprovalRecord = ApprovalRecord<'permission', PermissionApprovalPayload>

function asPermissionRecord(record: ApprovalRecord): PermissionApprovalRecord {
  return record as PermissionApprovalRecord
}

export interface HandledPermissionApproval {
  readonly normalization: QwenPermissionNormalization
  readonly record: PermissionApprovalRecord
  readonly outcome: PermissionApprovalOutcome
}

export interface ResolvePendingPermissionInput {
  readonly approvalId: string
  readonly decision: ApprovalDecision
  readonly resolvedBy: ApprovalPrincipal
  readonly optionId?: string
  readonly reason?: string
}

export class PermissionApprovalCoordinator {
  private readonly kernel: ApprovalKernel
  private readonly runtime: PermissionApprovalRuntime
  private readonly policy: PermissionPolicy
  private readonly now: () => number
  private readonly defaultExpiresInMs: number | undefined
  private readonly approvalIdPrefix: string

  constructor(options: PermissionApprovalCoordinatorOptions) {
    this.kernel = options.kernel
    this.runtime = options.runtime
    this.policy = options.policy ?? new PermissionPolicy()
    this.now = options.now ?? Date.now
    this.defaultExpiresInMs = options.defaultExpiresInMs
    this.approvalIdPrefix = options.approvalIdPrefix ?? 'qwen'
  }

  private requestOptions(normalizeOptions: QwenPermissionNormalizeOptions, expiresAt: number | undefined): QwenPermissionNormalizeOptions {
    return {
      ...normalizeOptions,
      policy: this.policy,
      now: normalizeOptions.now ?? this.now(),
      ...(normalizeOptions.expiresAt === undefined && expiresAt !== undefined ? { expiresAt } : {}),
    }
  }

  private async reply(record: PermissionApprovalRecord): Promise<void> {
    const resolution = record.resolution
    if (resolution === undefined) throw new ApprovalError('conflict', `approval has no resolution: ${record.request.approvalId}`)
    try {
      await this.runtime.replyPermission({
        approvalId: record.request.approvalId,
        permissionId: record.request.payload.permissionId,
        optionId: resolution.optionId,
      })
    } catch (error) {
      await this.kernel.markReplyFailed(record.request.approvalId, {
        detail: error instanceof Error ? error.message : String(error),
      })
      throw error
    }
  }

  async handleQwenPermission(
    input: QwenPermissionRequestInput,
    options: QwenPermissionNormalizeOptions,
  ): Promise<HandledPermissionApproval> {
    const now = options.now ?? this.now()
    const expiresAt = options.expiresAt
      ?? (this.defaultExpiresInMs === undefined ? undefined : now + this.defaultExpiresInMs)
    const normalization = normalizeQwenPermissionRequest(input, this.requestOptions({
      ...options,
      ...(expiresAt === undefined ? {} : { expiresAt }),
    }, expiresAt))
    const request = normalization.request
    assertApprovalRequestWireCompatible(request)

    if (!normalization.enforceable && request.options.length === 0) {
      throw new ApprovalError('policy_unenforceable', `permission request has no reply options: ${request.approvalId}`)
    }

    let record = asPermissionRecord(await this.kernel.create(request))
    if (!normalization.enforceable) {
      record = asPermissionRecord(await this.kernel.cancel(request.approvalId, {
        by: { kind: 'policy', id: 'permission-policy', ruleId: normalization.evaluation.ruleId },
        reason: 'Policy decision cannot be mapped to an upstream option.',
      }))
      return { normalization, record, outcome: 'policy_unenforceable' }
    }

    if (normalization.evaluation.decision === 'ask') {
      return { normalization, record, outcome: 'pending' }
    }

    const selectedOptionId = normalization.selectedOptionId
    if (selectedOptionId === undefined) {
      throw new ApprovalError('policy_unenforceable', `permission policy has no selected option: ${request.approvalId}`)
    }
    const decision: ApprovalDecision = normalization.evaluation.decision === 'allow' ? 'approve' : 'reject'
    record = asPermissionRecord(await this.kernel.resolve(request.approvalId, {
      decision,
      optionId: selectedOptionId,
      resolvedBy: {
        kind: 'policy',
        id: 'permission-policy',
        ruleId: normalization.evaluation.ruleId,
      },
      reason: normalization.evaluation.reason,
    }))
    try {
      await this.reply(record)
    } catch {
      const failed = await this.kernel.get(request.approvalId)
      if (failed === undefined) throw new ApprovalError('not_found', `approval not found after reply failure: ${request.approvalId}`)
      return {
        normalization,
        record: asPermissionRecord(failed),
        outcome: 'reply_failed',
      }
    }
    return {
      normalization,
      record,
      outcome: decision === 'approve' ? 'auto_approved' : 'auto_denied',
    }
  }

  async resolvePending(input: ResolvePendingPermissionInput): Promise<PermissionApprovalRecord> {
    const record = asPermissionRecord(await this.kernel.resolve(input.approvalId, {
      decision: input.decision,
      resolvedBy: input.resolvedBy,
      ...(input.optionId === undefined ? {} : { optionId: input.optionId }),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    }))
    await this.reply(record)
    const resolved = await this.kernel.get(input.approvalId)
    if (resolved === undefined) throw new ApprovalError('not_found', `approval not found after reply: ${input.approvalId}`)
    return asPermissionRecord(resolved)
  }
}

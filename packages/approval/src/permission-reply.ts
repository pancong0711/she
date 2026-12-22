/** Extract the runtime-reply target from a resolved or expired permission approval. */

import type { PermissionApprovalPayload } from './qwen.js'
import type { ApprovalRecord } from './types.js'

export interface PermissionReplyTarget {
  readonly approvalId: string
  /** SHE agent-session id; control-plane maps this to the runtime external session id. */
  readonly agentSessionId: string
  readonly agentId: string
  readonly runtimeId: string
  /** Upstream permission request id expected by the runtime reply endpoint. */
  readonly permissionId: string
  readonly optionId: string
  readonly decision: 'approve' | 'reject'
}

interface PermissionReplyBase {
  readonly approvalId: string
  readonly agentSessionId: string
  readonly agentId: string
  readonly runtimeId: string
  readonly permissionId: string
}

function replyBase(record: ApprovalRecord): PermissionReplyBase | undefined {
  if (record.request.kind !== 'permission') return undefined
  const payload = record.request.payload as Partial<PermissionApprovalPayload>
  if (typeof payload.agentSessionId !== 'string' || payload.agentSessionId.trim() === '') return undefined
  if (typeof payload.agentId !== 'string' || payload.agentId.trim() === '') return undefined
  if (typeof payload.runtimeId !== 'string' || payload.runtimeId.trim() === '') return undefined
  if (typeof payload.permissionId !== 'string' || payload.permissionId.trim() === '') return undefined
  return {
    approvalId: record.request.approvalId,
    agentSessionId: payload.agentSessionId,
    agentId: payload.agentId,
    runtimeId: payload.runtimeId,
    permissionId: payload.permissionId,
  }
}

/**
 * Returns a reply target only for a resolved permission approval. Task
 * execution approvals deliberately return undefined because they do not have a
 * runtime permission reply.
 */
export function permissionReplyTarget(record: ApprovalRecord): PermissionReplyTarget | undefined {
  if (record.resolution === undefined) return undefined
  if (record.status !== 'approved' && record.status !== 'denied' && record.status !== 'reply_failed') return undefined
  const base = replyBase(record)
  if (base === undefined) return undefined
  return {
    ...base,
    optionId: record.resolution.optionId,
    decision: record.resolution.decision,
  }
}

/**
 * Returns a reject/cancel reply target for an expired or cancelled permission
 * approval. Expiry must still release the runtime's active prompt; otherwise a
 * worker can remain blocked until the runtime prompt timeout.
 */
export function permissionCancellationReplyTarget(record: ApprovalRecord): PermissionReplyTarget | undefined {
  if (record.request.kind !== 'permission') return undefined
  const base = replyBase(record)
  if (base === undefined) return undefined
  const option = record.request.options.find(item => item.effect === 'reject')
    ?? record.request.options.find(item => item.effect === 'cancel')
    ?? record.request.options.at(-1)
  if (option === undefined) return undefined
  return {
    ...base,
    optionId: option.optionId,
    decision: 'reject',
  }
}

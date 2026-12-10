/** Extract the runtime-reply target from a resolved permission approval. */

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

/**
 * Returns a reply target only for a resolved permission approval. Task
 * execution approvals deliberately return undefined because they do not have a
 * runtime permission reply.
 */
export function permissionReplyTarget(record: ApprovalRecord): PermissionReplyTarget | undefined {
  if (record.request.kind !== 'permission') return undefined
  if (record.resolution === undefined) return undefined
  if (record.status !== 'approved' && record.status !== 'denied' && record.status !== 'reply_failed') return undefined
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
    optionId: record.resolution.optionId,
    decision: record.resolution.decision,
  }
}

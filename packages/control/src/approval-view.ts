/** Project Approval Kernel records into the task-line wire views. */

import { assertApprovalRecordWireCompatible, type ApprovalRecord } from '@she/approval'
import type {
  AnyApprovalView,
  ApprovalRequestView,
  TaskExecutionApprovalPayloadView,
  PermissionApprovalPayloadView,
} from '@she/protocol'

function requestView(record: ApprovalRecord): ApprovalRequestView {
  const request = record.request
  return {
    approvalId: request.approvalId,
    kind: request.kind,
    subject: {
      kind: request.subject.kind,
      id: request.subject.id,
      version: request.subject.version,
      ...(request.subject.digest === undefined ? {} : { digest: request.subject.digest }),
    },
    ...(request.context === undefined ? {} : { context: request.context }),
    summary: request.summary,
    risk: request.risk,
    requestedBy: request.requestedBy,
    requestedAt: request.requestedAt,
    ...(request.expiresAt === undefined ? {} : { expiresAt: request.expiresAt }),
    options: request.options.map(option => ({
      optionId: option.optionId,
      effect: option.effect,
      scope: option.scope,
      label: option.label,
    })),
    payload: request.payload as TaskExecutionApprovalPayloadView | PermissionApprovalPayloadView,
    ...(request.policy === undefined ? {} : { policy: request.policy }),
    ...(request.routing === undefined ? {} : {
      routing: {
        target: request.routing.target,
        reason: request.routing.reason,
        ...(request.routing.coordinatorAgentId === undefined ? {} : { coordinatorAgentId: request.routing.coordinatorAgentId }),
        ...(request.routing.grantId === undefined ? {} : { grantId: request.routing.grantId }),
        ...(request.routing.detail === undefined ? {} : { detail: request.routing.detail }),
      },
    }),
  }
}

/**
 * Validates the lifecycle before projection. Invalid records are rejected
 * rather than leaking an inconsistent approval card to gateway/PWA clients.
 */
export function approvalRecordToView(record: ApprovalRecord): AnyApprovalView {
  assertApprovalRecordWireCompatible(record)
  return {
    request: requestView(record),
    status: record.status,
    updatedAt: record.updatedAt,
    ...(record.resolution === undefined ? {} : {
      resolution: {
        approvalId: record.resolution.approvalId,
        decision: record.resolution.decision,
        optionId: record.resolution.optionId,
        resolvedBy: record.resolution.resolvedBy,
        resolvedAt: record.resolution.resolvedAt,
        ...(record.resolution.reason === undefined ? {} : { reason: record.resolution.reason }),
      },
    }),
  } as AnyApprovalView
}

/** Framework-neutral approval-card view models for PWA/connector adapters. */

import type { PermissionApprovalPayload } from './qwen.js'
import type { ApprovalRecord, ApprovalRisk, ApprovalRouting, ApprovalStatus } from './types.js'
import { assertApprovalRecordWireCompatible } from './wire.js'

export interface ApprovalCardFrameView {
  readonly approvalId: string
  readonly kind: 'permission'
  readonly status: ApprovalStatus
  readonly risk: ApprovalRisk
  readonly summary: string
  readonly requestedBy: string
  readonly requestedAt: number
  readonly expiresAt?: number
  readonly resolvedBy?: string
  readonly resolvedAt?: number
  readonly reason?: string
  readonly taskId?: string
  readonly topicId?: string
  readonly teamGroupId?: string
  readonly routing?: ApprovalRouting
}

export interface PermissionApprovalBodyView {
  readonly toolName: string
  readonly actionKind: string
  readonly actionPreview: string
  readonly commandPreview?: string
  readonly pathPreview?: string
  readonly hosts?: readonly string[]
  readonly policy?: {
    readonly decision: 'allow' | 'deny' | 'ask'
    readonly ruleId: string
    readonly reason: string
  }
  readonly options: readonly {
    readonly optionId: string
    readonly effect: 'approve' | 'reject' | 'cancel' | 'unknown'
    readonly scope: 'once' | 'session'
    readonly label: string
  }[]
}

export interface PermissionApprovalCardView {
  readonly frame: ApprovalCardFrameView
  readonly body: PermissionApprovalBodyView
}

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/(authorization\s*:\s*bearer\s+)[^\s"]+/gi, '$1[REDACTED]'],
  [/((?:api[_-]?key|token|password|secret)\s*[=:]\s*)[^\s]+/gi, '$1[REDACTED]'],
  [/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[REDACTED]@'],
]

/** Best-effort display redaction. It is not a substitute for secret scanning. */
export function redactSensitiveText(value: string): string {
  let result = value
  for (const [pattern, replacement] of SECRET_PATTERNS) result = result.replace(pattern, replacement)
  return result
}

function principalLabel(principal: ApprovalRecord['request']['requestedBy']): string {
  return `${principal.kind}:${principal.id}`
}

/**
 * Returns a permission card only for permission approvals. Task-execution
 * approvals are projected by the task line and deliberately return undefined.
 */
export function permissionApprovalCardView(record: ApprovalRecord): PermissionApprovalCardView | undefined {
  if (record.request.kind !== 'permission') return undefined
  assertApprovalRecordWireCompatible(record)
  const payload = record.request.payload as Partial<PermissionApprovalPayload>
  if (typeof payload.toolName !== 'string' || typeof payload.actionPreview !== 'string' || payload.action === undefined) {
    return undefined
  }
  const context = record.request.context
  const resolution = record.resolution
  return {
    frame: {
      approvalId: record.request.approvalId,
      kind: 'permission',
      status: record.status,
      risk: record.request.risk,
      summary: record.request.summary,
      requestedBy: principalLabel(record.request.requestedBy),
      requestedAt: record.request.requestedAt,
      ...(record.request.expiresAt === undefined ? {} : { expiresAt: record.request.expiresAt }),
      ...(resolution === undefined ? {} : { resolvedBy: principalLabel(resolution.resolvedBy), resolvedAt: resolution.resolvedAt }),
      ...(resolution?.reason === undefined ? {} : { reason: resolution.reason }),
      ...(context?.taskId === undefined ? {} : { taskId: context.taskId }),
      ...(context?.topicId === undefined ? {} : { topicId: context.topicId }),
      ...(context?.teamGroupId === undefined ? {} : { teamGroupId: context.teamGroupId }),
      ...(record.request.routing === undefined ? {} : { routing: record.request.routing }),
    },
    body: {
      toolName: payload.toolName,
      actionKind: payload.action.kind,
      actionPreview: redactSensitiveText(payload.actionPreview),
      ...(payload.action.command === undefined ? {} : { commandPreview: redactSensitiveText(payload.action.command) }),
      ...(payload.action.path === undefined ? {} : { pathPreview: redactSensitiveText(payload.action.path) }),
      ...(payload.action.hosts === undefined ? {} : { hosts: payload.action.hosts }),
      ...(record.request.policy === undefined ? {} : {
        policy: {
          decision: record.request.policy.decision,
          ruleId: record.request.policy.ruleId,
          reason: record.request.policy.reason,
        },
      }),
      options: record.request.options.map(option => ({
        optionId: option.optionId,
        effect: option.effect,
        scope: option.scope,
        label: option.label,
      })),
    },
  }
}

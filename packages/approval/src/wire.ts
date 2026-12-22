/** Validation for the shared approval wire contract before it crosses a domain boundary. */

import { ApprovalError } from './errors.js'
import type { ApprovalOptionEffect, ApprovalRecord, ApprovalRequest } from './types.js'

export type ApprovalWireIssueCode =
  | 'empty_field'
  | 'invalid_options'
  | 'missing_option'
  | 'duplicate_option'
  | 'subject_mismatch'
  | 'payload_mismatch'
  | 'invalid_time'
  | 'policy_mismatch'
  | 'routing_mismatch'
  | 'invalid_task_execution_payload'
  | 'resolution_mismatch'
  | 'invalid_status'

export interface ApprovalWireIssue {
  readonly code: ApprovalWireIssueCode
  readonly message: string
}

interface TaskExecutionPayloadLike {
  readonly proposalId?: unknown
  readonly planVersion?: unknown
  readonly planDigest?: unknown
}

interface PermissionPayloadLike {
  readonly permissionId?: unknown
  readonly requestHash?: unknown
  readonly toolName?: unknown
  readonly actionPreview?: unknown
  readonly action?: { readonly toolName?: unknown } | undefined
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function optionsHaveEffect(request: ApprovalRequest, effects: readonly ApprovalOptionEffect[]): boolean {
  return request.options.some(option => effects.includes(option.effect))
}

function permissionPayload(request: ApprovalRequest): PermissionPayloadLike {
  return (typeof request.payload === 'object' && request.payload !== null ? request.payload : {}) as PermissionPayloadLike
}

function taskExecutionPayload(request: ApprovalRequest): TaskExecutionPayloadLike {
  return (typeof request.payload === 'object' && request.payload !== null ? request.payload : {}) as TaskExecutionPayloadLike
}

export function validateApprovalRequest(request: ApprovalRequest): readonly ApprovalWireIssue[] {
  const issues: ApprovalWireIssue[] = []
  if (!isNonEmptyString(request.approvalId)) issues.push({ code: 'empty_field', message: 'approvalId must not be empty' })
  if (!isNonEmptyString(request.subject.kind)) issues.push({ code: 'empty_field', message: 'subject.kind must not be empty' })
  if (!isNonEmptyString(request.subject.id)) issues.push({ code: 'empty_field', message: 'subject.id must not be empty' })
  if (!isNonEmptyString(request.subject.version)) issues.push({ code: 'empty_field', message: 'subject.version must not be empty' })
  if (!isNonEmptyString(request.summary)) issues.push({ code: 'empty_field', message: 'summary must not be empty' })
  for (const [key, value] of Object.entries(request.context ?? {})) {
    if (value === undefined) continue
    if (key === 'extensions') {
      const extensions = value as unknown
      if (typeof extensions !== 'object'
        || extensions === null
        || Array.isArray(extensions)
        || !Object.values(extensions).every(isNonEmptyString)) {
        issues.push({ code: 'empty_field', message: 'context.extensions must contain non-empty string values' })
      }
      continue
    }
    if (!isNonEmptyString(value)) issues.push({ code: 'empty_field', message: `context.${key} must not be empty` })
  }
  if (request.options.length === 0) {
    issues.push({ code: 'invalid_options', message: 'at least one approval option is required' })
  }
  const optionIds = new Set<string>()
  for (const option of request.options) {
    if (!isNonEmptyString(option.optionId)) issues.push({ code: 'invalid_options', message: 'optionId must not be empty' })
    if (optionIds.has(option.optionId)) issues.push({ code: 'duplicate_option', message: `duplicate optionId: ${option.optionId}` })
    optionIds.add(option.optionId)
    if (!isNonEmptyString(option.label)) issues.push({ code: 'invalid_options', message: `option label must not be empty: ${option.optionId}` })
  }
  if (!optionsHaveEffect(request, ['approve'])) issues.push({ code: 'missing_option', message: 'an approve option is required' })
  if (!optionsHaveEffect(request, ['reject', 'cancel'])) issues.push({ code: 'missing_option', message: 'a reject or cancel option is required' })
  if (request.expiresAt !== undefined && request.expiresAt < request.requestedAt) {
    issues.push({ code: 'invalid_time', message: 'expiresAt must not be before requestedAt' })
  }
  if (request.policy !== undefined) {
    if (!isNonEmptyString(request.policy.ruleId)) issues.push({ code: 'policy_mismatch', message: 'policy.ruleId must not be empty' })
    if (!isNonEmptyString(request.policy.reason)) issues.push({ code: 'policy_mismatch', message: 'policy.reason must not be empty' })
  }
  if (request.routing !== undefined) {
    if (!['policy', 'coordinator', 'owner'].includes(request.routing.target)) {
      issues.push({ code: 'routing_mismatch', message: 'routing.target must be policy, coordinator or owner' })
    }
    if (!isNonEmptyString(request.routing.reason)) {
      issues.push({ code: 'routing_mismatch', message: 'routing.reason must not be empty' })
    }
    if (request.routing.coordinatorAgentId !== undefined && !isNonEmptyString(request.routing.coordinatorAgentId)) {
      issues.push({ code: 'routing_mismatch', message: 'routing.coordinatorAgentId must not be empty' })
    }
    if (request.routing.grantId !== undefined && !isNonEmptyString(request.routing.grantId)) {
      issues.push({ code: 'routing_mismatch', message: 'routing.grantId must not be empty' })
    }
    if (request.routing.detail !== undefined && !isNonEmptyString(request.routing.detail)) {
      issues.push({ code: 'routing_mismatch', message: 'routing.detail must not be empty' })
    }
  }

  if (request.kind === 'permission') {
    const payload = permissionPayload(request)
    if (!isNonEmptyString(payload.permissionId)) issues.push({ code: 'payload_mismatch', message: 'permissionId must not be empty' })
    if (!isNonEmptyString(payload.requestHash)) issues.push({ code: 'payload_mismatch', message: 'requestHash must not be empty' })
    if (!isNonEmptyString(payload.toolName)) issues.push({ code: 'payload_mismatch', message: 'toolName must not be empty' })
    if (!isNonEmptyString(payload.actionPreview)) issues.push({ code: 'payload_mismatch', message: 'actionPreview must not be empty' })
    if (request.subject.kind !== 'permission') {
      issues.push({ code: 'subject_mismatch', message: 'permission approval subject.kind must be "permission"' })
    }
    if (isNonEmptyString(payload.permissionId) && request.subject.id !== payload.permissionId) {
      issues.push({ code: 'subject_mismatch', message: 'subject.id must equal payload.permissionId' })
    }
    if (isNonEmptyString(payload.requestHash) && request.subject.version !== payload.requestHash) {
      issues.push({ code: 'subject_mismatch', message: 'subject.version must equal payload.requestHash' })
    }
    if (isNonEmptyString(payload.toolName) && payload.action?.toolName !== undefined && payload.action.toolName !== payload.toolName) {
      issues.push({ code: 'payload_mismatch', message: 'payload.toolName must equal payload.action.toolName' })
    }
  }

  if (request.kind === 'task_execution') {
    const payload = taskExecutionPayload(request)
    if (!isNonEmptyString(payload.proposalId)) issues.push({ code: 'invalid_task_execution_payload', message: 'proposalId must not be empty' })
    if (!isNonEmptyString(request.subject.digest)) {
      issues.push({ code: 'invalid_task_execution_payload', message: 'task_execution subject.digest must not be empty' })
    }
    if (request.subject.kind !== 'task_proposal') {
      issues.push({ code: 'subject_mismatch', message: 'task_execution approval subject.kind must be "task_proposal"' })
    }
    if (isNonEmptyString(payload.proposalId) && request.subject.id !== payload.proposalId) {
      issues.push({ code: 'subject_mismatch', message: 'subject.id must equal payload.proposalId' })
    }
    if (!/^plan-v[1-9][0-9]*$/.test(request.subject.version)) {
      issues.push({ code: 'subject_mismatch', message: 'subject.version must use plan-v<N> format' })
    }
    if (payload.planVersion !== undefined) {
      if (typeof payload.planVersion !== 'number' || !Number.isSafeInteger(payload.planVersion) || payload.planVersion < 1) {
        issues.push({ code: 'invalid_task_execution_payload', message: 'payload.planVersion must be a positive safe integer when present' })
      } else if (request.subject.version !== `plan-v${String(payload.planVersion)}`) {
        issues.push({ code: 'subject_mismatch', message: 'subject.version must match payload.planVersion when present' })
      }
    }
    if (payload.planDigest !== undefined) {
      if (!isNonEmptyString(payload.planDigest)) {
        issues.push({ code: 'invalid_task_execution_payload', message: 'payload.planDigest must not be empty when present' })
      } else if (request.subject.digest !== payload.planDigest) {
        issues.push({ code: 'subject_mismatch', message: 'subject.digest must equal payload.planDigest when present' })
      }
    }
  }

  return issues
}

export function assertApprovalRequestWireCompatible(request: ApprovalRequest): void {
  const issues = validateApprovalRequest(request)
  if (issues.length === 0) return
  throw new ApprovalError('invalid_request', issues.map(issue => `${issue.code}: ${issue.message}`).join('; '))
}

/**
 * Validates the lifecycle part of an approval record before it is projected
 * into transcript/gateway cards.
 */
export function validateApprovalRecordForWire(record: ApprovalRecord): readonly ApprovalWireIssue[] {
  const issues = [...validateApprovalRequest(record.request)]
  if (record.status === 'pending') {
    if (record.resolution !== undefined) {
      issues.push({ code: 'invalid_status', message: 'pending approval must not have a resolution' })
    }
    return issues
  }
  if (record.status === 'expired' || record.status === 'cancelled') {
    return issues
  }
  if (record.resolution === undefined) {
    issues.push({ code: 'resolution_mismatch', message: `${record.status} approval requires a resolution` })
    return issues
  }
  const option = record.request.options.find(item => item.optionId === record.resolution?.optionId)
  if (option === undefined) {
    issues.push({ code: 'resolution_mismatch', message: 'resolution.optionId does not exist in request.options' })
  } else if (record.resolution.decision === 'approve' && option.effect !== 'approve') {
    issues.push({ code: 'resolution_mismatch', message: 'approve resolution must select an approve option' })
  } else if (record.resolution.decision === 'reject' && option.effect !== 'reject' && option.effect !== 'cancel') {
    issues.push({ code: 'resolution_mismatch', message: 'reject resolution must select a reject or cancel option' })
  }
  if (record.status === 'approved' && record.resolution.decision !== 'approve') {
    issues.push({ code: 'invalid_status', message: 'approved status requires approve resolution' })
  }
  if (record.status === 'denied' && record.resolution.decision !== 'reject') {
    issues.push({ code: 'invalid_status', message: 'denied status requires reject resolution' })
  }
  return issues
}

export function assertApprovalRecordWireCompatible(record: ApprovalRecord): void {
  const issues = validateApprovalRecordForWire(record)
  if (issues.length === 0) return
  throw new ApprovalError('invalid_request', issues.map(issue => `${issue.code}: ${issue.message}`).join('; '))
}

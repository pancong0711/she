/** Apply policy and create/resolve permission approvals from agent events. */

import {
  ApprovalError,
  PermissionPolicy,
  permissionReplyTarget,
  type ApprovalRecord,
  type ApprovalRequest,
  type ApprovalRouting,
  type PermissionApprovalRuntime,
  type PermissionApprovalPayload,
} from '@she/approval'
import type { AgentPermissionRequestEvent } from '@she/protocol'
import type { Clock, IdGenerator } from '@she/core'
import {
  buildPermissionApprovalRequest,
  type PermissionApprovalContext,
} from './permission-approval-request.js'

export interface PermissionApprovalServiceOptions {
  readonly approvals: import('@she/approval').ApprovalService
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly policy?: PermissionPolicy
  /** Optional host routing policy (Coordinator vs Owner) for pending requests. */
  readonly resolveRouting?: (input: {
    readonly request: ApprovalRequest<'permission', PermissionApprovalPayload>
    readonly context: PermissionApprovalContext
  }) => Promise<ApprovalRouting> | ApprovalRouting
}

export interface HandlePermissionApprovalInput {
  readonly event: AgentPermissionRequestEvent
  readonly context: PermissionApprovalContext
  readonly reply: PermissionApprovalRuntime
  readonly expiresAt?: number
  readonly workspaceRoots?: readonly string[]
}

export interface HandlePermissionApprovalResult {
  readonly request: ApprovalRequest<'permission', PermissionApprovalPayload>
  readonly approval: ApprovalRecord
  readonly autoResolved: boolean
  readonly replied?: boolean
}

export class PermissionApprovalService {
  constructor(private readonly options: PermissionApprovalServiceOptions) {}

  private async replyHandler(
    reply: PermissionApprovalRuntime,
  ): Promise<(record: ApprovalRecord) => Promise<void>> {
    return async record => {
      const target = permissionReplyTarget(record)
      if (target === undefined) throw new ApprovalError('invalid_request', `approval ${record.request.approvalId} has no permission reply target`)
      await reply.replyPermission({
        approvalId: target.approvalId,
        permissionId: target.permissionId,
        optionId: target.optionId,
      })
    }
  }

  async handlePermissionRequest(input: HandlePermissionApprovalInput): Promise<HandlePermissionApprovalResult> {
    const now = this.options.clock.now()
    const built = buildPermissionApprovalRequest({
      event: input.event,
      context: input.context,
      approvalId: this.options.ids.next('approval'),
      requestedAt: now,
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
      ...(this.options.policy === undefined ? {} : { policy: this.options.policy }),
      ...(input.workspaceRoots === undefined ? {} : { workspaceRoots: input.workspaceRoots }),
    })
    const routing = built.policy?.decision === 'allow' || built.policy?.decision === 'deny'
      ? {
          target: 'policy' as const,
          reason: built.policy.ruleId,
          ...(built.policy.reason === undefined ? {} : { detail: built.policy.reason }),
        }
      : this.options.resolveRouting === undefined
        ? {
            target: 'owner' as const,
            reason: 'owner_required',
            detail: 'No coordinator approval routing is configured; Owner approval is required.',
          }
        : await this.options.resolveRouting({ request: built, context: input.context })
    const request: ApprovalRequest<'permission', PermissionApprovalPayload> = { ...built, routing }
    const created = await this.options.approvals.create(request)
    const decision = request.policy?.decision
    if (decision !== 'allow' && decision !== 'deny') {
      return { request, approval: created, autoResolved: false }
    }
    const effect = decision === 'allow' ? 'approve' as const : 'reject' as const
    const option = request.options.find(item => item.effect === effect)
      ?? (decision === 'deny' ? request.options.find(item => item.effect === 'cancel') : undefined)
    if (option === undefined) {
      return { request, approval: created, autoResolved: false }
    }
    const reply = await this.replyHandler(input.reply)
    const resolvedBy = {
      kind: 'policy' as const,
      id: 'permission-policy',
      ruleId: request.policy?.ruleId ?? 'unknown',
    }
    const result = await this.options.approvals.resolveWithReply(created.request.approvalId, {
      decision: effect === 'approve' ? 'approve' : 'reject',
      optionId: option.optionId,
      resolvedBy,
      ...(request.policy?.reason === undefined ? {} : { reason: request.policy.reason }),
    }, reply)
    return {
      request,
      approval: result.record,
      autoResolved: true,
      replied: result.replied,
    }
  }
}

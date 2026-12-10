/** Session-aware bridge between Qwen permission requests and the approval coordinator. */

import { PermissionApprovalCoordinator, type HandledPermissionApproval, type PermissionApprovalRecord, type ResolvePendingPermissionInput } from './coordinator.js'
import type { ApprovalKernel } from './kernel.js'
import type { PermissionPolicy } from './policy.js'
import type { QwenPermissionRequestInput } from './qwen.js'
import { QwenPermissionRuntime } from './qwen-runtime.js'
import type { ApprovalPrincipal } from './types.js'

export interface QwenPermissionApprovalBridgeOptions {
  readonly kernel: ApprovalKernel
  readonly baseUrl: string
  readonly bearerToken?: string
  readonly fetchImpl?: typeof fetch
  readonly now?: () => number
  readonly defaultExpiresInMs?: number
  readonly approvalIdPrefix?: string
  readonly policy?: PermissionPolicy
  readonly timeoutMs?: number
}

export interface QwenPermissionHandleContext {
  /** External Qwen daemon session id. */
  readonly runtimeSessionId: string
  readonly agentId: string
  readonly agentSessionId: string
  readonly workspaceRoots?: readonly string[]
  readonly taskId?: string
  readonly topicId?: string
  readonly teamGroupId?: string
  readonly now?: number
  readonly expiresAt?: number
}

export interface QwenPendingResolutionContext extends ResolvePendingPermissionInput {
  /** External Qwen daemon session id. */
  readonly runtimeSessionId: string
}

export class QwenPermissionApprovalBridge {
  private readonly options: QwenPermissionApprovalBridgeOptions
  private readonly coordinators = new Map<string, PermissionApprovalCoordinator>()

  constructor(options: QwenPermissionApprovalBridgeOptions) {
    this.options = options
  }

  private coordinatorFor(runtimeSessionId: string): PermissionApprovalCoordinator {
    const existing = this.coordinators.get(runtimeSessionId)
    if (existing !== undefined) return existing
    const coordinator = new PermissionApprovalCoordinator({
      kernel: this.options.kernel,
      runtime: new QwenPermissionRuntime({
        baseUrl: this.options.baseUrl,
        sessionId: runtimeSessionId,
        ...(this.options.bearerToken === undefined ? {} : { bearerToken: this.options.bearerToken }),
        ...(this.options.fetchImpl === undefined ? {} : { fetchImpl: this.options.fetchImpl }),
        ...(this.options.timeoutMs === undefined ? {} : { timeoutMs: this.options.timeoutMs }),
      }),
      ...(this.options.policy === undefined ? {} : { policy: this.options.policy }),
      ...(this.options.now === undefined ? {} : { now: this.options.now }),
      ...(this.options.defaultExpiresInMs === undefined ? {} : { defaultExpiresInMs: this.options.defaultExpiresInMs }),
      ...(this.options.approvalIdPrefix === undefined ? {} : { approvalIdPrefix: this.options.approvalIdPrefix }),
    })
    this.coordinators.set(runtimeSessionId, coordinator)
    return coordinator
  }

  async handlePermission(
    input: QwenPermissionRequestInput,
    context: QwenPermissionHandleContext,
  ): Promise<HandledPermissionApproval> {
    if (context.runtimeSessionId.trim() === '') throw new Error('runtimeSessionId must not be empty')
    return await this.coordinatorFor(context.runtimeSessionId).handleQwenPermission(input, {
      agentId: context.agentId,
      agentSessionId: context.agentSessionId,
      ...(context.workspaceRoots === undefined ? {} : { workspaceRoots: context.workspaceRoots }),
      ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
      ...(context.topicId === undefined ? {} : { topicId: context.topicId }),
      ...(context.teamGroupId === undefined ? {} : { teamGroupId: context.teamGroupId }),
      ...(context.now === undefined ? {} : { now: context.now }),
      ...(context.expiresAt === undefined ? {} : { expiresAt: context.expiresAt }),
    })
  }

  async resolvePending(context: QwenPendingResolutionContext): Promise<PermissionApprovalRecord> {
    if (context.runtimeSessionId.trim() === '') throw new Error('runtimeSessionId must not be empty')
    const resolvedBy: ApprovalPrincipal = context.resolvedBy
    return await this.coordinatorFor(context.runtimeSessionId).resolvePending({
      approvalId: context.approvalId,
      decision: context.decision,
      resolvedBy,
      ...(context.optionId === undefined ? {} : { optionId: context.optionId }),
      ...(context.reason === undefined ? {} : { reason: context.reason }),
    })
  }

  clearSession(runtimeSessionId: string): void {
    this.coordinators.delete(runtimeSessionId)
  }
}

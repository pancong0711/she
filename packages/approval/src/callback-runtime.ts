/** Adapt a host callback to the PermissionApprovalRuntime contract. */

import type { PermissionApprovalRuntime } from './coordinator.js'

export type PermissionReplyCallback = (input: {
  readonly approvalId: string
  readonly permissionId: string
  readonly optionId: string
}) => Promise<void>

/**
 * Lets a host (for example control-plane) own the actual runtime reply path
 * without exposing the Qwen daemon URL to the approval package.
 */
export class CallbackPermissionApprovalRuntime implements PermissionApprovalRuntime {
  constructor(private readonly callback: PermissionReplyCallback) {}

  async replyPermission(input: {
    readonly approvalId: string
    readonly permissionId: string
    readonly optionId: string
  }): Promise<void> {
    await this.callback(input)
  }
}

export function callbackPermissionApprovalRuntime(callback: PermissionReplyCallback): PermissionApprovalRuntime {
  return new CallbackPermissionApprovalRuntime(callback)
}

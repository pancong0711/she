/** Build a canonical permission approval request from an adapter event. */

import { createHash } from 'node:crypto'
import {
  PermissionPolicy,
  type ApprovalOption,
  type ApprovalPrincipal,
  type ApprovalRequest,
  type PermissionAction,
  type PermissionApprovalPayload,
  type PermissionEvaluation,
} from '@she/approval'
import type { AgentPermissionAction, AgentPermissionRequestEvent } from '@she/protocol'

export interface PermissionApprovalContext {
  readonly agentId: string
  readonly agentSessionId: string
  readonly runtimeId?: string
  readonly taskId?: string
  readonly topicId?: string
  readonly teamGroupId?: string
  readonly delegatedByAgentId?: string
  readonly extensions?: Readonly<Record<string, string>>
}

export interface BuildPermissionApprovalInput {
  readonly event: AgentPermissionRequestEvent
  readonly context: PermissionApprovalContext
  readonly approvalId: string
  readonly requestedAt: number
  readonly expiresAt?: number
  readonly requestedBy?: ApprovalPrincipal
  readonly policy?: PermissionPolicy
  readonly workspaceRoots?: readonly string[]
}

export class PermissionApprovalRequestError extends Error {
  readonly code: 'invalid_request'

  constructor(message: string) {
    super(message)
    this.name = 'PermissionApprovalRequestError'
    this.code = 'invalid_request'
  }
}

function requiredText(value: string, field: string): string {
  const text = value.trim()
  if (text === '') throw new PermissionApprovalRequestError(`${field} must not be empty`)
  return text
}

function actionFromEvent(event: AgentPermissionRequestEvent): PermissionAction {
  const action: AgentPermissionAction | undefined = event.action
  if (action !== undefined) {
    return {
      kind: action.kind,
      toolName: action.toolName.trim() === '' ? event.toolName : action.toolName,
      ...(action.command === undefined ? {} : { command: action.command }),
      ...(action.path === undefined ? {} : { path: action.path }),
      ...(action.hosts === undefined ? {} : { hosts: action.hosts }),
      ...(action.detail === undefined ? {} : { detail: action.detail }),
      ...(action.mcpServer === undefined ? {} : { mcpServer: action.mcpServer }),
      ...(action.mcpTool === undefined ? {} : { mcpTool: action.mcpTool }),
    }
  }
  const kind: PermissionAction['kind'] = event.toolKind === undefined ? 'unknown' : ({
    shell: 'shell',
    'file-read': 'file-read',
    'file-write': 'file-write',
    network: 'network',
    'mcp-tool': 'mcp-tool',
  } as const)[event.toolKind] ?? 'unknown'
  return { kind, toolName: event.toolName }
}

function actionPreview(action: PermissionAction): string {
  if (action.command !== undefined) return action.command
  if (action.path !== undefined) return action.path
  if (action.hosts !== undefined && action.hosts.length > 0) return action.hosts.join(', ')
  if (action.mcpServer !== undefined) {
    return action.mcpTool === undefined
      ? `mcp:${action.mcpServer}`
      : `mcp:${action.mcpServer}/${action.mcpTool}`
  }
  return action.detail ?? action.toolName
}

function requestHash(toolName: string, action: PermissionAction): string {
  return createHash('sha256').update(JSON.stringify({ toolName, action }), 'utf8').digest('hex')
}

function canonicalOptions(event: AgentPermissionRequestEvent): readonly ApprovalOption[] {
  if (event.options.length === 0) throw new PermissionApprovalRequestError('permission request options must not be empty')
  const seen = new Set<string>()
  return event.options.map(option => {
    const optionId = requiredText(option.optionId, 'options.optionId')
    if (seen.has(optionId)) throw new PermissionApprovalRequestError(`duplicate permission option: ${optionId}`)
    seen.add(optionId)
    return {
      optionId,
      effect: option.effect,
      scope: option.scope,
      label: requiredText(option.label, 'options.label'),
    }
  })
}

/**
 * Maps an adapter's structured permission event into the Approval Kernel
 * request. Adapter fields are treated as data; control-plane supplies identity,
 * task/topic/team context and policy evaluation.
 */
export function buildPermissionApprovalRequest(
  input: BuildPermissionApprovalInput,
): ApprovalRequest<'permission', PermissionApprovalPayload> {
  const event = input.event
  if (event.kind !== 'permission-request') {
    throw new PermissionApprovalRequestError('expected a permission-request event')
  }
  const approvalId = requiredText(input.approvalId, 'approvalId')
  const agentId = requiredText(input.context.agentId, 'context.agentId')
  const agentSessionId = requiredText(input.context.agentSessionId, 'context.agentSessionId')
  const runtimeId = requiredText(input.context.runtimeId ?? event.runtimeId ?? 'unknown', 'runtimeId')
  const action = actionFromEvent(event)
  const toolName = requiredText(action.toolName, 'toolName')
  const policy = input.policy ?? new PermissionPolicy()
  const evaluation: PermissionEvaluation = policy.evaluate({
    action,
    ...(input.workspaceRoots === undefined ? {} : { workspaceRoots: input.workspaceRoots }),
  })
  const hash = requestHash(toolName, action)
  const options = canonicalOptions(event)
  return {
    approvalId,
    kind: 'permission',
    subject: { kind: 'permission', id: requiredText(event.requestId, 'requestId'), version: hash },
    ...(input.context.taskId === undefined
      && input.context.topicId === undefined
      && input.context.teamGroupId === undefined
      && input.context.delegatedByAgentId === undefined
      && input.context.extensions === undefined
      ? {}
      : {
          context: {
            ...(input.context.taskId === undefined ? {} : { taskId: input.context.taskId }),
            ...(input.context.topicId === undefined ? {} : { topicId: input.context.topicId }),
            ...(input.context.teamGroupId === undefined ? {} : { teamGroupId: input.context.teamGroupId }),
            ...(input.context.delegatedByAgentId === undefined ? {} : { delegatedByAgentId: input.context.delegatedByAgentId }),
            ...(input.context.extensions === undefined ? {} : { extensions: input.context.extensions }),
          },
        }),
    summary: `Permission request: ${toolName}`,
    risk: evaluation.risk,
    requestedBy: input.requestedBy ?? { kind: 'system', id: runtimeId },
    requestedAt: input.requestedAt,
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
    options,
    payload: {
      permissionId: requiredText(event.requestId, 'requestId'),
      requestHash: hash,
      agentId,
      agentSessionId,
      runtimeId,
      toolName,
      action,
      actionPreview: actionPreview(action),
    },
    policy: {
      decision: evaluation.decision,
      ruleId: evaluation.ruleId,
      reason: evaluation.reason,
      ...(evaluation.version === undefined ? {} : { version: evaluation.version }),
    },
  }
}

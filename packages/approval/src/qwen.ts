/** Normalization for Qwen Code 0 permission_request events. */

import { createHash } from 'node:crypto'
import { ApprovalError } from './errors.js'
import { PermissionPolicy, type PermissionAction, type PermissionActionKind, type PermissionEvaluation } from './policy.js'
import type { ApprovalOption, ApprovalPrincipal, ApprovalRequest } from './types.js'

export interface QwenRawPermissionOption {
  readonly optionId: string
  readonly name?: string
  readonly kind?: string
}

export interface QwenRawToolCall {
  readonly title?: string
  readonly kind?: string
  readonly name?: string
  readonly rawInput?: unknown
  readonly input?: unknown
  /** Harness-generated ACP metadata; never treated as model input. */
  readonly _meta?: unknown
}

export interface QwenPermissionRequestInput {
  readonly requestId: string
  readonly toolCall?: QwenRawToolCall
  readonly options?: readonly QwenRawPermissionOption[]
}

export interface QwenPermissionNormalizeOptions {
  readonly agentId: string
  readonly agentSessionId: string
  readonly runtimeId?: string
  readonly workspaceRoots?: readonly string[]
  readonly now?: number
  readonly expiresAt?: number
  readonly approvalIdPrefix?: string
  readonly policy?: PermissionPolicy
  readonly taskId?: string
  readonly topicId?: string
  readonly teamGroupId?: string
}

export interface PermissionApprovalPayload {
  readonly permissionId: string
  readonly requestHash: string
  readonly agentId: string
  readonly agentSessionId: string
  readonly runtimeId: string
  readonly toolName: string
  readonly action: PermissionAction
  readonly actionPreview: string
}

export type PermissionApprovalRequest = ApprovalRequest<'permission', PermissionApprovalPayload>

export interface QwenPermissionNormalization {
  readonly request: PermissionApprovalRequest
  readonly evaluation: PermissionEvaluation
  /** Policy can be enforced only when a matching canonical option exists. */
  readonly enforceable: boolean
  readonly suggestedDecision?: 'approve' | 'reject'
  readonly selectedOptionId?: string
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function firstString(record: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (record === undefined) return undefined
  for (const key of keys) {
    const value = stringValue(record[key])
    if (value !== undefined) return value
  }
  return undefined
}

function actionKind(
  toolName: string,
  rawKind: string | undefined,
  command: string | undefined,
  mcpServer: string | undefined,
): PermissionActionKind {
  const value = `${rawKind ?? ''} ${toolName}`.toLowerCase()
  if (mcpServer !== undefined || /(?:mcp__|\bmcp\b|mcp-tool|team_)/.test(value)) return 'mcp-tool'
  if (command !== undefined && command.trim() !== '') return 'shell'
  if (/(bash|shell|execute|terminal|command)/.test(value)) return 'shell'
  if (/(fetch|web|http|network|url)/.test(value)) return 'network'
  if (/(write|edit|patch|create|save)/.test(value)) return 'file-write'
  if (/(read|view|open|cat)/.test(value)) return 'file-read'
  return 'unknown'
}

function parseMcpName(value: string | undefined): { readonly server?: string; readonly tool?: string } {
  if (value === undefined) return {}
  const match = /^mcp__(.+?)(?:__|\.)(.+)$/.exec(value)
  if (match?.[1] === undefined || match[2] === undefined) return {}
  return { server: match[1], tool: match[2] }
}

export function inferQwenPermissionAction(toolCall: QwenRawToolCall | undefined): PermissionAction {
  const raw = objectValue(toolCall?.rawInput) ?? objectValue(toolCall?.input)
  const meta = objectValue(toolCall?._meta)
  const metaToolName = firstString(meta, ['toolName', 'tool_name'])
  const metaServer = firstString(meta, ['serverName', 'server_name', 'mcpServer'])
  const metaMcpApproval = meta?.is_mcp_tool_approval === true
  const rawName = firstString(raw, ['name', 'toolName'])
  const explicitName = toolCall?.name ?? metaToolName
  const toolName = explicitName ?? rawName ?? toolCall?.title ?? toolCall?.kind ?? 'tool'
  const parsed = parseMcpName(explicitName)
  // rawInput is model-controlled. Trust a server identity from it only when
  // the harness explicitly marks the request as a host-generated MCP approval.
  const rawServer = firstString(raw, ['serverName', 'server', 'mcpServer'])
  const mcpServer = parsed.server ?? metaServer ?? (metaMcpApproval ? rawServer : undefined)
  const command = firstString(raw, ['command', 'cmd', 'shell', 'script'])
  const path = firstString(raw, ['path', 'file_path', 'filePath', 'target', 'file'])
  const host = firstString(raw, ['host', 'url', 'endpoint'])
  const mcpTool = parsed.tool
    ?? firstString(meta, ['mcpTool', 'tool_name'])
    ?? (metaMcpApproval ? firstString(raw, ['mcpTool', 'toolName']) : undefined)
  const kind = actionKind(toolName, toolCall?.kind, command, mcpServer)
  let resolvedCommand = command
  const title = toolCall?.title?.trim()
  if (kind === 'shell' && resolvedCommand === undefined && title !== undefined
    && !['bash', 'shell', 'terminal', 'execute', 'run command', 'execute command', 'run shell command'].includes(title.toLowerCase())) {
    resolvedCommand = title
  }
  return {
    kind,
    toolName,
    ...(resolvedCommand === undefined ? {} : { command: resolvedCommand }),
    ...(path === undefined ? {} : { path }),
    ...(host === undefined ? {} : { hosts: [host] }),
    ...(toolCall?.kind === undefined ? {} : { detail: toolCall.kind }),
    ...(mcpServer === undefined ? {} : { mcpServer }),
    ...(mcpTool === undefined ? {} : { mcpTool }),
  }
}

function previewAction(action: PermissionAction): string {
  if (action.command !== undefined) return action.command
  if (action.path !== undefined) return action.path
  if (action.hosts !== undefined && action.hosts.length > 0) return action.hosts.join(', ')
  return action.detail ?? action.toolName
}

function optionEffect(option: QwenRawPermissionOption): { effect: ApprovalOption['effect']; scope: ApprovalOption['scope'] } {
  const text = `${option.kind ?? ''} ${option.name ?? ''}`.toLowerCase()
  const scope = /(always|session|persistent|forever)/.test(text) ? 'session' as const : 'once' as const
  if (/(cancel|abort)/.test(text)) return { effect: 'cancel', scope }
  if (/(reject|deny|disallow|no\b)/.test(text)) return { effect: 'reject', scope }
  if (/(allow|approve|accept|yes\b|ok\b)/.test(text)) return { effect: 'approve', scope }
  return { effect: 'unknown', scope }
}

export function normalizeQwenPermissionOptions(
  options: readonly QwenRawPermissionOption[] | undefined,
): readonly ApprovalOption[] {
  return (options ?? []).flatMap(option => {
    const optionId = stringValue(option.optionId)
    if (optionId === undefined) return []
    const mapped = optionEffect(option)
    return [{
      optionId,
      effect: mapped.effect,
      scope: mapped.scope,
      label: stringValue(option.name) ?? optionId,
    }]
  })
}

function findOption(options: readonly ApprovalOption[], effect: 'approve' | 'reject'): ApprovalOption | undefined {
  const once = options.filter(option => option.scope === 'once')
  if (effect === 'approve') {
    // Session-wide allow is intentionally unsupported by the first policy
    // baseline. Fail closed instead of auto-selecting allow_always.
    return once.find(option => option.effect === 'approve')
  }
  return once.find(option => option.effect === 'reject')
    ?? once.find(option => option.effect === 'cancel')
    ?? options.find(option => option.effect === 'reject')
    ?? options.find(option => option.effect === 'cancel')
}

function requestHash(toolName: string, action: PermissionAction): string {
  return createHash('sha256').update(JSON.stringify({ toolName, action }), 'utf8').digest('hex')
}

export function normalizeQwenPermissionRequest(
  input: QwenPermissionRequestInput,
  options: QwenPermissionNormalizeOptions,
): QwenPermissionNormalization {
  const requestId = input.requestId.trim()
  if (requestId === '') throw new ApprovalError('invalid_request', 'Qwen permission requestId must not be empty')
  if (options.agentId.trim() === '') throw new ApprovalError('invalid_request', 'agentId must not be empty')
  if (options.agentSessionId.trim() === '') throw new ApprovalError('invalid_request', 'agentSessionId must not be empty')

  const action = inferQwenPermissionAction(input.toolCall)
  const policy = options.policy ?? new PermissionPolicy()
  const evaluation = policy.evaluate({
    action,
    ...(options.workspaceRoots === undefined ? {} : { workspaceRoots: options.workspaceRoots }),
  })
  const approvalOptions = normalizeQwenPermissionOptions(input.options)
  const hash = requestHash(action.toolName, action)
  const approvalIdPrefix = options.approvalIdPrefix ?? 'qwen'
  const now = options.now ?? Date.now()
  const requestedBy: ApprovalPrincipal = { kind: 'system', id: 'qwen-code-0' }
  const payload: PermissionApprovalPayload = {
    permissionId: requestId,
    requestHash: hash,
    agentId: options.agentId,
    agentSessionId: options.agentSessionId,
    runtimeId: options.runtimeId ?? 'qwen-code-0',
    toolName: action.toolName,
    action,
    actionPreview: previewAction(action),
  }
  const request: PermissionApprovalRequest = {
    approvalId: `${approvalIdPrefix}:${requestId}`,
    kind: 'permission',
    subject: { kind: 'permission', id: requestId, version: hash },
    summary: `Qwen permission: ${action.toolName}`,
    ...(options.taskId === undefined && options.topicId === undefined && options.teamGroupId === undefined
      ? {}
      : {
          context: {
            ...(options.taskId === undefined ? {} : { taskId: options.taskId }),
            ...(options.topicId === undefined ? {} : { topicId: options.topicId }),
            ...(options.teamGroupId === undefined ? {} : { teamGroupId: options.teamGroupId }),
          },
        }),
    risk: evaluation.risk,
    requestedBy,
    requestedAt: now,
    ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
    options: approvalOptions,
    payload,
    policy: {
      decision: evaluation.decision,
      ruleId: evaluation.ruleId,
      reason: evaluation.reason,
      ...(evaluation.version === undefined ? {} : { version: evaluation.version }),
    },
  }

  const suggestedDecision = evaluation.decision === 'allow'
    ? 'approve' as const
    : evaluation.decision === 'deny'
      ? 'reject' as const
      : undefined
  const selectedOption = suggestedDecision === undefined ? undefined : findOption(approvalOptions, suggestedDecision)
  const enforceable = evaluation.decision === 'ask'
    ? approvalOptions.length > 0
    : selectedOption !== undefined

  return {
    request,
    evaluation,
    enforceable,
    ...(suggestedDecision === undefined ? {} : { suggestedDecision }),
    ...(selectedOption === undefined ? {} : { selectedOptionId: selectedOption.optionId }),
  }
}

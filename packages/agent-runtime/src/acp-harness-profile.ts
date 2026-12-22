/** Per-harness ACP differences injected into the shared ACP session backend. */

import type {
  AgentEvent,
  AgentPermissionAction,
  AgentPermissionActionKind,
  AgentPermissionOption,
  AgentPermissionOptionEffect,
  AgentPermissionOptionScope,
} from '@she/protocol'
import type { AcpPermissionOption } from './acp-protocol.js'
import { acpPermissionFields, objectValue, stringValue } from './acp-protocol.js'
import type { AcpModelChoice, AcpModelValueParser } from './acp-model-catalog.js'
import type { RuntimeCapability } from './protocol.js'

export type AcpResumeMethod = 'session/resume' | 'session/load'

export interface AcpPermissionEventInput {
  readonly sessionId: string
  readonly interactionId: string
  readonly options: readonly AcpPermissionOption[]
  readonly toolCall: Readonly<Record<string, unknown>> | undefined
  readonly params: Readonly<Record<string, unknown>>
}

export interface AcpModelSelectionRequest {
  readonly method: string
  readonly params: unknown
}

export interface AcpHarnessProfile {
  readonly adapterId: string
  readonly displayName: string
  readonly defaultBinary: string
  readonly defaultArgs: readonly string[]
  readonly stopReasonLabel: string
  readonly defaults?: {
    readonly controlTimeoutMs?: number
    readonly promptTimeoutMs?: number
    readonly closeTimeoutMs?: number
    readonly maxConcurrentPrompts?: number
  }
  readonly session: {
    readonly resumeMethod: AcpResumeMethod
    readonly closeOnDispose: boolean
    readonly closeCatalogSession: boolean
    /**
     * Official ACP preset/mode identifiers this harness actually supports.
     * Omit when the harness has no official preset concept: caller-supplied
     * `agentPreset` is then rejected rather than silently stored as effective.
     */
    readonly officialPresets?: readonly string[]
  }
  readonly models?: {
    readonly parseValue?: AcpModelValueParser
    readonly selectionRequest?: (sessionId: string, choice: AcpModelChoice) => AcpModelSelectionRequest
  }
  readonly permission?: {
    readonly buildEvent: (input: AcpPermissionEventInput) => AgentEvent
  }
  readonly capabilities?: {
    readonly extra?: readonly RuntimeCapability[]
  }
  /** Env variable names whose non-empty values must be redacted from diagnostics. */
  readonly sensitiveEnvKeys?: readonly string[]
}

function firstText(
  record: Readonly<Record<string, unknown>> | undefined,
  keys: readonly string[],
): string | undefined {
  if (record === undefined) return undefined
  for (const key of keys) {
    const value = stringValue(record[key])
    if (value !== undefined) return value
  }
  return undefined
}

const GENERIC_SHELL_TITLES = new Set([
  'bash',
  'shell',
  'terminal',
  'execute',
  'run command',
  'execute command',
  'run shell command',
  'mcp tool call approval',
  'additional sandbox permissions',
  'request_permissions',
])

function parseMcpToolName(value: string | undefined): { readonly server?: string; readonly tool?: string } {
  if (value === undefined) return {}
  const match = /^mcp__(.+?)(?:__|\.)(.+)$/.exec(value)
  if (match?.[1] === undefined || match[2] === undefined) return {}
  return { server: match[1], tool: match[2] }
}

function permissionActionKind(
  toolName: string,
  toolKind: string | undefined,
  command: string | undefined,
  mcpServer: string | undefined,
): AgentPermissionActionKind {
  const value = `${toolKind ?? ''} ${toolName}`.toLowerCase()
  if (mcpServer !== undefined || /(?:mcp__|\bmcp\b|mcp-tool)/.test(value)) return 'mcp-tool'
  if (command !== undefined && command.trim() !== '') return 'shell'
  if (/(bash|powershell|shell|execute|terminal|command)/.test(value)) return 'shell'
  if (/(fetch|web|http|network|url)/.test(value)) return 'network'
  if (/(write|edit|patch|create|save|delete|move|rename|notebook)/.test(value)) return 'file-write'
  if (/(read|view|open|cat|glob|grep|search|list)/.test(value)) return 'file-read'
  return 'unknown'
}

/**
 * Infer the policy-relevant action from an ACP `session/request_permission`
 * tool call. ACP exposes the upstream tool name (`name`) separately from its
 * display `title`; use `name` first so Bash/Edit/Read reach the right policy
 * family, while still supporting harnesses that only populate title/kind.
 *
 * Command presence is authoritative for shell classification: some harnesses
 * omit `kind` or put the raw command in `title`, which must not degrade a
 * normal Bash approval into `permission.ask.unknown-tool` (risk high).
 */
export function inferGenericAcpPermissionAction(
  toolCall: Readonly<Record<string, unknown>> | undefined,
): AgentPermissionAction {
  const meta = objectValue(toolCall?._meta)
  const metaToolName = firstText(meta, ['toolName', 'tool_name'])
  const metaServer = firstText(meta, ['serverName', 'server_name', 'mcpServer'])
  const metaMcpApproval = meta?.is_mcp_tool_approval === true
  const explicitName = firstText(toolCall, ['name']) ?? metaToolName
  const toolName = explicitName
    ?? firstText(toolCall, ['title'])
    ?? firstText(toolCall, ['kind'])
    ?? firstText(toolCall, ['toolCallId'])
    ?? 'tool'
  const toolKind = stringValue(toolCall?.kind)
  const rawInput = objectValue(toolCall?.rawInput) ?? objectValue(toolCall?.input)
  const rawServer = firstText(rawInput, ['serverName', 'server', 'mcpServer'])
  const parsedMcp = parseMcpToolName(explicitName)
  // A tool name prefix is authoritative. rawInput is model-controlled, so use
  // its serverName only for host-generated MCP approval requests marked by
  // trusted `_meta.is_mcp_tool_approval`.
  const mcpServer = parsedMcp.server ?? metaServer ?? (metaMcpApproval ? rawServer : undefined)
  const mcpTool = parsedMcp.tool
    ?? firstText(meta, ['mcpTool', 'tool_name'])
    ?? (metaMcpApproval ? firstText(rawInput, ['mcpTool', 'toolName']) : undefined)
  const title = stringValue(toolCall?.title)
  let command = firstText(rawInput, ['command', 'cmd', 'shell', 'script'])
  const path = firstText(rawInput, ['path', 'file_path', 'filePath', 'target', 'file', 'notebook_path', 'planFilePath'])
  const host = firstText(rawInput, ['host', 'url', 'endpoint', 'uri'])
  let kind = permissionActionKind(toolName, toolKind, command, mcpServer)
  if (kind === 'shell' && command === undefined && title !== undefined
    && !GENERIC_SHELL_TITLES.has(title.toLowerCase())) {
    command = title
    kind = 'shell'
  }
  const detail = title !== undefined && title !== toolName ? title : undefined
  return {
    kind,
    toolName,
    ...(command === undefined ? {} : { command }),
    ...(path === undefined ? {} : { path }),
    ...(host === undefined ? {} : { hosts: [host] }),
    ...(detail === undefined ? {} : { detail }),
    ...(mcpServer === undefined ? {} : { mcpServer }),
    ...(mcpTool === undefined ? {} : { mcpTool }),
  }
}

function permissionOptionEffect(option: AcpPermissionOption): AgentPermissionOptionEffect {
  const kind = (option.kind ?? '').toLowerCase()
  const label = `${option.name ?? ''} ${option.optionId}`.toLowerCase()
  if (/(cancel|abort)/.test(kind)) return 'cancel'
  if (/(reject|deny|disallow)/.test(kind)) return 'reject'
  if (/(allow|approve|accept)/.test(kind)) return 'approve'
  if (/(cancel|abort)/.test(label)) return 'cancel'
  if (/(reject|deny|disallow|\bno\b)/.test(label)) return 'reject'
  if (/(allow|approve|accept|\byes\b|\bok\b)/.test(label)) return 'approve'
  return 'unknown'
}

function permissionOptionScope(option: AcpPermissionOption): AgentPermissionOptionScope {
  const text = `${option.kind ?? ''} ${option.name ?? ''} ${option.optionId}`.toLowerCase()
  return /(always|session|persistent|forever)/.test(text) ? 'session' : 'once'
}

/** Normalize ACP allow/reject options into SHE's canonical option semantics. */
export function normalizeGenericAcpPermissionOptions(
  options: readonly AcpPermissionOption[],
): readonly AgentPermissionOption[] {
  return options.flatMap(option => {
    const optionId = stringValue(option.optionId)
    if (optionId === undefined) return []
    return [{
      optionId,
      effect: permissionOptionEffect(option),
      scope: permissionOptionScope(option),
      label: stringValue(option.name) ?? optionId,
    }]
  })
}

/**
 * Build the runtime-neutral permission event from one ACP permission request.
 *
 * Permission decisions are a separate domain from ordinary questions: the
 * control plane and connectors only surface approval cards for
 * `permission-request` events. Harnesses without a custom permission profile
 * inherit this builder through `AcpSessionBackend`, so an ACP
 * `session/request_permission` must never degrade into `interaction-request`
 * when the upstream request carries selectable options.
 */
export function buildGenericAcpPermissionEvent(
  input: AcpPermissionEventInput,
  label: string,
): AgentEvent {
  const action = inferGenericAcpPermissionAction(input.toolCall)
  const options = normalizeGenericAcpPermissionOptions(input.options)
  if (options.length === 0) {
    // Without an upstream option there is no safe permission decision to
    // return. Keep the legacy interaction shape so the prompt still surfaces
    // instead of inventing an allow/reject option the harness cannot accept.
    return {
      kind: 'interaction-request',
      interactionId: input.interactionId,
      title: `${label} permission: ${stringValue(input.toolCall?.title) ?? stringValue(input.toolCall?.kind) ?? 'tool'}`,
      body: JSON.stringify(input.toolCall ?? {}, null, 2),
      fields: acpPermissionFields(input.options),
    }
  }
  const toolKind = stringValue(input.toolCall?.kind)
  return {
    kind: 'permission-request',
    requestId: input.interactionId,
    toolName: action.toolName,
    ...(toolKind === undefined ? {} : { toolKind }),
    action,
    options,
  }
}

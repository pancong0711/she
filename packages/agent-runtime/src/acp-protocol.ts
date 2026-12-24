/** Shared ACP JSON-RPC value mapping and permission helpers. */

import type {
  AgentEvent,
  AgentInteractionAnswer,
  AgentInteractionField,
  AgentModelRef,
} from '@she/protocol'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function objectValue(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

export function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

export function textValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

export function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function asAcpError(error: unknown): Error & { code?: string } {
  if (error instanceof Error) return error as Error & { code?: string }
  return Object.assign(new Error(String(error)), { code: 'unavailable' })
}

export function sameModel(left: AgentModelRef | undefined, right: AgentModelRef): boolean {
  if (left === undefined) return false
  return left.providerId === right.providerId
    && left.modelId === right.modelId
    && (left.variant ?? '') === (right.variant ?? '')
    && (left.effort ?? '') === (right.effort ?? '')
}

export interface AcpPermissionOption {
  readonly optionId: string
  readonly name: string
  readonly kind?: string
}

export function acpPermissionFields(options: readonly AcpPermissionOption[]): readonly AgentInteractionField[] {
  return [{
    key: 'optionId',
    title: 'Permission option',
    type: 'select',
    required: true,
    options: options.map(option => ({
      value: option.optionId,
      label: option.name,
      ...(option.kind === undefined ? {} : { description: option.kind }),
    })),
  }]
}

export function acpPermissionOptions(value: unknown): readonly AcpPermissionOption[] {
  const raw = Array.isArray(value) ? value : []
  return raw.flatMap(item => {
    const record = objectValue(item)
    const optionId = stringValue(record?.optionId)
    if (optionId === undefined) return []
    return [{
      optionId,
      name: stringValue(record?.name) ?? optionId,
      ...(stringValue(record?.kind) === undefined ? {} : { kind: stringValue(record?.kind)! }),
    }]
  })
}

export function acpPermissionOptionForAnswer(
  answer: AgentInteractionAnswer,
  options: readonly AcpPermissionOption[],
): AcpPermissionOption | undefined {
  const explicit = answer.optionId
  const optionId = Array.isArray(explicit) ? explicit[0] : explicit
  if (typeof optionId === 'string' && optionId !== '') return options.find(option => option.optionId === optionId)
  const decision = answer.decision
  const value = Array.isArray(decision) ? decision[0] : decision
  const denied = value === 'deny' || value === 'reject' || value === 'cancel'
  return denied
    ? options.find(option => /reject|deny|cancel/i.test(`${option.kind ?? ''} ${option.name}`)) ?? options.at(-1)
    : options.find(option => !/reject|deny|cancel/i.test(`${option.kind ?? ''} ${option.name}`)) ?? options[0]
}

export function mapAcpStopReason(
  value: unknown,
  agentLabel: string,
): { readonly reason: 'completed' | 'cancelled' | 'error' | 'max-tokens'; readonly detail?: string } {
  const reason = stringValue(value)
  if (reason === 'cancelled') return { reason: 'cancelled' }
  if (reason === 'max_tokens') return { reason: 'max-tokens' }
  if (reason === 'refusal') return { reason: 'error', detail: `${agentLabel} refused the prompt turn` }
  return { reason: 'completed' }
}

export function mapAcpSessionUpdate(update: Record<string, unknown>, toolNameHint?: string): readonly AgentEvent[] {
  const kind = stringValue(update.sessionUpdate)
  const content = objectValue(update.content)
  if (kind === 'agent_message_chunk') {
    const text = textValue(content?.text)
    return text === undefined ? [] : [{ kind: 'text-delta', text }]
  }
  if (kind === 'agent_thought_chunk') {
    const text = textValue(content?.text)
    return text === undefined ? [] : [{ kind: 'reasoning-delta', text }]
  }
  if (kind === 'tool_call' || kind === 'tool_call_update') {
    const toolCallId = stringValue(update.toolCallId)
    const toolName = stringValue(update.title) ?? stringValue(update.kind) ?? toolNameHint ?? toolCallId ?? 'tool'
    const rawStatus = stringValue(update.status)
    const status = rawStatus === 'completed'
      ? 'completed'
      : rawStatus === 'failed' || rawStatus === 'error'
        ? 'failed'
        : 'started'
    return [{
      kind: 'tool-call',
      toolName,
      status,
      ...(toolCallId === undefined ? {} : { toolCallId }),
    }]
  }
  if (kind === 'usage_update') {
    const used = numberValue(update.used)
    const inputTokens = numberValue(update.inputTokens ?? update.input_tokens)
    const outputTokens = numberValue(update.outputTokens ?? update.output_tokens)
    if (used === undefined && inputTokens === undefined && outputTokens === undefined) return []
    return [{
      kind: 'usage',
      ...(inputTokens === undefined ? {} : { inputTokens }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
      ...(used === undefined ? {} : { totalTokens: used }),
    }]
  }
  return []
}

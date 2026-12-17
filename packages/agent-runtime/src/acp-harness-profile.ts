/** Per-harness ACP differences injected into the shared ACP session backend. */

import type { AgentEvent } from '@she/protocol'
import type { AcpPermissionOption } from './acp-protocol.js'
import { acpPermissionFields } from './acp-protocol.js'
import type { AcpModelChoice, AcpModelValueParser } from './acp-model-catalog.js'
import type { RuntimeCapability } from './protocol.js'
import { stringValue } from './acp-protocol.js'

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

export function buildGenericAcpPermissionEvent(
  input: AcpPermissionEventInput,
  label: string,
): AgentEvent {
  return {
    kind: 'interaction-request',
    interactionId: input.interactionId,
    title: `${label} permission: ${stringValue(input.toolCall?.title) ?? stringValue(input.toolCall?.kind) ?? 'tool'}`,
    body: JSON.stringify(input.toolCall ?? {}, null, 2),
    fields: acpPermissionFields(input.options),
  }
}

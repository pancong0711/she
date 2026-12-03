/** Internal driver contract for sandbox-backed agent runtimes. */

import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentDiagnosticCheckView,
  AgentInstanceView,
  AgentModelOptionView,
  AgentModelRef,
  AgentHealth,
  SandboxView,
} from '@she/protocol'
import type { SandboxBrokerClient } from '@she/client'

export interface SandboxDriverContext {
  readonly sandbox: SandboxView
  readonly broker: SandboxBrokerClient
  readonly model?: AgentModelRef
}

export interface SandboxDriverAgentContext extends SandboxDriverContext {
  readonly agent: AgentInstanceView
}

export interface SandboxDriverHealth {
  readonly ok: boolean
  readonly version?: string
  readonly detail?: string
  readonly checkedAt: number
}

export interface SandboxDriverDiagnostics {
  readonly credentialAvailable: boolean
  readonly checks: readonly AgentDiagnosticCheckView[]
  readonly models: readonly AgentModelOptionView[]
  readonly modelDiscovery: boolean
  readonly supportsModelOverride: boolean
  readonly info?: Record<string, unknown>
}

/**
 * A SandboxRuntimeDriver owns one agent protocol. The manager remains
 * responsible for persistence, user enable/disable overrides, and shared
 * Topic/Task routing.
 */
export interface SandboxAgentRuntimeDriver {
  readonly kind: string
  readonly displayName: string
  readonly capabilities: readonly string[]
  /** Optional runtime-mode-specific capability projection (for mixed HTTP/command drivers). */
  capabilitiesForRuntime?(sandbox: SandboxView): readonly string[]
  credentialRef(sandboxName: string): string
  health(context: SandboxDriverContext): Promise<SandboxDriverHealth>
  createAdapter(context: SandboxDriverContext): Promise<AgentAdapter>
  diagnostics(context: SandboxDriverAgentContext): Promise<SandboxDriverDiagnostics>
}

export function driverHealthHealth(adapterId: string, health: SandboxDriverHealth): AgentHealth {
  return {
    adapterId,
    ok: health.ok,
    ...(health.version === undefined ? {} : { version: health.version }),
    ...(health.detail === undefined ? {} : { detail: health.detail }),
    checkedAt: health.checkedAt,
  }
}

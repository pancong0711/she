/** Internal driver contract for sandbox-backed agent runtimes. */

import type { AgentAdapter, AgentHostToolHandler } from '@she/agent-sdk'
import type {
  AgentDiagnosticCheckView,
  AgentInstanceView,
  AgentModelOptionView,
  AgentModelRef,
  AgentHealth,
  AgentRuntimeClassification,
  SandboxView,
} from '@she/protocol'
import type { SandboxBrokerClient } from '@she/client'

export interface SandboxDriverContext {
  readonly sandbox: SandboxView
  readonly broker: SandboxBrokerClient
  readonly model?: AgentModelRef
  /** Stable SHE agent id for this sandbox runtime. */
  readonly agentId?: string
  /** Host-mediated tool bridge, currently used by runtimes with in-process MCP support. */
  readonly hostTools?: AgentHostToolHandler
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
  credentialRef(sandboxName: string): string
  /** Non-secret trust classification for this sandbox runtime. */
  classify(context: SandboxDriverContext): AgentRuntimeClassification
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

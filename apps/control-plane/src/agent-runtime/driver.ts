/** Internal driver contract for sandbox-backed agent runtimes. */

import type { AgentAdapter, AgentHostToolHandler } from '@she/agent-sdk'
import type {
  AgentDiagnosticCheckView,
  AgentInstanceView,
  AgentModelOptionView,
  AgentModelRef,
  AgentHealth,
  SandboxView,
  TeamToolActorContext,
  TeamToolName,
} from '@she/protocol'
import type { SandboxBrokerClient } from '@she/client'

export interface SandboxTeamToolRequest {
  readonly actor: TeamToolActorContext
  readonly toolName: TeamToolName
  readonly input: Readonly<Record<string, unknown>>
}

export type SandboxTeamToolHandler = (request: SandboxTeamToolRequest) => Promise<unknown>

export interface SandboxDriverContext {
  readonly sandbox: SandboxView
  readonly broker: SandboxBrokerClient
  readonly model?: AgentModelRef
  /** Host-known agent identity for host-mediated runtime tools. */
  readonly agentId?: string
  /** Runtime WebService host tool handler (OpenCode/Qwen/dsh/Qoder sidecars). */
  readonly hostTools?: AgentHostToolHandler
  /** Legacy in-process bridge handler used by the Qoder SDK bridge. */
  readonly teamTools?: {
    readonly handle: SandboxTeamToolHandler
  }
}

export interface SandboxDriverAgentContext extends SandboxDriverContext {
  readonly agent: AgentInstanceView
}

export interface SandboxDriverHealth {
  readonly ok: boolean
  readonly version?: string
  readonly detail?: string
  readonly checkedAt: number
  /** Runtime sidecar process identity, when the sidecar exposes it. */
  readonly pid?: number
  readonly instanceId?: string
  readonly startedAt?: number
  readonly transportGeneration?: number
  /**
   * Capabilities advertised by the live sidecar during the health handshake.
   * Presence means the profile must intersect recipe intent with these facts.
   */
  readonly runtimeCapabilities?: readonly string[]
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
    ...(health.pid === undefined ? {} : { pid: health.pid }),
    ...(health.instanceId === undefined ? {} : { instanceId: health.instanceId }),
    ...(health.startedAt === undefined ? {} : { startedAt: health.startedAt }),
    ...(health.transportGeneration === undefined ? {} : { transportGeneration: health.transportGeneration }),
  }
}

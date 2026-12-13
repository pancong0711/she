/** Derive user-facing Agent capability profiles from runtime facts and policy. */

import type {
  AgentCapabilityProfileView,
  AgentTeamToolCapabilityView,
  SandboxView,
} from '@she/protocol'

export interface SandboxCapabilityProfileInput {
  readonly kind: string
  readonly sandbox: SandboxView
  /** Host-mediated Team MCP handler is wired and enabled. */
  readonly teamToolsEnabled: boolean
  /** Runtime health probe succeeded. */
  readonly healthy: boolean
  readonly checkedAt?: number
}

/**
 * Sidecar detection mirrors AgentRuntimeManager.driverFor(). It is kept here
 * rather than in a driver because dsh ACP and dsh-web share kind='dsh' while
 * exposing very different Team tool capabilities.
 */
export function isDshSidecarRuntime(sandbox: SandboxView): boolean {
  const runtime = sandbox.agentRuntime
  return runtime?.healthPath === '/v1/health'
    || runtime?.containerPort === 4100
    || runtime?.containerPort === 4101
    || runtime?.containerPort === 4102
    || runtime?.containerPort === 4103
}

/** True when this runtime has a host-mediated tool channel that can expose team_*. */
export function supportsHostMediatedTeamTools(kind: string, sandbox: SandboxView): boolean {
  if (kind === 'opencode') return true
  if (kind === 'qwen-code-0') return true
  if (kind === 'qoder') return true
  // dsh-web shares kind='dsh' with the ACP sidecar, but has no tool callback.
  if (kind === 'dsh') return isDshSidecarRuntime(sandbox)
  return false
}

function teamToolsFor(input: SandboxCapabilityProfileInput): AgentTeamToolCapabilityView {
  if (!input.teamToolsEnabled) return 'none'
  return supportsHostMediatedTeamTools(input.kind, input.sandbox) ? 'full' : 'none'
}

export function deriveSandboxAgentCapabilityProfile(
  input: SandboxCapabilityProfileInput,
): AgentCapabilityProfileView {
  const mode = input.sandbox.agentRuntime?.mode
  const teamTools = teamToolsFor(input)
  const canExecute = input.healthy
  // Command one-shot runtimes can execute a task but are not suitable as a
  // long-lived user conversation entry. HTTP/runtime sidecars can be entries.
  const canBeEntry = input.healthy && mode === 'http'
  const canCoordinate = canExecute && teamTools === 'full'
  const dshWeb = input.kind === 'dsh' && !isDshSidecarRuntime(input.sandbox)

  let reason: string
  if (!supportsHostMediatedTeamTools(input.kind, input.sandbox)) {
    reason = dshWeb
      ? 'dsh-web-service has no host-mediated Team MCP; prompt context is read-only'
      : 'runtime does not expose host-mediated Team MCP tools'
  } else if (!input.teamToolsEnabled) {
    reason = 'host-mediated Team MCP handler is not configured'
  } else if (!input.healthy) {
    reason = 'runtime health check is not passing'
  } else if (!canBeEntry) {
    reason = 'runtime supports task execution but not a persistent entry session'
  } else {
    reason = 'runtime supports prompt execution and host-mediated Team MCP'
  }

  return {
    canExecute,
    canBeEntry,
    canCoordinate,
    teamTools,
    source: 'probe',
    ...(input.checkedAt === undefined ? {} : { checkedAt: input.checkedAt }),
    reason,
  }
}

export interface HostCapabilityProfileInput {
  readonly kind: string
  readonly healthy: boolean
  readonly teamToolsEnabled: boolean
  readonly checkedAt?: number
}

export function deriveHostAgentCapabilityProfile(
  input: HostCapabilityProfileInput,
): AgentCapabilityProfileView {
  const teamTools: AgentTeamToolCapabilityView = input.kind === 'opencode' && input.teamToolsEnabled ? 'full' : 'none'
  return {
    canExecute: input.healthy,
    canBeEntry: input.healthy,
    canCoordinate: input.healthy && teamTools === 'full',
    teamTools,
    source: 'probe',
    ...(input.checkedAt === undefined ? {} : { checkedAt: input.checkedAt }),
    reason: teamTools === 'full'
      ? 'host OpenCode supports prompt execution and host-mediated Team MCP'
      : 'host runtime is missing host-mediated Team MCP',
  }
}

/** Derive user-facing Agent capability profiles from runtime facts and policy. */

import type {
  AgentCapabilityProfileView,
  AgentTeamToolCapabilityView,
  AgentTeamToolsPolicyView,
  SandboxView,
} from '@she/protocol'

export interface SandboxCapabilityProfileInput {
  readonly kind: string
  readonly sandbox: SandboxView
  /** Host-mediated Team MCP handler is wired and enabled. */
  readonly teamToolsEnabled: boolean
  /** Per-agent Team tool policy; omitted legacy input is treated as worker-only. */
  readonly teamToolsPolicy?: AgentTeamToolsPolicyView
  /** Runtime health probe succeeded. */
  readonly healthy: boolean
  /** Capabilities returned by the sidecar /v1/capabilities handshake. */
  readonly runtimeCapabilities?: readonly string[]
  readonly checkedAt?: number
}

/**
 * Sidecar detection mirrors AgentRuntimeManager.driverFor(). It is kept here
 * rather than in a driver because dsh ACP and the legacy headless command
 * runtime share kind='dsh' while exposing very different Team tool capabilities.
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
  // The legacy dsh headless command runtime shares kind='dsh' with the ACP
  // sidecar, but has no host tool callback.
  if (kind === 'dsh') return isDshSidecarRuntime(sandbox)
  return false
}

function teamToolsPolicy(input: SandboxCapabilityProfileInput): AgentTeamToolsPolicyView {
  // Safe default for new/unconfigured Sandboxes: worker-only. Host OpenCode
  // intentionally keeps its own explicit coordinator default below.
  return input.teamToolsPolicy ?? 'worker'
}

function runtimeAdvertisesCapability(
  input: SandboxCapabilityProfileInput,
  capability: string,
): boolean | undefined {
  if (input.runtimeCapabilities === undefined) return undefined
  return input.runtimeCapabilities.includes(capability)
}

function teamToolsFor(input: SandboxCapabilityProfileInput): AgentTeamToolCapabilityView {
  const policy = teamToolsPolicy(input)
  if (policy === 'none' || !input.teamToolsEnabled) return 'none'
  if (!supportsHostMediatedTeamTools(input.kind, input.sandbox)) return 'none'
  if (runtimeAdvertisesCapability(input, 'tools.host-mediated') === false) return 'none'
  return policy === 'worker' ? 'readonly' : 'full'
}

export function deriveSandboxAgentCapabilityProfile(
  input: SandboxCapabilityProfileInput,
): AgentCapabilityProfileView {
  const mode = input.sandbox.agentRuntime?.mode
  const teamTools = teamToolsFor(input)
  const runtimeSupportsPrompt = runtimeAdvertisesCapability(input, 'prompt.stream') !== false
  const canExecute = input.healthy && runtimeSupportsPrompt
  // Command one-shot runtimes can execute a task but are not suitable as a
  // long-lived user conversation entry. HTTP/runtime sidecars can be entries.
  const canBeEntry = canExecute && mode === 'http'
  const canCoordinate = canExecute && teamTools === 'full' && teamToolsPolicy(input) === 'coordinator'
  const dshCommand = input.kind === 'dsh' && !isDshSidecarRuntime(input.sandbox)

  let reason: string
  if (input.healthy && !runtimeSupportsPrompt) {
    reason = 'runtime capability handshake did not advertise prompt.stream'
  } else if (!supportsHostMediatedTeamTools(input.kind, input.sandbox)) {
    reason = dshCommand
      ? 'dsh headless command runtime has no host-mediated Team MCP; prompt context is read-only'
      : 'runtime does not expose host-mediated Team MCP tools'
  } else if (!input.teamToolsEnabled) {
    reason = 'host-mediated Team MCP handler is not configured'
  } else if (runtimeAdvertisesCapability(input, 'tools.host-mediated') === false) {
    reason = 'runtime capability handshake did not advertise tools.host-mediated'
  } else if (!input.healthy) {
    reason = 'runtime health check is not passing'
  } else if (!canBeEntry) {
    reason = 'runtime supports task execution but not a persistent entry session'
  } else if (teamToolsPolicy(input) === 'none') {
    reason = 'Team MCP is disabled by the sandbox policy'
  } else if (teamToolsPolicy(input) === 'worker') {
    reason = 'runtime can reply to its coordinator and read its own team messages/tasks; worker-to-worker tools are denied'
  } else {
    reason = 'runtime supports prompt execution and the coordinator Team MCP tool set'
  }

  return {
    canExecute,
    canBeEntry,
    canCoordinate,
    teamTools,
    teamToolsPolicy: teamToolsPolicy(input),
    source: 'probe',
    ...(input.checkedAt === undefined ? {} : { checkedAt: input.checkedAt }),
    reason,
  }
}

export interface HostCapabilityProfileInput {
  readonly kind: string
  readonly healthy: boolean
  readonly teamToolsEnabled: boolean
  readonly teamToolsPolicy?: AgentTeamToolsPolicyView
  readonly checkedAt?: number
}

export function deriveHostAgentCapabilityProfile(
  input: HostCapabilityProfileInput,
): AgentCapabilityProfileView {
  const policy = input.teamToolsPolicy ?? 'coordinator'
  const teamTools: AgentTeamToolCapabilityView = policy === 'none'
    ? 'none'
    : input.kind === 'opencode' && input.teamToolsEnabled
      ? (policy === 'worker' ? 'readonly' : 'full')
      : 'none'
  return {
    canExecute: input.healthy,
    canBeEntry: input.healthy,
    canCoordinate: input.healthy && teamTools === 'full' && policy === 'coordinator',
    teamTools,
    teamToolsPolicy: policy,
    source: 'probe',
    ...(input.checkedAt === undefined ? {} : { checkedAt: input.checkedAt }),
    reason: teamTools === 'full'
      ? 'host OpenCode supports prompt execution and host-mediated Team MCP'
      : 'host runtime is missing host-mediated Team MCP',
  }
}

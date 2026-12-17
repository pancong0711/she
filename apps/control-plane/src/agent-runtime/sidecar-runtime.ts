/** Runtime shape detection shared by AgentRuntimeManager and capability profiles. */

import type { SandboxView } from '@she/protocol'

/**
 * A sidecar runtime is identified by its execution shape rather than a list of
 * container ports: HTTP mode with the stable runtime health path (or UDS).
 */
export function isSidecarAgentRuntime(sandbox: SandboxView): boolean {
  const runtime = sandbox.agentRuntime
  if (runtime === undefined) return false
  if (runtime.mode !== undefined && runtime.mode !== 'http') return false
  return runtime.healthPath === '/v1/health'
    || runtime.transport === 'unix'
    || (runtime.socketPath !== undefined && runtime.socketPath !== '')
}

/** Legacy command runtimes (dsh headless / qoder SDK) use broker exec transport. */
export function isLegacyCommandRuntime(sandbox: SandboxView): boolean {
  return sandbox.agentRuntime !== undefined && !isSidecarAgentRuntime(sandbox)
}

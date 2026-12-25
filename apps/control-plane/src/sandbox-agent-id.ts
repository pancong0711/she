import type { SandboxView } from '@she/protocol'

/**
 * Canonical control-plane Agent identity for a sandbox-backed runtime.
 *
 * `SandboxView.agentId` is legacy recipe metadata (for example `codex-acp`).
 * AgentRuntimeManager, Team membership, shared-workspace bindings and audit
 * consumers key sandbox agents as `sandbox:<sandboxName>:<runtimeKind>`.
 * Only fall back to the legacy id when the sandbox predates `agentRuntime`.
 */
export function canonicalSandboxAgentId(
  sandbox: Pick<SandboxView, 'name' | 'agentId' | 'agentRuntime'>,
): string | undefined {
  const kind = sandbox.agentRuntime?.kind?.trim()
  if (kind !== undefined && kind !== '') return `sandbox:${sandbox.name}:${kind}`
  const legacy = sandbox.agentId?.trim()
  return legacy === undefined || legacy === '' ? undefined : legacy
}

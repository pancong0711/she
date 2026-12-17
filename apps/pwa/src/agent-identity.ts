/** Shared display helpers for immutable Agent ID + mutable displayName. */

import type { AgentInstanceView } from '@she/protocol'

export type AgentIdentityRef = Pick<AgentInstanceView, 'id' | 'displayName'>

/** Human-readable label that keeps the stable ID visible to avoid duplicate-name confusion. */
export function agentOptionLabel(agent: AgentIdentityRef): string {
  const name = agent.displayName.trim() || agent.id
  return `${name} (${agent.id})`
}

/** Resolve an agent ID against the registry and render `displayName (agentId)`. */
export function agentReferenceForId(
  agentId: string | undefined,
  agents: readonly AgentIdentityRef[],
  fallback = 'unknown',
): string {
  if (agentId === undefined || agentId.trim() === '') return fallback
  const agent = agents.find(item => item.id === agentId)
  if (agent === undefined) return agentId
  return agentOptionLabel(agent)
}

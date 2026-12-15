/** Shared dsh ACP composition-preset helpers for control-plane services. */

import type { AgentInstanceView } from '@she/protocol'

export const DSH_AGENT_PRESET_VALUES = ['standard', 'minimal'] as const
export type DshAgentPreset = (typeof DSH_AGENT_PRESET_VALUES)[number]

export function normalizeDshAgentPreset(value: string | null | undefined): DshAgentPreset | undefined {
  const normalized = value?.trim().toLowerCase() ?? ''
  if (normalized === 'standard') return 'standard'
  if (normalized === 'minimal') return 'minimal'
  return undefined
}

/** True for long-lived dsh ACP Agents that support session-level presets. */
export function isDshAcpAgent(agent: Pick<AgentInstanceView, 'kind' | 'capabilities'>): boolean {
  return agent.kind === 'dsh' && agent.capabilities.includes('agent.session.resume')
}

/**
 * New-session preset priority:
 * explicit session request > Connector default > Agent default > runtime default.
 * Returning `undefined` lets the runtime pick its own default.
 */
export function resolveNewSessionAgentPreset(input: {
  readonly explicit?: string | null
  readonly connector?: string | null
  readonly agent?: string | null
}): DshAgentPreset | undefined {
  return normalizeDshAgentPreset(input.explicit)
    ?? normalizeDshAgentPreset(input.connector)
    ?? normalizeDshAgentPreset(input.agent)
}

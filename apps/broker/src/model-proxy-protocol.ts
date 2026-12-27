/** Compatibility rules between managed Agent runtimes and model-proxy upstream protocols. */

import { modelProxyRouteSupportsAnyClientProtocol, type ModelProxyApiProtocol } from '@she/protocol'
import { BrokerError } from './errors.js'

export interface AgentModelProxyProtocolConstraint {
  /** Agent client protocols; each route must support one natively or through a host adapter. */
  readonly protocols: readonly ModelProxyApiProtocol[]
  /** Maximum Provider Route count for managed single-provider Agent configs. */
  readonly maxRoutes?: number
}

const CLAUDE_CODE_CONSTRAINT: AgentModelProxyProtocolConstraint = {
  protocols: ['anthropic-messages'],
  maxRoutes: 1,
}

const CODEX_CONSTRAINT: AgentModelProxyProtocolConstraint = {
  // Codex always speaks Responses to SHE; Chat-only upstream routes are
  // accepted when the host model proxy can adapt Responses -> Chat.
  protocols: ['openai-responses'],
  maxRoutes: 1,
}

const OPENAI_CHAT_CONSTRAINT: AgentModelProxyProtocolConstraint = {
  protocols: ['openai-chat'],
}

/**
 * Canonicalize the recipe ids and runtime kinds that reach the broker.
 * Keep this map in sync with apps/companion/sandbox-agent-recipes.mjs.
 */
export function normalizeModelProxyAgentKind(agentKind: string | undefined): string {
  const normalized = (agentKind ?? '').trim().toLowerCase()
  if (['claude-code-acp', 'claude-code', 'claude', 'claude-agent-acp'].includes(normalized)) return 'claude-code'
  if (['codex-acp', 'codex', 'openai-codex', 'codex-cli'].includes(normalized)) return 'codex'
  if (['qwen-code-0', 'qwen-code', 'qwen'].includes(normalized)) return 'qwen'
  if (['kimi-acp-no-subagent', 'kimi-code', 'kimicode', 'kimi'].includes(normalized)) return 'kimi'
  if (['mcode-acp-no-subagent', 'mcode-acp', 'mcode', 'minimax', 'minimax-code', 'minimax_code'].includes(normalized)) return 'mcode'
  if (['dsh-acp-minimal', 'dsh-acp', 'dsh'].includes(normalized)) return 'dsh'
  return normalized
}

export function modelProxyAgentConstraint(agentKind: string | undefined): AgentModelProxyProtocolConstraint | undefined {
  switch (normalizeModelProxyAgentKind(agentKind)) {
    case 'claude-code': return CLAUDE_CODE_CONSTRAINT
    case 'codex': return CODEX_CONSTRAINT
    case 'dsh':
    case 'qwen':
    case 'kimi':
    case 'mcode':
    case 'opencode':
    case 'pi':
      return OPENAI_CHAT_CONSTRAINT
    default:
      return undefined
  }
}

/**
 * Historical routes without an explicit protocol keep their legacy behavior.
 * New routes opt into fail-closed compatibility by declaring `apiProtocols`.
 */
export function apiProtocolsAllowRequirement(
  apiProtocols: readonly ModelProxyApiProtocol[] | undefined,
  required: readonly ModelProxyApiProtocol[],
): boolean {
  if (apiProtocols === undefined) return true
  return modelProxyRouteSupportsAnyClientProtocol(apiProtocols, required)
}

/** True when an agent's required client protocol is native or host-adaptable. */
export function agentModelProxyProtocolsAllow(
  agentKind: string | undefined,
  apiProtocols: readonly ModelProxyApiProtocol[] | undefined,
): boolean {
  const constraint = modelProxyAgentConstraint(agentKind)
  if (constraint === undefined) return true
  return apiProtocolsAllowRequirement(apiProtocols, constraint.protocols)
}

export function assertAgentModelProxyProtocolCompatibility(
  agentKind: string | undefined,
  routes: readonly {
    readonly id: string
    readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  }[],
): void {
  const constraint = modelProxyAgentConstraint(agentKind)
  if (constraint === undefined || routes.length === 0) return
  for (const route of routes) {
    if (route.apiProtocols === undefined) continue
    if (!apiProtocolsAllowRequirement(route.apiProtocols, constraint.protocols)) {
      throw new BrokerError(
        'invalid_request',
        `${agentKind ?? 'agent'} requires upstream protocol ${constraint.protocols.join(' or ')} `
        + `(or a route the host proxy can adapt); route "${route.id}" declares ${route.apiProtocols.join(', ')}`,
      )
    }
  }
  // Preserve historical no-protocol assignments; apply the structural route
  // limit once at least one route opts into explicit protocol metadata.
  if (constraint.maxRoutes !== undefined
    && routes.length > constraint.maxRoutes
    && routes.some(route => route.apiProtocols !== undefined)) {
    throw new BrokerError(
      'invalid_request',
      `${agentKind ?? 'agent'} supports at most ${String(constraint.maxRoutes)} model-proxy route(s); received ${String(routes.length)}`,
    )
  }
}

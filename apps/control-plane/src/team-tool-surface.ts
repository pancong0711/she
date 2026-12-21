/** Host-computed Team MCP tool surface for one Agent/session. */

import type { AgentGroupRepository } from '@she/core'
import { sheTeamToolNamesForSurface, type TeamToolSurfaceKind } from '@she/agent-runtime'
import { isAgentCoordinatorCapable, type AgentInstanceView, type TeamToolName } from '@she/protocol'

export interface AgentTeamToolSurface {
  readonly kind: TeamToolSurfaceKind
  readonly tools: readonly TeamToolName[]
}

export interface ResolveAgentTeamToolSurfaceDeps {
  readonly groups: Pick<AgentGroupRepository, 'listGroupsForAgent' | 'listMembers'>
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  /** Authoritative Coordinator lookup; falls back to the persisted group field when omitted. */
  readonly coordinatorAgentId?: (groupId: string) => Promise<string | undefined> | string | undefined
}

/**
 * Resolve the Team MCP surface the host should attach to this Agent's sessions.
 *
 * - any enabled Team membership where the Agent is the current Coordinator
 *   yields the full Coordinator surface;
 * - otherwise any enabled Team membership yields the Worker surface;
 * - no enabled Team membership yields the publish-only surface.
 */
export async function resolveAgentTeamToolSurface(
  agentId: string,
  deps: ResolveAgentTeamToolSurfaceDeps,
): Promise<AgentTeamToolSurface> {
  const id = agentId.trim()
  if (id === '') return surface('unassigned')
  const agent = await deps.getAgent(id)
  if (agent === undefined || !agent.enabled) return surface('unassigned')

  const groups = (await deps.groups.listGroupsForAgent(id))
    .filter(group => group.kind === 'team' && group.enabled && group.archivedAt === undefined)
  let hasWorkerMembership = false
  for (const group of groups) {
    const members = await deps.groups.listMembers(group.id)
    if (!members.some(member => member.agentId === id && member.enabled)) continue
    const coordinatorId = deps.coordinatorAgentId === undefined
      ? group.coordinatorAgentId
      : await deps.coordinatorAgentId(group.id)
    if (coordinatorId === id && isAgentCoordinatorCapable(agent)) return surface('coordinator')
    hasWorkerMembership = true
  }
  return surface(hasWorkerMembership ? 'worker' : 'unassigned')
}

function surface(kind: TeamToolSurfaceKind): AgentTeamToolSurface {
  return { kind, tools: sheTeamToolNamesForSurface(kind) }
}

/** Minimal, role-scoped Team context injected into task prompts. */

import type { AgentGroup, AgentGroupMember } from '@she/core'
import { isAgentCoordinatorCapable, type AgentInstanceView } from '@she/protocol'

export interface TeamPromptContextDeps {
  readonly listGroupsForAgent: (agentId: string) => Promise<readonly AgentGroup[]>
  readonly listMembers: (groupId: string) => Promise<readonly AgentGroupMember[]>
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  /** Optional owner-managed alias lookup exposed only in Coordinator member listings. */
  readonly aliasOf?: (agentId: string) => Promise<string | undefined> | string | undefined
  /** Optional single authority for the current Coordinator (group field fallback for tests). */
  readonly resolveCoordinator?: (groupId: string) => Promise<string | undefined> | string | undefined
}

/**
 * Build task-scoped Team context.
 *
 * The current Team Coordinator receives the full member list. Every other
 * member (including coordinator-capable Agents that are not currently the
 * Coordinator) receives only its own identity, the current Coordinator and the
 * current task — never other workers or model metadata.
 */
export async function buildTaskTeamPromptContext(
  input: { readonly taskId?: string; readonly actorAgentId: string },
  deps: TeamPromptContextDeps,
): Promise<string | undefined> {
  const groups = (await deps.listGroupsForAgent(input.actorAgentId))
    .filter(group => group.kind === 'team' && group.enabled)
    .sort((left, right) => left.name.localeCompare(right.name))
  if (groups.length === 0) return undefined
  const actorAgent = await deps.getAgent(input.actorAgentId)
  const lines = [
    '[SHE host Team context]',
    'This TeamGroup membership comes from the SHE control plane and is authoritative.',
  ]
  for (const group of groups) {
    lines.push('', `TeamGroup: ${group.name} (${group.id})${group.topicId === undefined ? '' : ` · topic ${group.topicId}`}`)
    const coordinatorAgentId = deps.resolveCoordinator === undefined
      ? group.coordinatorAgentId
      : await deps.resolveCoordinator(group.id)
    const isCoordinator = coordinatorAgentId === input.actorAgentId
      && actorAgent !== undefined
      && isAgentCoordinatorCapable(actorAgent)
    const memberships = await deps.listMembers(group.id)
    if (isCoordinator) {
      lines.push('- You are the current Team Coordinator.')
      if (memberships.length === 0) {
        lines.push('- no members')
      } else {
        lines.push('- Members (Coordinator-only visibility):')
        for (const membership of memberships) {
          const agent = await deps.getAgent(membership.agentId)
          const role = membership.agentId === coordinatorAgentId && agent !== undefined && isAgentCoordinatorCapable(agent)
            ? 'coordinator'
            : 'worker'
          const alias = deps.aliasOf === undefined ? undefined : await deps.aliasOf(membership.agentId)
          lines.push(`  - ${agent?.displayName ?? membership.agentId} | ${membership.agentId}${alias === undefined || alias === '' ? '' : ` | alias ${alias}`} | ${role} | ${membership.enabled && agent?.enabled === true ? 'enabled' : 'disabled'}`)
        }
      }
    } else {
      lines.push(`- You are: ${actorAgent?.displayName ?? input.actorAgentId} | ${input.actorAgentId} | worker`)
      if (coordinatorAgentId === undefined) {
        lines.push('- Current Coordinator: none configured')
      } else {
        const coordinator = await deps.getAgent(coordinatorAgentId)
        lines.push(`- Current Coordinator: ${coordinator?.displayName ?? coordinatorAgentId} | ${coordinatorAgentId}`)
        lines.push('- To contact the current Coordinator, use team_send_message with recipient {"kind":"coordinator"} or team_escalate_to_coordinator. Do not reuse an old coordinator agent id from previous turns.')
      }
    }
  }
  lines.push('', 'Use this context when asked who you are or who the current Coordinator is. Team messaging, delegation and approvals still require the available team_* MCP tools and their normal permissions.')
  lines.push('File handoff: write files under /outbox, then call team_send_file with paths relative to /outbox. The broker copies the bytes directly into the recipient read-only /inbox; do not base64-encode or chunk file content through team_send_message.')
  if (input.taskId !== undefined && input.taskId !== '') lines.push(`Current task: ${input.taskId}`)
  lines.push('[/SHE host Team context]')
  return lines.join('\n')
}

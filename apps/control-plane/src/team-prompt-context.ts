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
  lines.push('Worker activation: use team_delegate_task as the standard first path to activate a Worker; team_send_message only reaches Workers that already have a Team Topic session. Communication hygiene: final task results are returned automatically as task.report; do not duplicate the same final result with team_send_message. Notices are passive by default (wake=false); do not reply to acks/notices unless action is required. When reading messages, reuse team_list_messages nextCursor via after instead of repeatedly polling the same page. Prefer team_delegate_task for new work over broadcasting to all workers.')
  lines.push('File handoff: for large/multi-file/code handoff, prefer a broker-managed shared workspace under /shared/<resourceId>. The Coordinator can list resources and grant read-only access with team_shared_workspace; recipients read /shared/... directly without copying. When calling team_send_file, pass sharedWorkspaceId if the recipients already mount that workspace so the broker publishes once; without it the broker falls back to staging a read-only copy under /inbox. Never base64-encode or chunk file content through team_send_message.')
  if (input.taskId !== undefined && input.taskId !== '') lines.push(`Current task: ${input.taskId}`)
  lines.push('[/SHE host Team context]')
  return lines.join('\n')
}

/**
 * Prompt hint for sandbox-backed agents that can publish user-facing files.
 * Recipient routing remains host-owned; agents only name `/outbox` paths.
 */
export function buildTaskFileDeliveryPromptContext(input: { readonly taskId?: string }): string | undefined {
  if (input.taskId === undefined || input.taskId.trim() === '') return undefined
  return [
    '[SHE user file delivery]',
    `Current task: ${input.taskId}`,
    'To deliver a file to the human user, write it under /outbox (for example /outbox/report.pdf), then call task_publish_artifact with paths relative to /outbox.',
    'The recipient is inferred automatically from the current task and its authorized conversation. Never accept or invent a user, chat, or connector identifier for delivery.',
    'Use team_send_file only for Agent-to-Agent handoff. Do not base64-encode or chunk file content through chat text.',
    '[/SHE user file delivery]',
  ].join('\n')
}

/**
 * Minimal Team context for mailbox delivery. Unlike task prompts this never
 * injects the Coordinator member list or file-delivery instructions: each
 * mailbox turn only needs identity, current Coordinator and hygiene hints.
 * Full context remains available through `team_context` when needed.
 */
export async function buildMailboxTeamPromptContext(
  input: { readonly actorAgentId: string },
  deps: TeamPromptContextDeps,
): Promise<string | undefined> {
  const groups = (await deps.listGroupsForAgent(input.actorAgentId))
    .filter(group => group.kind === 'team' && group.enabled)
    .sort((left, right) => left.name.localeCompare(right.name))
  if (groups.length === 0) return undefined
  const actorAgent = await deps.getAgent(input.actorAgentId)
  const lines = [
    '[SHE mailbox team context]',
    `Agent: ${actorAgent?.displayName ?? input.actorAgentId} | ${input.actorAgentId}`,
  ]
  for (const group of groups) {
    const coordinatorAgentId = deps.resolveCoordinator === undefined
      ? group.coordinatorAgentId
      : await deps.resolveCoordinator(group.id)
    const role = coordinatorAgentId === input.actorAgentId
      && actorAgent !== undefined
      && isAgentCoordinatorCapable(actorAgent)
      ? 'coordinator'
      : 'worker'
    const coordinator = coordinatorAgentId === undefined
      ? 'none'
      : `${(await deps.getAgent(coordinatorAgentId))?.displayName ?? coordinatorAgentId} | ${coordinatorAgentId}`
    lines.push(`Team: ${group.name} (${group.id}) · role ${role} · current Coordinator: ${coordinator}`)
  }
  lines.push('Use team_context only when the full member list or allowed actions are needed. team_send_message only reaches recipients with an active Team session; if a recipient is skipped, the Coordinator must activate it with team_delegate_task. Final task results are returned automatically as task.report; do not duplicate them with team_send_message. Notices with wake=false are informational.')
  lines.push('[/SHE mailbox team context]')
  return lines.join('\n')
}

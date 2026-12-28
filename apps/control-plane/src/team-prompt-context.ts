/** Minimal, role-scoped Team context injected into task prompts. */

import type { AgentGroup, AgentGroupMember } from '@she/core'
import {
  TEAM_DELEGATION_BOUNDARY,
  isAgentCoordinatorCapable,
  type AgentInstanceView,
  type SharedWorkspaceView,
} from '@she/protocol'
import {
  personalSharedMountPath,
  personalTaskDirAtMountPath,
  personalTaskRootAtMountPath,
  resolveAgentSharedMount,
} from './agent-shared-folder-service.js'

export interface TeamPromptContextDeps {
  readonly listGroupsForAgent: (agentId: string) => Promise<readonly AgentGroup[]>
  readonly listMembers: (groupId: string) => Promise<readonly AgentGroupMember[]>
  readonly getAgent: (agentId: string) => Promise<AgentInstanceView | undefined> | AgentInstanceView | undefined
  /** Optional owner-managed alias lookup exposed only in Coordinator member listings. */
  readonly aliasOf?: (agentId: string) => Promise<string | undefined> | string | undefined
  /** Optional single authority for the current Coordinator (group field fallback for tests). */
  readonly resolveCoordinator?: (groupId: string) => Promise<string | undefined> | string | undefined
  /**
   * Optional broker-authoritative shared workspace views. When supplied, Team
   * context reports the actual mounted `/shared/<resourceId>` path instead of
   * assuming the deterministic personal-folder id is what was mounted.
   */
  readonly listSharedWorkspaces?: () => Promise<readonly SharedWorkspaceView[]> | readonly SharedWorkspaceView[]
}

/**
 * Build task-scoped Team context.
 *
 * The current Team Coordinator receives the full member list. Every other
 * member (including coordinator-capable Agents that are not currently the
 * Coordinator) receives only its own identity, the current Coordinator and the
 * current task — never other workers or model metadata.
 */
function taskDirOf(sharedMountPath: string, taskId: string | undefined, workspaceId: string | undefined): string {
  const normalizedTaskId = taskId?.trim()
  if (normalizedTaskId !== undefined && normalizedTaskId !== '') {
    return personalTaskDirAtMountPath(sharedMountPath, normalizedTaskId, workspaceId)
  }
  return `${personalTaskRootAtMountPath(sharedMountPath, workspaceId)}/<taskId>`
}

function taskHeaderOf(input: { readonly taskId?: string; readonly title?: string; readonly workspaceId?: string }): string | undefined {
  const taskId = input.taskId?.trim()
  const title = input.title?.trim()
  const workspaceId = input.workspaceId?.trim()
  if (taskId === undefined || taskId === '') {
    return workspaceId === undefined || workspaceId === '' ? undefined : `Current workspace: ${workspaceId}`
  }
  const parts = [`Current task: ${taskId}`]
  if (title !== undefined && title !== '') parts.push(title)
  if (workspaceId !== undefined && workspaceId !== '') parts.push(`workspace ${workspaceId}`)
  return parts.join(' · ')
}

async function loadSharedWorkspaceViews(
  deps: TeamPromptContextDeps,
): Promise<readonly SharedWorkspaceView[] | undefined> {
  if (deps.listSharedWorkspaces === undefined) return undefined
  return await Promise.resolve(deps.listSharedWorkspaces()).catch(() => undefined)
}

export async function buildTaskTeamPromptContext(
  input: { readonly taskId?: string; readonly title?: string; readonly resultPath?: string; readonly workspaceId?: string; readonly actorAgentId: string },
  deps: TeamPromptContextDeps,
): Promise<string | undefined> {
  const groups = (await deps.listGroupsForAgent(input.actorAgentId))
    .filter(group => group.kind === 'team' && group.enabled)
    .sort((left, right) => left.name.localeCompare(right.name))
  if (groups.length === 0) return undefined
  const actorAgent = await deps.getAgent(input.actorAgentId)
  const workspaceViews = await loadSharedWorkspaceViews(deps)
  interface SharedFolderRef {
    readonly path: string
    readonly access: string
    readonly mounted?: boolean
    readonly readOnly?: boolean
  }
  const sharedFolderOf = (agentId: string): SharedFolderRef => {
    const resolved = workspaceViews === undefined ? undefined : resolveAgentSharedMount(agentId, workspaceViews)
    if (resolved === undefined) {
      return { path: personalSharedMountPath(agentId), access: '(read-write)' }
    }
    if (!resolved.mounted) {
      return {
        path: resolved.mountPath,
        access: '(not mounted yet; run Team shared-folder sync)',
        mounted: false,
        readOnly: true,
      }
    }
    return resolved.readOnly
      ? {
          path: resolved.mountPath,
          access: '(read-only; rebind this Agent rw before writing)',
          mounted: true,
          readOnly: true,
        }
      : { path: resolved.mountPath, access: '(read-write)', mounted: true, readOnly: false }
  }
  const sharedPathOf = (agentId: string): string => sharedFolderOf(agentId).path
  const workspaceId = input.workspaceId?.trim()
  const normalizedWorkspaceId = workspaceId === undefined || workspaceId === '' ? undefined : workspaceId
  const ownFolder = sharedFolderOf(input.actorAgentId)
  const ownSharedPath = ownFolder.path
  const ownTaskDir = taskDirOf(ownSharedPath, input.taskId, normalizedWorkspaceId)
  const resultFile = input.resultPath?.trim() === undefined || input.resultPath.trim() === ''
    ? `${ownTaskDir}/result.md`
    : input.resultPath.trim()
  const resultDir = resultFile.replace(/\/[^/]+$/, '')

  interface GroupContext {
    readonly group: AgentGroup
    readonly coordinatorAgentId: string | undefined
    readonly isCoordinator: boolean
    readonly memberships: readonly AgentGroupMember[]
  }
  const groupContexts: GroupContext[] = []
  for (const group of groups) {
    const coordinatorAgentId = deps.resolveCoordinator === undefined
      ? group.coordinatorAgentId
      : await deps.resolveCoordinator(group.id)
    const isCoordinator = coordinatorAgentId === input.actorAgentId
      && actorAgent !== undefined
      && isAgentCoordinatorCapable(actorAgent)
    groupContexts.push({
      group,
      coordinatorAgentId,
      isCoordinator,
      memberships: isCoordinator ? await deps.listMembers(group.id) : [],
    })
  }
  const hasCoordinator = groupContexts.some(context => context.isCoordinator)
  const hasWorker = groupContexts.some(context => !context.isCoordinator)

  const lines = ['[SHE host Team context]']
  const taskHeader = taskHeaderOf({
    ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(normalizedWorkspaceId === undefined ? {} : { workspaceId: normalizedWorkspaceId }),
  })
  if (taskHeader !== undefined) lines.push(taskHeader)
  if (hasCoordinator) lines.push(TEAM_DELEGATION_BOUNDARY)

  for (const context of groupContexts) {
    const { group, coordinatorAgentId, isCoordinator, memberships } = context
    const role = isCoordinator ? 'coordinator' : 'worker'
    lines.push('', `Team: ${group.name} (${group.id})${group.topicId === undefined ? '' : ` · topic ${group.topicId}`} · role: ${role}`)
    if (isCoordinator) {
      lines.push(`- Shared folder: yours is ${ownSharedPath} ${ownFolder.access}; task files ${ownTaskDir}/. Worker folders are read-only; results return as task.report paths.`)
      lines.push('- Delegation path: write brief.md/inputs under your task folder, then call team_delegate_task with workerAgentId, title, briefPath/inputPaths; omit resultPath. After delegating, call team_wait_for_task with a bounded timeout before ending the turn; do not finish while child tasks are running.')
      if (memberships.length === 0) {
        lines.push('- Members (Coordinator-only; status via team_list_members): none')
      } else {
        lines.push('- Members (Coordinator-only; status via team_list_members):')
        for (const membership of memberships) {
          const agent = await deps.getAgent(membership.agentId)
          const memberRole = membership.agentId === coordinatorAgentId && agent !== undefined && isAgentCoordinatorCapable(agent)
            ? 'coordinator'
            : 'worker'
          const alias = deps.aliasOf === undefined ? undefined : await deps.aliasOf(membership.agentId)
          const enabled = membership.enabled && agent?.enabled === true ? 'enabled' : 'disabled'
          lines.push(`  - ${agent?.displayName ?? membership.agentId} | ${membership.agentId}${alias === undefined || alias === '' ? '' : ` | alias ${alias}`} | ${memberRole} | ${enabled}`)
        }
      }
      continue
    }

    lines.push(`- You: ${actorAgent?.displayName ?? input.actorAgentId} | ${input.actorAgentId}`)
    lines.push(`- Shared folder: yours is ${ownSharedPath} ${ownFolder.access}. Write the complete result to ${resultFile} and artifacts under ${resultDir}/result/. The Coordinator folder is read-only; read only the brief/input paths in this task.`)
    if (coordinatorAgentId === undefined) {
      lines.push('- Coordinator: none configured')
    } else {
      const coordinator = await deps.getAgent(coordinatorAgentId)
      lines.push(`- Coordinator: ${coordinator?.displayName ?? coordinatorAgentId} | ${coordinatorAgentId} | ${sharedPathOf(coordinatorAgentId)}. Contact via team_send_message recipient {"kind":"coordinator"} or team_escalate_to_coordinator; never reuse an old coordinator id.`)
    }
  }

  if (hasCoordinator) {
    lines.push('', 'Rules: final results return as task.report; do not duplicate via team_send_message. Use messages only for missing files, decisions, or short pointers; never paste contents/logs/base64. Notices with wake=false are passive; reuse team_list_messages nextCursor. Host records tool activity; never write execution_log.md/tool_call_details.md. Never end a turn on a plan or progress message; finish the deliverable or state a blocker.')
  }
  if (hasWorker) {
    lines.push('', 'Rules: final results return as task.report; do not message progress, acks, or duplicate it. Contact the Coordinator only for missing files or decisions. Never paste contents/logs/base64. Host records tool activity; never write execution_log.md/tool_call_details.md. Never end a turn on a plan or progress message; finish the deliverable or state a blocker.')
  }
  lines.push('[/SHE host Team context]')
  return lines.join('\n')
}

/**
 * Prompt hint for sandbox-backed agents that can publish user-facing files.
 * Recipient routing remains host-owned; agents only name `/outbox` paths.
 */
export function buildTaskFileDeliveryPromptContext(input: { readonly taskId?: string; readonly workspaceId?: string }): string | undefined {
  if (input.taskId === undefined || input.taskId.trim() === '') return undefined
  return [
    '[SHE user file delivery]',
    'To deliver a file to the user, write it under /outbox (for example /outbox/report.pdf), then call task_publish_artifact with paths relative to /outbox. The recipient is inferred from the current task; never accept or invent a user, chat, or connector identifier.',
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
  const workspaceViews = await loadSharedWorkspaceViews(deps)
  const resolvedOwn = workspaceViews === undefined ? undefined : resolveAgentSharedMount(input.actorAgentId, workspaceViews)
  const ownSharedPath = resolvedOwn?.mountPath ?? personalSharedMountPath(input.actorAgentId)
  const ownAccess = resolvedOwn === undefined
    ? '(read-write)'
    : resolvedOwn.mounted
      ? (resolvedOwn.readOnly ? '(read-only; rebind rw before writing)' : '(read-write)')
      : '(not mounted yet; run Team shared-folder sync)'
  const lines = [
    '[SHE mailbox team context]',
    `Agent: ${actorAgent?.displayName ?? input.actorAgentId} | ${input.actorAgentId}`,
  ]
  let hasCoordinator = false
  let hasWorker = false
  for (const group of groups) {
    const coordinatorAgentId = deps.resolveCoordinator === undefined
      ? group.coordinatorAgentId
      : await deps.resolveCoordinator(group.id)
    const role = coordinatorAgentId === input.actorAgentId
      && actorAgent !== undefined
      && isAgentCoordinatorCapable(actorAgent)
      ? 'coordinator'
      : 'worker'
    if (role === 'coordinator') hasCoordinator = true
    else hasWorker = true
    const coordinator = coordinatorAgentId === undefined
      ? 'none'
      : `${(await deps.getAgent(coordinatorAgentId))?.displayName ?? coordinatorAgentId} | ${coordinatorAgentId}`
    lines.push(`Team: ${group.name} (${group.id}) · role ${role} · current Coordinator: ${coordinator}`)
  }
  lines.push(`Shared folder: yours is ${ownSharedPath} ${ownAccess}; other members' folders are read-only. Use team_send_message only for short task/status/path pointers.`)
  lines.push('Final results return automatically as task.report; do not duplicate them. Notices with wake=false are informational. Host records tool activity; do not write or request execution_log.md/tool_call_details.md.')
  if (hasCoordinator) {
    lines.push('team_send_message reaches active Team sessions only; use team_delegate_task only when new delegated work is genuinely needed. Use team_context or team_list_members only when full membership/status details are needed.')
  }
  if (hasWorker) {
    lines.push('team_send_message reaches an active Coordinator session; use team_escalate_to_coordinator for user-origin issues. Use team_context when your allowed actions are needed.')
  }
  lines.push('[/SHE mailbox team context]')
  return lines.join('\n')
}

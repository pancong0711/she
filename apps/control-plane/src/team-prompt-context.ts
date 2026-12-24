/** Minimal, role-scoped Team context injected into task prompts. */

import type { AgentGroup, AgentGroupMember } from '@she/core'
import { isAgentCoordinatorCapable, type AgentInstanceView, type SharedWorkspaceView } from '@she/protocol'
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
  const taskTree = normalizedWorkspaceId === undefined
    ? 'tasks/<taskId>'
    : 'projects/<workspaceId>/tasks/<taskId>'
  const assignedTask = input.taskId?.trim()
  const sharedTaskTree = normalizedWorkspaceId === undefined
    ? '/shared/<agentSharedId>/tasks/<taskId>'
    : `/shared/<agentSharedId>/projects/${normalizedWorkspaceId}/tasks/${assignedTask === undefined || assignedTask === '' ? '<taskId>' : assignedTask}`
  const workerTaskTree = normalizedWorkspaceId === undefined
    ? '<workerSharedId>/tasks/<taskId>'
    : `<workerSharedId>/projects/${normalizedWorkspaceId}/tasks/${assignedTask === undefined || assignedTask === '' ? '<taskId>' : assignedTask}`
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
      lines.push(`- Your personal shared folder: ${ownSharedPath} ${ownFolder.access}. Workers' shared folders are mounted read-only. Put task briefs, inputs and notes under ${ownTaskDir}/ and read Worker results directly from each Worker's folder at the same relative path.`)
      lines.push('- Delegation contract: write brief.md/input files to your shared folder first, then call team_delegate_task with title plus briefPath/inputPaths (shared-folder paths). Omit resultPath: SHE generates and persists the Worker child-task result path and returns it. Never use your own task id as the Worker folder, and never paste your conversation history or file contents into the task request. Worker completion returns a compact task.report pointer; read result.md only when needed. To wait for a delegated child task, call team_wait_for_task with a bounded timeout; never use exec_command sleep plus repeated team_read_result polling. SHE records tool activity by toolCallId from host events: do not ask Workers to write execution_log.md or tool_call_details.md, and never rely on model-reported tool-call counts.')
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
          const memberFolder = sharedFolderOf(membership.agentId)
          const modeNote = memberFolder.mounted === false
            ? ' (not mounted)'
            : memberFolder.readOnly === true
              ? ' (ro; cannot self-write)'
              : ''
          lines.push(`  - ${agent?.displayName ?? membership.agentId} | ${membership.agentId}${alias === undefined || alias === '' ? '' : ` | alias ${alias}`} | ${role} | ${membership.enabled && agent?.enabled === true ? 'enabled' : 'disabled'} | shared ${memberFolder.path}${modeNote}`)
        }
      }
    } else {
      lines.push(`- You are: ${actorAgent?.displayName ?? input.actorAgentId} | ${input.actorAgentId} | worker`)
      const resultFile = input.resultPath?.trim() === undefined || input.resultPath.trim() === ''
        ? `${ownTaskDir}/result.md`
        : input.resultPath.trim()
      const resultDir = resultFile.replace(/\/[^/]+$/, '')
      lines.push(`- Your personal shared folder: ${ownSharedPath} ${ownFolder.access}. The Coordinator's folder is mounted read-only. Read the brief/input paths in the task request and write your complete result to ${resultFile} and artifacts under ${resultDir}/result/. Do not create execution_log.md or tool_call_details.md for observability or self-reported tool-call statistics; SHE records tool activity automatically by toolCallId. Write only the business result and required artifacts.`)
      lines.push('- Do not message the Coordinator for progress, acknowledgements or completion discussion. Completion is reported automatically with task id/title and the result.md pointer. Contact the Coordinator only when required files are missing or a decision is needed.')
      if (coordinatorAgentId === undefined) {
        lines.push('- Current Coordinator: none configured')
      } else {
        const coordinator = await deps.getAgent(coordinatorAgentId)
        lines.push(`- Current Coordinator: ${coordinator?.displayName ?? coordinatorAgentId} | ${coordinatorAgentId} | shared ${sharedPathOf(coordinatorAgentId)}`)
        lines.push('- To contact the current Coordinator, use team_send_message with recipient {"kind":"coordinator"} or team_escalate_to_coordinator. Do not reuse an old coordinator agent id from previous turns.')
      }
    }
  }
  lines.push('', 'Use this context when asked who you are or who the current Coordinator is. Team messaging, delegation and approvals still require the available team_* MCP tools and their normal permissions.')
  lines.push('Worker activation: use team_delegate_task as the standard first path to activate a Worker; team_send_message only reaches Workers that already have a Team session. Communication hygiene: final task results are returned automatically as task.report; do not duplicate the same final result with team_send_message. Notices are passive by default (wake=false); do not reply to acks/notices unless action is required. When reading messages, reuse team_list_messages nextCursor via after instead of repeatedly polling the same page. Prefer team_delegate_task for new work over broadcasting to all workers.')
  lines.push(`Shared-folder handoff: do not copy files through messages. Write briefs, inputs and notes under your own ${sharedTaskTree}/{brief.md,inputs/,notes/}; Worker results go to ${workerTaskTree}/{result.md,result/} and the Coordinator reads them directly (read-only). Use team_send_message only for short taskId/title/status/path pointers or missing-file questions, not for progress acks or restating results; never paste file content, base64 or logs into a message. /outbox remains for user-facing artifacts via task_publish_artifact and legacy fallback exports.`)
  if (normalizedWorkspaceId !== undefined) {
    lines.push(`Current Workspace: ${normalizedWorkspaceId} (task files use ${taskTree})`)
  }
  if (assignedTask !== undefined && assignedTask !== '') {
    const title = input.title?.trim()
    lines.push(`Current task: ${assignedTask}${title === undefined || title === '' ? '' : ` · ${title}`}`)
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
  const workspaceId = input.workspaceId?.trim()
  const teamTaskTree = workspaceId === undefined || workspaceId === ''
    ? '/shared/<agentSharedId>/tasks/<taskId>'
    : '/shared/<agentSharedId>/projects/<workspaceId>/tasks/<taskId>'
  return [
    '[SHE user file delivery]',
    `Current task: ${input.taskId}`,
    'To deliver a file to the human user, write it under /outbox (for example /outbox/report.pdf), then call task_publish_artifact with paths relative to /outbox.',
    'The recipient is inferred automatically from the current task and its authorized conversation. Never accept or invent a user, chat, or connector identifier for delivery.',
    `Team Agent handoff uses each Agent personal shared folder under ${teamTaskTree}, not /outbox. Send only short path pointers with team_send_message; do not base64-encode or chunk file content through chat text.`,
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
  lines.push(`Shared-folder pointers: your personal folder is ${ownSharedPath} ${ownAccess}; other Team members' folders are read-only. Write files to the folder and use team_send_message only for short taskId/status/path pointers.`)
  lines.push('Use team_context only when the full member list or allowed actions are needed. team_send_message only reaches recipients with an active Team session; if a recipient is skipped, the Coordinator must activate it with team_delegate_task. Final task results are returned automatically as task.report; do not duplicate them with team_send_message. Notices with wake=false are informational. Host tool telemetry is authoritative; do not write or request execution_log.md / tool_call_details.md for observability or self-reported call counts.')
  lines.push('[/SHE mailbox team context]')
  return lines.join('\n')
}

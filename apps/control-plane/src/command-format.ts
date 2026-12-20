/** Pure command parsing, help rendering and task projection helpers. */

import { sheError, type GatewayTaskSnapshot, type RenderIntent, type SheError } from '@she/protocol'
import type { Task } from '@she/core'

export function textRender(renderId: string, text: string, format: 'plain' | 'markdown' = 'markdown'): RenderIntent {
  return { kind: 'text', renderId, sequence: 1, format, text }
}

interface HelpCommand {
  readonly usage: string
  readonly description: string
}

interface HelpSection {
  readonly title: string
  readonly commands: readonly HelpCommand[]
}

/**
 * Keep help entries grouped by purpose. Each command is rendered as its own
 * card text block so text-only connector fallbacks (for example DingTalk)
 * cannot collapse the whole command list into one unreadable line.
 */
export const HELP_SECTIONS: readonly HelpSection[] = [
  {
    title: 'Tasks',
    commands: [
      { usage: '/submit <request>', description: 'enqueue a task' },
      { usage: '/list', description: 'list tasks in this conversation' },
      { usage: '/status <task-id>', description: 'show task status' },
      { usage: '/cancel <task-id>', description: 'cancel a queued or running task' },
      { usage: '/stop', description: 'cancel the latest active task in this conversation' },
    ],
  },
  {
    title: 'Agents',
    commands: [
      { usage: '/agent', description: 'list agents in the current TeamGroup' },
      { usage: '/agent new <agent-id>', description: 'advanced: switch entry Agent and create a new AgentSession' },
    ],
  },
  {
    title: 'Agent mode',
    commands: [
      { usage: '/mode', description: 'show the active session mode and new-session defaults' },
      { usage: '/mode standard|minimal|default', description: 'set the Connector default dsh mode for new sessions (owner only)' },
    ],
  },
  {
    title: 'Models',
    commands: [
      { usage: '/model', description: 'show the current model and available models' },
      { usage: '/model agent', description: 'list TeamGroup agents and their current models' },
      { usage: '/model agent <agent-id> [provider/model]', description: 'show or set another Group Agent default model' },
      { usage: '/model <provider>/<model>', description: 'switch this agent model' },
      { usage: '/model effort <level>', description: 'set reasoning effort for the current model' },
    ],
  },
  {
    title: 'Sessions',
    commands: [
      { usage: '/session', description: 'list sessions for this conversation and Agent' },
      { usage: '/session new', description: 'create a new session and make it active' },
      { usage: '/session use <session-id>', description: 'select an existing session' },
      { usage: '/session resume <session-id>', description: 'resume a closed session and select it' },
    ],
  },
  {
    title: 'Owner routing',
    commands: [
      { usage: '/connect', description: 'list Agents the owner may route this conversation to' },
      { usage: '/connect <agent-id>', description: 'select the entry Agent for this owner conversation; does not change the Team Coordinator' },
    ],
  },
  {
    title: 'System updates',
    commands: [
      { usage: '/update [stable|dev]', description: 'check and apply available App Shell + Core updates (owner/local only)' },
      { usage: '/update status [stable|dev]', description: 'show current and available App Shell / Core versions' },
      { usage: '/update core [stable|dev]', description: 'update SHE Core only' },
      { usage: '/update app [stable|dev]', description: 'update SHE App Shell only' },
    ],
  },
  {
    title: 'Team backup',
    commands: [
      { usage: '/backup preview <groupId>', description: 'preview group workspace backup scope' },
      { usage: '/backup run <groupId> <previewId> <scopeDigest>', description: 'start group workspace backup' },
      { usage: '/backup status <groupId> <jobId>', description: 'show backup job status' },
      { usage: '/backup list <groupId>', description: 'list group backup jobs' },
    ],
  },
  {
    title: 'General',
    commands: [
      { usage: '/help', description: 'show this command list' },
      { usage: '/she <command>', description: 'legacy alias for any SHE command' },
    ],
  },
]

/**
 * Parse the command body from either direct SHE syntax (`/list`) or the
 * legacy `/she list` alias. Returns undefined for non-command text.
 */
export function parseSheCommand(rawCommand: string): string | undefined {
  const raw = rawCommand.trim()
  if (!raw.startsWith('/')) return undefined
  const body = raw.slice(1).trim()
  if (body === 'she') return ''
  if (body.startsWith('she ')) return body.slice(4).trim()
  return body
}

export function taskErrorOf(task: Task): SheError | undefined {
  if (task.error === null) return undefined
  return sheError('internal', task.error.message, {
    retryable: task.error.retryable,
    details: { domainCode: task.error.code },
  })
}

export function taskSnapshotOf(task: Task): GatewayTaskSnapshot {
  const error = taskErrorOf(task)
  return {
    taskId: task.id,
    topicId: task.topicId,
    seq: task.seq,
    status: task.status,
    priority: task.priority,
    risk: task.risk,
    excerpt: task.requestExcerpt,
    ...(task.agentSessionId === null ? {} : { agentSessionId: task.agentSessionId }),
    ...(task.sandboxName === null ? {} : { sandboxName: task.sandboxName }),
    ...(task.rootTaskId === undefined ? {} : { rootTaskId: task.rootTaskId }),
    ...(task.coordinatorAgentId === undefined ? {} : { coordinatorAgentId: task.coordinatorAgentId }),
    ...(error === undefined ? {} : { error }),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ...(task.startedAt === null ? {} : { startedAt: task.startedAt }),
    ...(task.finishedAt === null ? {} : { finishedAt: task.finishedAt }),
  }
}

export function taskLabel(task: Task): string {
  return `#${String(task.seq)} ${task.id} · ${task.status} · ${task.requestExcerpt}`
}

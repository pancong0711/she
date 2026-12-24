/** Host-owned task identity and title helpers shared by task services/runner. */

import type { Task } from '@she/core'

export const TASK_TITLE_MAX_CHARS = 80
export const DEFAULT_TASK_TITLE = '未命名任务'

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/**
 * Derive the persisted task title from an explicit value or the first
 * non-empty request line. The result is always a single line with a bounded
 * Unicode code-point length, and never an empty string.
 */
export function deriveTaskTitle(request: string, explicitTitle?: string): string {
  const explicit = explicitTitle === undefined ? '' : singleLine(explicitTitle)
  const candidate = explicit !== ''
    ? explicit
    : singleLine(request.split(/\r?\n/).find(line => line.trim() !== '') ?? '')
  if (candidate === '') return DEFAULT_TASK_TITLE
  return Array.from(candidate).slice(0, TASK_TITLE_MAX_CHARS).join('')
}

/** Additive identity fields stamped onto task-scoped domain events. */
export function taskEventIdentity(task: Task): {
  readonly title?: string
  readonly seq: number
  readonly parentTaskId?: string
  readonly rootTaskId?: string
  readonly agentId?: string
  readonly sourceAgentId?: string
  readonly sourceAgentRole?: 'coordinator' | 'worker'
  readonly resultPath?: string
  readonly originConnectorId?: string
  readonly originPrincipalId?: string
  readonly originConversationKey?: string
} {
  const sourceAgentId = task.parentTaskId !== undefined
    ? task.agentId
    : task.coordinatorAgentId ?? task.agentId
  const sourceAgentRole: 'coordinator' | 'worker' | undefined = task.parentTaskId !== undefined
    ? 'worker'
    : task.coordinatorAgentId !== undefined
      ? 'coordinator'
      : undefined
  return {
    ...(task.title === undefined ? {} : { title: task.title }),
    seq: task.seq,
    ...(task.parentTaskId === undefined ? {} : { parentTaskId: task.parentTaskId }),
    ...(task.rootTaskId === undefined ? {} : { rootTaskId: task.rootTaskId }),
    ...(task.agentId === undefined ? {} : { agentId: task.agentId }),
    ...(sourceAgentId === undefined ? {} : { sourceAgentId }),
    ...(sourceAgentRole === undefined ? {} : { sourceAgentRole }),
    ...(task.resultPath === undefined ? {} : { resultPath: task.resultPath }),
    ...(task.originConnectorId === undefined ? {} : { originConnectorId: task.originConnectorId }),
    ...(task.originPrincipalId === undefined ? {} : { originPrincipalId: task.originPrincipalId }),
    ...(task.originConversationKey === undefined ? {} : { originConversationKey: task.originConversationKey }),
  }
}

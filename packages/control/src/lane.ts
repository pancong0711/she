/** Lane identity helpers for audit metadata. */

import type { Task, Topic } from '@she/core'

export interface LaneTaskRef {
  readonly taskId: string
  readonly agentId?: string
  readonly agentSessionId?: string | null
}

/**
 * Resolve the audit lane key for a task.
 *
 * The scope-based TaskQueue serializes by AgentSession, Workspace write lock
 * and per-Agent concurrency. `laneKey` remains audit metadata only.
 */
export function resolveTaskLane(topic: Topic | undefined, task: LaneTaskRef): string {
  if (topic !== undefined) return `topic:${topic.id}`
  return task.agentSessionId === undefined || task.agentSessionId === null || task.agentSessionId === ''
    ? `agent:${task.agentId?.trim() || 'unassigned'}`
    : `session:${task.agentSessionId}`
}

export function taskLane(topic: Topic | undefined, task: Task): string {
  return task.laneKey?.trim() || resolveTaskLane(topic, {
    taskId: task.id,
    ...(task.agentId === undefined ? {} : { agentId: task.agentId }),
    agentSessionId: task.agentSessionId,
  })
}
